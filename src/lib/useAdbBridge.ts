import { useCallback, useEffect, useRef, useState } from 'react';
import { AdbFileEntry } from '../types/bridge';

export interface AdbDevice {
  serial: string;
  state: string;
  model?: string;
  width?: number;
  height?: number;
}

export type AdbQuality = 'high' | 'balanced' | 'fast';

export function useAdbBridge() {
  const [bridgeOrigin, setBridgeOrigin] = useState<'none' | 'server' | 'local-agent'>('none');
  const [highFps, setHighFps] = useState<boolean>(false);
  const [devices, setDevices] = useState<AdbDevice[]>([]);
  const [selectedDevice, setSelectedDevice] = useState<AdbDevice | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [adbFrameUrl, setAdbFrameUrl] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [adbQuality, setAdbQuality] = useState<AdbQuality>('balanced');
  const [adbFps, setAdbFps] = useState<number>(0);
  const [adbPath, setAdbPath] = useState<string>('/sdcard/Download');
  const [adbFiles, setAdbFiles] = useState<AdbFileEntry[]>([]);
  const [adbFilesLoading, setAdbFilesLoading] = useState<boolean>(false);

  const wsRef = useRef<WebSocket | null>(null);
  const blobUrlRingRef = useRef<string[]>([]);
  const bridgeOriginRef = useRef(bridgeOrigin);
  const frameCountWindowRef = useRef<{ count: number; startedAt: number }>({
    count: 0,
    startedAt: Date.now(),
  });
  bridgeOriginRef.current = bridgeOrigin;

  const refreshStatus = useCallback(async () => {
    try {
      const localRes = await fetch('http://127.0.0.1:3845/status', {
        signal: AbortSignal.timeout(1200),
      });
      if (localRes.ok) {
        const data = (await localRes.json()) as {
          available: boolean;
          highFps?: boolean;
          devices: AdbDevice[];
        };
        if (data.available) {
          setBridgeOrigin('local-agent');
          setHighFps(Boolean(data.highFps));
          setDevices(data.devices || []);
          return;
        }
      }
    } catch {
      // Local agent not running
    }

    try {
      const res = await fetch('/api/adb/status');
      if (res.ok) {
        const data = (await res.json()) as {
          available: boolean;
          highFps?: boolean;
          devices: AdbDevice[];
        };
        if (data.available) {
          setBridgeOrigin('server');
          setHighFps(Boolean(data.highFps));
          setDevices(data.devices || []);
          return;
        }
      }
    } catch {
      // Ignore
    }

    setBridgeOrigin('none');
    setHighFps(false);
    setDevices([]);
  }, []);

  useEffect(() => {
    refreshStatus();
    const interval = window.setInterval(() => {
      if (bridgeOriginRef.current === 'none') {
        refreshStatus();
      }
    }, 3500);

    return () => {
      window.clearInterval(interval);
      wsRef.current?.close();
      blobUrlRingRef.current.forEach((u) => URL.revokeObjectURL(u));
      blobUrlRingRef.current = [];
    };
  }, [refreshStatus]);

  const apiBase = bridgeOrigin === 'local-agent' ? 'http://127.0.0.1:3845' : '/api/adb';

  const pairDevice = useCallback(
    async (address: string, code: string) => {
      setStatusMessage(null);
      const res = await fetch(`${apiBase}/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ address, code }),
      });
      const data = (await res.json()) as { ok: boolean; output?: string; error?: string };
      if (!data.ok) {
        setStatusMessage(data.error || 'Pairing failed');
        return false;
      }
      setStatusMessage(data.output || 'Paired successfully');
      await refreshStatus();
      return true;
    },
    [apiBase, refreshStatus]
  );

  const connectDevice = useCallback(
    async (address: string) => {
      setStatusMessage(null);
      const res = await fetch(`${apiBase}/connect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ address }),
      });
      const data = (await res.json()) as {
        ok: boolean;
        output?: string;
        error?: string;
        devices?: AdbDevice[];
      };
      if (!data.ok) {
        setStatusMessage(data.error || 'Connection failed');
        return false;
      }
      setStatusMessage(data.output || 'Connected');
      if (data.devices) setDevices(data.devices);
      else await refreshStatus();
      return true;
    },
    [apiBase, refreshStatus]
  );

  const listAdbFiles = useCallback(
    async (targetPath: string, serialOverride?: string) => {
      const serial = serialOverride || selectedDevice?.serial || devices[0]?.serial;
      if (!serial || bridgeOrigin === 'none') return;
      setAdbFilesLoading(true);
      try {
        const params = new URLSearchParams({ serial, path: targetPath });
        const res = await fetch(`${apiBase}/ls?${params.toString()}`);
        const data = (await res.json()) as {
          ok: boolean;
          path?: string;
          entries?: AdbFileEntry[];
          error?: string;
        };
        if (data.ok && data.entries) {
          setAdbPath(data.path || targetPath);
          setAdbFiles(data.entries);
        } else if (data.error) {
          setStatusMessage(data.error);
        }
      } catch {
        // Ignore transient ls error
      } finally {
        setAdbFilesLoading(false);
      }
    },
    [apiBase, bridgeOrigin, devices, selectedDevice]
  );

  const pullAdbFile = useCallback(
    async (remotePath: string) => {
      const serial = selectedDevice?.serial || devices[0]?.serial;
      if (!serial || bridgeOrigin === 'none') return;
      const params = new URLSearchParams({ serial, path: remotePath });
      const res = await fetch(`${apiBase}/pull?${params.toString()}`);
      if (!res.ok) return;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = remotePath.split('/').pop() || 'file';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    },
    [apiBase, bridgeOrigin, devices, selectedDevice]
  );

  const pushFileToAdb = useCallback(
    async (file: File, destDir = '/sdcard/Download') => {
      const serial = selectedDevice?.serial || devices[0]?.serial;
      if (!serial || bridgeOrigin === 'none') return false;
      try {
        const buf = await file.arrayBuffer();
        const res = await fetch(`${apiBase}/push`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-Adb-Serial': serial,
            'X-File-Name': file.name,
            'X-Adb-Dest': destDir,
          },
          body: buf,
        });
        const data = (await res.json()) as { ok: boolean; path?: string; error?: string };
        if (data.ok) {
          setStatusMessage(`Saved to phone: ${data.path}`);
          return true;
        }
        setStatusMessage(data.error || 'Push failed');
        return false;
      } catch {
        return false;
      }
    },
    [apiBase, bridgeOrigin, devices, selectedDevice]
  );

  const startMirror = useCallback(
    (device: AdbDevice, qualityOverride?: AdbQuality) => {
      const q = qualityOverride ?? adbQuality;
      setAdbQuality(q);
      wsRef.current?.close();
      const wsUrl =
        bridgeOrigin === 'local-agent'
          ? 'ws://127.0.0.1:3845'
          : `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/ws-adb`;

      const ws = new WebSocket(wsUrl);
      ws.binaryType = 'blob';
      wsRef.current = ws;
      setSelectedDevice(device);
      frameCountWindowRef.current = { count: 0, startedAt: Date.now() };
      setAdbFps(0);

      ws.onopen = () => {
        setStreaming(true);
        setStatusMessage(`Streaming ${device.model || device.serial}...`);
        ws.send(JSON.stringify({ type: 'start', serial: device.serial, quality: q }));
      };

      ws.onmessage = (ev) => {
        if (ev.data instanceof Blob && ev.data.size > 0) {
          const nextUrl = URL.createObjectURL(ev.data);
          blobUrlRingRef.current.push(nextUrl);
          if (blobUrlRingRef.current.length > 3) {
            const oldest = blobUrlRingRef.current.shift();
            if (oldest) URL.revokeObjectURL(oldest);
          }
          setAdbFrameUrl(nextUrl);

          const win = frameCountWindowRef.current;
          win.count += 1;
          const elapsed = Date.now() - win.startedAt;
          if (elapsed >= 1000) {
            setAdbFps(Math.round((win.count * 1000) / elapsed));
            frameCountWindowRef.current = { count: 0, startedAt: Date.now() };
          }
        }
      };

      ws.onerror = () => {
        setStatusMessage('Unable to connect to ADB stream socket');
      };

      ws.onclose = () => {
        setStreaming(false);
        setAdbFps(0);
      };
    },
    [adbQuality, bridgeOrigin]
  );

  const changeAdbQuality = useCallback(
    (quality: AdbQuality) => {
      setAdbQuality(quality);
      if (streaming && selectedDevice) {
        startMirror(selectedDevice, quality);
      }
    },
    [selectedDevice, startMirror, streaming]
  );

  const pairAndMirror = useCallback(
    async (opts: { pairAddress?: string; pairCode?: string; connectAddress: string }) => {
      if (bridgeOrigin === 'none') {
        return { ok: false, message: 'Laptop ADB bridge is not running on port 3845.' };
      }
      if (opts.pairAddress && opts.pairCode) {
        const paired = await pairDevice(opts.pairAddress, opts.pairCode);
        if (!paired) {
          return { ok: false, message: 'Wireless ADB pairing failed. Check code & IP:port.' };
        }
      }
      const res = await fetch(`${apiBase}/connect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ address: opts.connectAddress }),
      });
      const data = (await res.json()) as {
        ok: boolean;
        error?: string;
        devices?: AdbDevice[];
      };
      if (!data.ok) {
        setStatusMessage(data.error || 'Could not connect to Android device');
        return { ok: false, message: data.error || 'Could not connect to Android device' };
      }
      const list = data.devices || [];
      setDevices(list);
      const target =
        list.find((d) => d.serial === opts.connectAddress) ||
        list.find((d) => d.state === 'device') ||
        list[0];
      if (!target) {
        return { ok: false, message: 'Device connected but not yet authorized.' };
      }
      startMirror(target);
      return { ok: true, message: `Mirroring ${target.model || target.serial} live` };
    },
    [apiBase, bridgeOrigin, pairDevice, startMirror]
  );

  const stopMirror = useCallback(() => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'stop' }));
    }
    wsRef.current?.close();
    wsRef.current = null;
    setStreaming(false);
    setAdbFps(0);
    setSelectedDevice(null);
    setAdbFrameUrl(null);
  }, []);

  const sendAdbTap = useCallback(
    (normX: number, normY: number) => {
      if (!selectedDevice || wsRef.current?.readyState !== WebSocket.OPEN) return;
      const w = selectedDevice.width || 1080;
      const h = selectedDevice.height || 2400;
      wsRef.current.send(
        JSON.stringify({
          type: 'tap',
          x: Math.round(normX * w),
          y: Math.round(normY * h),
        })
      );
    },
    [selectedDevice]
  );

  const sendAdbSwipe = useCallback(
    (x1: number, y1: number, x2: number, y2: number, durationMs: number) => {
      if (!selectedDevice || wsRef.current?.readyState !== WebSocket.OPEN) return;
      const w = selectedDevice.width || 1080;
      const h = selectedDevice.height || 2400;
      wsRef.current.send(
        JSON.stringify({
          type: 'swipe',
          x1: Math.round(x1 * w),
          y1: Math.round(y1 * h),
          x2: Math.round(x2 * w),
          y2: Math.round(y2 * h),
          duration: durationMs,
        })
      );
    },
    [selectedDevice]
  );

  const sendAdbKey = useCallback((keycode: string) => {
    if (wsRef.current?.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(JSON.stringify({ type: 'key', keycode }));
  }, []);

  const sendAdbText = useCallback((text: string) => {
    if (wsRef.current?.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(JSON.stringify({ type: 'text', text }));
  }, []);

  const openAndroidSettings = useCallback(
    async (target: 'cast' | 'display' | 'dev_options' | 'privacy' | 'apps') => {
      const serial = selectedDevice?.serial || devices[0]?.serial;
      if (!serial || bridgeOrigin === 'none') return false;
      try {
        const res = await fetch(`${apiBase}/open-settings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ serial, target }),
        });
        const data = (await res.json()) as { ok: boolean; error?: string };
        if (data.ok) {
          setStatusMessage('Opened Android Settings on device');
          return true;
        }
        setStatusMessage(data.error || 'Could not open Android settings');
        return false;
      } catch {
        return false;
      }
    },
    [apiBase, bridgeOrigin, devices, selectedDevice]
  );

  return {
    bridgeOrigin,
    highFps,
    devices,
    selectedDevice,
    streaming,
    adbFrameUrl,
    adbQuality,
    adbFps,
    adbPath,
    adbFiles,
    adbFilesLoading,
    statusMessage,
    refreshStatus,
    pairDevice,
    connectDevice,
    listAdbFiles,
    pullAdbFile,
    pushFileToAdb,
    startMirror,
    pairAndMirror,
    changeAdbQuality,
    stopMirror,
    sendAdbTap,
    sendAdbSwipe,
    sendAdbKey,
    sendAdbText,
    openAndroidSettings,
  };
}
