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

export interface DesktopInputCommand {
  action: 'move' | 'delta_move' | 'click' | 'scroll' | 'key' | 'text';
  x?: number;
  y?: number;
  dx?: number;
  dy?: number;
  button?: 'left' | 'right';
  deltaY?: number;
  key?:
    | 'enter'
    | 'backspace'
    | 'escape'
    | 'tab'
    | 'space'
    | 'arrow_left'
    | 'arrow_right'
    | 'arrow_up'
    | 'arrow_down'
    | 'media_play_pause'
    | 'media_next'
    | 'media_prev'
    | 'vol_up'
    | 'vol_down'
    | 'vol_mute';
  text?: string;
}

export interface SmartViewStatus {
  os: string;
  receiverName: string;
  receiverReady: boolean;
  miracastSupported: boolean;
  adbCastAvailable: boolean;
  discoveredDisplays: { name: string; address: string; protocol: string }[];
  launchLabel: string;
  receiverUri?: string | null;
}

interface UseAdbBridgeOptions {
  roomCode?: string;
  sessionToken?: string;
  onNativeNotification?: (notif: { app: string; sender: string; message: string }) => void;
}

const TYPE_JPEG = 0x01;
const TYPE_H264 = 0x02;
const TYPE_JSON = 0x04;

async function sha256Bytes(text: string): Promise<Uint8Array> {
  const raw = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', raw);
  return new Uint8Array(digest);
}

async function computeAuthHashHex(code: string, token: string): Promise<string> {
  const bytes = await sha256Bytes(`auth:${code.trim().toUpperCase()}:${token.trim()}`);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function deriveNativeAesKey(code: string, token: string): Promise<CryptoKey | null> {
  const cleanCode = code.trim().toUpperCase();
  const cleanTok = token.trim();
  if (!cleanCode || !cleanTok) return null;
  const keyBytes = await sha256Bytes(`${cleanCode}:${cleanTok}`);
  return crypto.subtle.importKey('raw', keyBytes.buffer as ArrayBuffer, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
}

async function encryptNativePacket(
  key: CryptoKey,
  typeByte: number,
  payloadBytes: Uint8Array
): Promise<ArrayBuffer> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new Uint8Array(1 + payloadBytes.length);
  plain[0] = typeByte;
  plain.set(payloadBytes, 1);
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain)
  );
  const out = new Uint8Array(12 + encrypted.length);
  out.set(iv, 0);
  out.set(encrypted, 12);
  return out.buffer;
}

async function decryptNativePacket(
  key: CryptoKey,
  packet: ArrayBuffer
): Promise<{ typeByte: number; payload: Uint8Array } | null> {
  if (packet.byteLength <= 29) return null;
  try {
    const view = new Uint8Array(packet);
    const iv = view.subarray(0, 12);
    const cipher = view.subarray(12);
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, cipher));
    if (plain.length === 0) return null;
    return { typeByte: plain[0], payload: plain.subarray(1) };
  } catch {
    return null;
  }
}

function hasAnnexBKeyframeOrConfig(data: Uint8Array): boolean {
  for (let i = 0; i + 4 < data.length; i++) {
    if (data[i] === 0x00 && data[i + 1] === 0x00) {
      let nalStart = -1;
      if (data[i + 2] === 0x01) nalStart = i + 3;
      else if (data[i + 2] === 0x00 && data[i + 3] === 0x01) nalStart = i + 4;
      if (nalStart >= 0 && nalStart < data.length) {
        const nalType = data[nalStart] & 0x1f;
        if (nalType === 5 || nalType === 7 || nalType === 8) {
          return true;
        }
      }
    }
  }
  return false;
}

export function useAdbBridge(options: UseAdbBridgeOptions = {}) {
  const { roomCode = '', sessionToken = '', onNativeNotification } = options;
  const [bridgeOrigin, setBridgeOrigin] = useState<'none' | 'server' | 'local-agent'>('none');
  const [highFps, setHighFps] = useState<boolean>(false);
  const [devices, setDevices] = useState<AdbDevice[]>([]);
  const [selectedDevice, setSelectedDevice] = useState<AdbDevice | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [adbFrameUrl, setAdbFrameUrl] = useState<string | null>(null);
  const [adbMediaStream, setAdbMediaStream] = useState<MediaStream | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [adbQuality, setAdbQuality] = useState<AdbQuality>('balanced');
  const [adbFps, setAdbFps] = useState<number>(0);
  const [adbPath, setAdbPath] = useState<string>('/sdcard/Download');
  const [adbFiles, setAdbFiles] = useState<AdbFileEntry[]>([]);
  const [adbFilesLoading, setAdbFilesLoading] = useState<boolean>(false);
  const [smartViewStatus, setSmartViewStatus] = useState<SmartViewStatus | null>(null);
  const [smartViewBusy, setSmartViewBusy] = useState<boolean>(false);
  const [isRemoteHosted] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const h = window.location.hostname;
    const isLocal =
      h === 'localhost' ||
      h === '127.0.0.1' ||
      h.startsWith('192.168.') ||
      h.startsWith('10.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(h);
    return !isLocal;
  });

  const wsRef = useRef<WebSocket | null>(null);
  const blobUrlRingRef = useRef<string[]>([]);
  const bridgeOriginRef = useRef(bridgeOrigin);
  const controlTokenRef = useRef<string>('');
  const agentTokenRef = useRef<string>('');
  const roomCodeRef = useRef(roomCode);
  const sessionTokenRef = useRef(sessionToken);
  const nativeAesKeyRef = useRef<CryptoKey | null>(null);
  const nativeAuthHashRef = useRef<string>('');
  const onNativeNotifRef = useRef(onNativeNotification);
  const selectedDeviceRef = useRef(selectedDevice);

  const streamingRef = useRef(streaming);
  const videoDecoderRef = useRef<VideoDecoder | null>(null);
  const h264CanvasRef = useRef<HTMLCanvasElement | null>(null);
  const h264StreamRef = useRef<MediaStream | null>(null);
  const h264SeenKeyRef = useRef<boolean>(false);
  const h264ErrorCountRef = useRef<number>(0);
  const jpegFallbackRequestedRef = useRef<boolean>(false);

  const frameCountWindowRef = useRef<{ count: number; startedAt: number }>({
    count: 0,
    startedAt: Date.now(),
  });

  bridgeOriginRef.current = bridgeOrigin;
  roomCodeRef.current = roomCode;
  sessionTokenRef.current = sessionToken;
  onNativeNotifRef.current = onNativeNotification;
  selectedDeviceRef.current = selectedDevice;
  streamingRef.current = streaming;

  useEffect(() => {
    if (!roomCode || !sessionToken) {
      nativeAesKeyRef.current = null;
      nativeAuthHashRef.current = '';
      return;
    }
    let cancelled = false;
    Promise.all([
      deriveNativeAesKey(roomCode, sessionToken),
      computeAuthHashHex(roomCode, sessionToken),
    ])
      .then(([key, auth]) => {
        if (!cancelled) {
          nativeAesKeyRef.current = key;
          nativeAuthHashRef.current = auth;
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [roomCode, sessionToken]);

  const disposeH264Decoder = useCallback(() => {
    h264SeenKeyRef.current = false;
    if (videoDecoderRef.current) {
      try {
        if (videoDecoderRef.current.state !== 'closed') videoDecoderRef.current.close();
      } catch {
        // ignore
      }
      videoDecoderRef.current = null;
    }
    if (h264StreamRef.current) {
      h264StreamRef.current.getTracks().forEach((t) => t.stop());
      h264StreamRef.current = null;
    }
    setAdbMediaStream(null);
  }, []);

  const ensureServerControlToken = useCallback(async (): Promise<string> => {
    if (controlTokenRef.current) return controlTokenRef.current;
    try {
      const res = await fetch('/api/session-info');
      if (res.ok) {
        const data = (await res.json()) as { controlToken?: string };
        if (typeof data.controlToken === 'string' && data.controlToken) {
          controlTokenRef.current = data.controlToken;
        }
      }
    } catch {
      // Ignore session-info fetch error
    }
    return controlTokenRef.current;
  }, []);

  const buildAuthHeaders = useCallback(
    async (extra: Record<string, string> = {}): Promise<Record<string, string>> => {
      if (bridgeOriginRef.current === 'local-agent') {
        const tok = agentTokenRef.current;
        return tok ? { ...extra, Authorization: `Bearer ${tok}` } : extra;
      }
      const tok = controlTokenRef.current || (await ensureServerControlToken());
      return tok ? { ...extra, Authorization: `Bearer ${tok}` } : extra;
    },
    [ensureServerControlToken]
  );

  const refreshStatus = useCallback(async () => {
    let localAvailable = false;
    let localHighFps = false;
    let localDevices: AdbDevice[] = [];

    try {
      const localRes = await fetch('http://127.0.0.1:3845/status', {
        signal: AbortSignal.timeout(900),
      });
      if (localRes.ok) {
        const data = (await localRes.json()) as {
          available: boolean;
          highFps?: boolean;
          devices: AdbDevice[];
          controlToken?: string;
        };
        if (typeof data.controlToken === 'string' && data.controlToken) {
          agentTokenRef.current = data.controlToken;
        }
        if (data.available) {
          localAvailable = true;
          localHighFps = Boolean(data.highFps);
          localDevices = Array.isArray(data.devices) ? data.devices : [];
        }
      }
    } catch {
      // Local agent not running
    }

    let serverAvailable = false;
    let serverHighFps = false;
    let serverDevices: AdbDevice[] = [];

    try {
      const srvTok = await ensureServerControlToken();
      const params = new URLSearchParams();
      if (roomCodeRef.current && sessionTokenRef.current) {
        const auth =
          nativeAuthHashRef.current ||
          (await computeAuthHashHex(roomCodeRef.current, sessionTokenRef.current));
        params.set('code', roomCodeRef.current.trim().toUpperCase());
        params.set('auth', auth);
      }
      const q = params.toString();
      const res = await fetch(`/api/adb/status${q ? `?${q}` : ''}`, {
        headers: srvTok ? { Authorization: `Bearer ${srvTok}` } : undefined,
        signal: AbortSignal.timeout(2500),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          available: boolean;
          highFps?: boolean;
          devices: AdbDevice[];
        };
        serverAvailable = Boolean(data.available);
        serverHighFps = Boolean(data.highFps);
        serverDevices = Array.isArray(data.devices) ? data.devices : [];
      }
    } catch {
      // Ignore transient server ADB status failure
    }

    const mergedMap = new Map<string, AdbDevice>();
    for (const d of [...serverDevices, ...localDevices]) {
      if (d && d.serial && !mergedMap.has(d.serial)) {
        mergedMap.set(d.serial, d);
      }
    }
    const mergedDevices = Array.from(mergedMap.values());

    if (localAvailable) {
      setBridgeOrigin('local-agent');
      setHighFps(localHighFps || serverHighFps);
      setDevices(mergedDevices);
      return;
    }

    if (serverAvailable || mergedDevices.length > 0) {
      setBridgeOrigin('server');
      setHighFps(serverHighFps);
      setDevices(mergedDevices);
      return;
    }

    setBridgeOrigin('none');
    setHighFps(false);
    setDevices([]);
  }, [ensureServerControlToken]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus, roomCode, sessionToken]);

  useEffect(() => {
    let timerId: number | null = null;
    const scheduleNext = () => {
      const delay = streamingRef.current ? 9000 : 4000;
      timerId = window.setTimeout(async () => {
        await refreshStatus();
        scheduleNext();
      }, delay);
    };
    scheduleNext();

    return () => {
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [refreshStatus]);

  useEffect(() => {
    return () => {
      wsRef.current?.close();
      disposeH264Decoder();
      blobUrlRingRef.current.forEach((u) => URL.revokeObjectURL(u));
      blobUrlRingRef.current = [];
    };
  }, [disposeH264Decoder]);

  const apiBase = bridgeOrigin === 'local-agent' ? 'http://127.0.0.1:3845' : '/api/adb';

  const pairDevice = useCallback(
    async (address: string, code: string) => {
      setStatusMessage(null);
      const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
      const res = await fetch(`${apiBase}/pair`, {
        method: 'POST',
        headers,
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
    [apiBase, buildAuthHeaders, refreshStatus]
  );

  const connectDevice = useCallback(
    async (address: string) => {
      setStatusMessage(null);
      const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
      const res = await fetch(`${apiBase}/connect`, {
        method: 'POST',
        headers,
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
    [apiBase, buildAuthHeaders, refreshStatus]
  );

  const listAdbFiles = useCallback(
    async (targetPath: string, serialOverride?: string) => {
      const serial = serialOverride || selectedDevice?.serial || devices[0]?.serial;
      if (!serial || bridgeOrigin === 'none' || serial.startsWith('native:')) return;
      setAdbFilesLoading(true);
      try {
        const params = new URLSearchParams({ serial, path: targetPath });
        const headers = await buildAuthHeaders();
        const res = await fetch(`${apiBase}/ls?${params.toString()}`, { headers });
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
    [apiBase, bridgeOrigin, buildAuthHeaders, devices, selectedDevice]
  );

  const pullAdbFile = useCallback(
    async (remotePath: string) => {
      const serial = selectedDevice?.serial || devices[0]?.serial;
      if (!serial || bridgeOrigin === 'none' || serial.startsWith('native:')) return;
      const params = new URLSearchParams({ serial, path: remotePath });
      const headers = await buildAuthHeaders();
      const res = await fetch(`${apiBase}/pull?${params.toString()}`, { headers });
      if (!res.ok) return;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = remotePath.split('/').pop() || 'file';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    },
    [apiBase, bridgeOrigin, buildAuthHeaders, devices, selectedDevice]
  );

  const pushFileToAdb = useCallback(
    async (file: File, destDir = '/sdcard/Download') => {
      const serial = selectedDevice?.serial || devices[0]?.serial;
      if (!serial || bridgeOrigin === 'none' || serial.startsWith('native:')) return false;
      try {
        const buf = await file.arrayBuffer();
        const headers = await buildAuthHeaders({
          'Content-Type': 'application/octet-stream',
          'X-Adb-Serial': serial,
          'X-File-Name': file.name,
          'X-Adb-Dest': destDir,
        });
        const res = await fetch(`${apiBase}/push`, {
          method: 'POST',
          headers,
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
    [apiBase, bridgeOrigin, buildAuthHeaders, devices, selectedDevice]
  );

  const bumpFpsCounter = () => {
    const win = frameCountWindowRef.current;
    win.count += 1;
    const elapsed = Date.now() - win.startedAt;
    if (elapsed >= 1000) {
      setAdbFps(Math.round((win.count * 1000) / elapsed));
      frameCountWindowRef.current = { count: 0, startedAt: Date.now() };
    }
  };

  const pushJpegBlob = useCallback((blob: Blob) => {
    const nextUrl = URL.createObjectURL(blob);
    blobUrlRingRef.current.push(nextUrl);
    if (blobUrlRingRef.current.length > 3) {
      const oldest = blobUrlRingRef.current.shift();
      if (oldest) URL.revokeObjectURL(oldest);
    }
    setAdbFrameUrl(nextUrl);
    bumpFpsCounter();
  }, []);

  const requestNativeJpegFallback = useCallback(() => {
    if (jpegFallbackRequestedRef.current) return;
    jpegFallbackRequestedRef.current = true;
    disposeH264Decoder();
    const ws = wsRef.current;
    const key = nativeAesKeyRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || !key) return;
    const bytes = new TextEncoder().encode(JSON.stringify({ type: 'stream_mode', mode: 'jpeg' }));
    void encryptNativePacket(key, TYPE_JSON, bytes).then((pkt) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(pkt);
      }
    });
  }, [disposeH264Decoder]);

  const feedH264Chunk = useCallback(
    (chunk: Uint8Array) => {
      if (typeof VideoDecoder === 'undefined') {
        requestNativeJpegFallback();
        return;
      }
      const isKey = hasAnnexBKeyframeOrConfig(chunk);
      if (!h264SeenKeyRef.current) {
        if (!isKey) return;
        h264SeenKeyRef.current = true;
      }

      if (!videoDecoderRef.current || videoDecoderRef.current.state === 'closed') {
        if (!h264CanvasRef.current) {
          h264CanvasRef.current = document.createElement('canvas');
        }
        const canvas = h264CanvasRef.current;
        const decoder = new VideoDecoder({
          output: (frame) => {
            try {
              h264ErrorCountRef.current = 0;
              if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
                canvas.width = frame.displayWidth;
                canvas.height = frame.displayHeight;
              }
              const ctx = canvas.getContext('2d');
              if (ctx) {
                ctx.drawImage(frame, 0, 0, canvas.width, canvas.height);
                if (!h264StreamRef.current) {
                  const stream = canvas.captureStream(30);
                  h264StreamRef.current = stream;
                  setAdbMediaStream(stream);
                }
              }
              bumpFpsCounter();
            } finally {
              frame.close();
            }
          },
          error: () => {
            h264SeenKeyRef.current = false;
            h264ErrorCountRef.current += 1;
            if (h264ErrorCountRef.current >= 2) {
              requestNativeJpegFallback();
            }
          },
        });
        try {
          decoder.configure({ codec: 'avc1.42E01F', optimizeForLatency: true });
          videoDecoderRef.current = decoder;
        } catch {
          requestNativeJpegFallback();
          return;
        }
      }

      const decoder = videoDecoderRef.current;
      if (decoder && decoder.state === 'configured') {
        try {
          decoder.decode(
            new EncodedVideoChunk({
              type: isKey ? 'key' : 'delta',
              timestamp: Math.round(performance.now() * 1000),
              data: chunk,
            })
          );
        } catch {
          h264SeenKeyRef.current = false;
          h264ErrorCountRef.current += 1;
          if (h264ErrorCountRef.current >= 2) {
            requestNativeJpegFallback();
          }
        }
      }
    },
    [requestNativeJpegFallback]
  );

  const startMirror = useCallback(
    (device: AdbDevice, qualityOverride?: AdbQuality) => {
      const q = qualityOverride ?? adbQuality;
      setAdbQuality(q);
      h264ErrorCountRef.current = 0;
      jpegFallbackRequestedRef.current = false;
      wsRef.current?.close();
      disposeH264Decoder();
      setAdbFrameUrl(null);

      const isNative = device.serial.startsWith('native:');
      const wsUrl =
        bridgeOrigin === 'local-agent' && !isNative
          ? 'ws://127.0.0.1:3845'
          : `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/ws-adb`;

      const ws = new WebSocket(wsUrl);
      ws.binaryType = isNative ? 'arraybuffer' : 'blob';
      wsRef.current = ws;
      setSelectedDevice(device);
      frameCountWindowRef.current = { count: 0, startedAt: Date.now() };
      setAdbFps(0);

      ws.onopen = async () => {
        setStreaming(true);
        setStatusMessage(`Streaming ${device.model || device.serial}...`);
        const auth =
          isNative && roomCodeRef.current && sessionTokenRef.current
            ? nativeAuthHashRef.current ||
              (await computeAuthHashHex(roomCodeRef.current, sessionTokenRef.current))
            : undefined;
        const controlToken = !isNative
          ? bridgeOrigin === 'local-agent'
            ? agentTokenRef.current
            : controlTokenRef.current || (await ensureServerControlToken())
          : undefined;
        ws.send(
          JSON.stringify({
            type: 'start',
            serial: device.serial,
            quality: q,
            auth,
            controlToken,
          })
        );
      };

      ws.onmessage = async (ev) => {
        if (isNative && ev.data instanceof ArrayBuffer) {
          let key = nativeAesKeyRef.current;
          if (!key && roomCodeRef.current && sessionTokenRef.current) {
            key = await deriveNativeAesKey(roomCodeRef.current, sessionTokenRef.current);
            nativeAesKeyRef.current = key;
          }
          if (!key) return;
          const decoded = await decryptNativePacket(key, ev.data);
          if (!decoded) return;
          if (decoded.typeByte === TYPE_JPEG) {
            pushJpegBlob(
              new Blob([decoded.payload.buffer as ArrayBuffer], { type: 'image/jpeg' })
            );
          } else if (decoded.typeByte === TYPE_H264) {
            feedH264Chunk(decoded.payload);
          } else if (decoded.typeByte === TYPE_JSON) {
            try {
              const obj = JSON.parse(new TextDecoder().decode(decoded.payload)) as {
                kind?: string;
                app?: string;
                title?: string;
                text?: string;
              };
              if (obj.kind === 'notification' && obj.text) {
                onNativeNotifRef.current?.({
                  app: obj.app || 'Android',
                  sender: obj.title || 'Notification',
                  message: obj.text,
                });
              }
            } catch {
              // Ignore malformed notification JSON
            }
          }
          return;
        }

        if (ev.data instanceof Blob && ev.data.size > 0) {
          pushJpegBlob(ev.data);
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
    [adbQuality, bridgeOrigin, disposeH264Decoder, ensureServerControlToken, feedH264Chunk, pushJpegBlob]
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
      const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
      const res = await fetch(`${apiBase}/connect`, {
        method: 'POST',
        headers,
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
    [apiBase, bridgeOrigin, buildAuthHeaders, pairDevice, startMirror]
  );

  const autoConnectWifiAdb = useCallback(async () => {
    if (bridgeOrigin === 'none') {
      return { ok: false, message: 'Laptop ADB helper is not running yet.' };
    }
    try {
      const headers = await buildAuthHeaders();
      const res = await fetch(`${apiBase}/auto-connect`, { method: 'POST', headers });
      const data = (await res.json()) as {
        ok: boolean;
        devices?: AdbDevice[];
        error?: string;
      };
      const list = data.devices || [];
      setDevices(list);
      const target = list.find((d) => d.state === 'device') || list[0];
      if (data.ok && target) {
        startMirror(target);
        const msg = `Mirroring ${target.model || target.serial} live`;
        setStatusMessage(msg);
        return { ok: true, message: msg };
      }
      const errMsg =
        data.error || 'No paired Wi-Fi phone found yet. Scan the Wireless Debugging QR once.';
      setStatusMessage(errMsg);
      return { ok: false, message: errMsg };
    } catch {
      return { ok: false, message: 'Could not reach laptop ADB helper.' };
    }
  }, [apiBase, bridgeOrigin, buildAuthHeaders, startMirror]);

  const qrPairAndMirror = useCallback(
    async (qrPayload: string) => {
      if (bridgeOrigin === 'none') {
        return {
          ok: false,
          message: 'Start the Laptop ADB helper once, then scan your phone QR code.',
        };
      }
      try {
        const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
        const res = await fetch(`${apiBase}/qr-pair`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ qrPayload }),
        });
        const data = (await res.json()) as {
          ok: boolean;
          devices?: AdbDevice[];
          error?: string;
        };
        const list = data.devices || [];
        setDevices(list);
        const target = list.find((d) => d.state === 'device') || list[0];
        if (data.ok && target) {
          startMirror(target);
          const msg = `Paired & mirroring ${target.model || target.serial} live!`;
          setStatusMessage(msg);
          return { ok: true, message: msg };
        }
        const errMsg = data.error || 'QR pairing could not finish. Try again.';
        setStatusMessage(errMsg);
        return { ok: false, message: errMsg };
      } catch {
        return { ok: false, message: 'QR pairing request failed.' };
      }
    },
    [apiBase, bridgeOrigin, buildAuthHeaders, startMirror]
  );

  const stopMirror = useCallback(() => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'stop' }));
    }
    wsRef.current?.close();
    wsRef.current = null;
    disposeH264Decoder();
    setStreaming(false);
    setAdbFps(0);
    setSelectedDevice(null);
    setAdbFrameUrl(null);
  }, [disposeH264Decoder]);

  const sendControlPayload = useCallback(async (payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    const dev = selectedDeviceRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || !dev) return;
    if (dev.serial.startsWith('native:')) {
      const key = nativeAesKeyRef.current;
      if (!key) return;
      const bytes = new TextEncoder().encode(JSON.stringify(payload));
      const packet = await encryptNativePacket(key, TYPE_JSON, bytes);
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(packet);
      }
    } else {
      ws.send(JSON.stringify(payload));
    }
  }, []);

  const sendAdbTap = useCallback(
    (normX: number, normY: number) => {
      if (!selectedDevice) return;
      const w = selectedDevice.width || 1080;
      const h = selectedDevice.height || 2400;
      void sendControlPayload({
        type: 'tap',
        x: Math.round(normX * w),
        y: Math.round(normY * h),
      });
    },
    [selectedDevice, sendControlPayload]
  );

  const sendAdbSwipe = useCallback(
    (x1: number, y1: number, x2: number, y2: number, durationMs: number) => {
      if (!selectedDevice) return;
      const w = selectedDevice.width || 1080;
      const h = selectedDevice.height || 2400;
      void sendControlPayload({
        type: 'swipe',
        x1: Math.round(x1 * w),
        y1: Math.round(y1 * h),
        x2: Math.round(x2 * w),
        y2: Math.round(y2 * h),
        duration: durationMs,
      });
    },
    [selectedDevice, sendControlPayload]
  );

  const sendAdbKey = useCallback(
    (keycode: string) => {
      void sendControlPayload({ type: 'key', keycode });
    },
    [sendControlPayload]
  );

  const sendAdbText = useCallback(
    (text: string) => {
      void sendControlPayload({ type: 'text', text });
    },
    [sendControlPayload]
  );

  const sendDesktopInput = useCallback(
    async (cmd: DesktopInputCommand) => {
      const endpoint =
        bridgeOriginRef.current === 'local-agent'
          ? 'http://127.0.0.1:3845/desktop-input'
          : '/api/desktop/input';
      try {
        const headers = await buildAuthHeaders({
          'Content-Type': 'application/json',
          'X-LocalDesk-Control': '1',
        });
        await fetch(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(cmd),
        });
      } catch {
        // Ignore transient local input failure
      }
    },
    [buildAuthHeaders]
  );

  const connectViaBluetooth = useCallback(async () => {
    if (bridgeOrigin === 'none') {
      return {
        ok: false,
        btPanActive: false,
        btPanUrls: [] as string[],
        message: 'Start the Laptop helper once or connect over Bluetooth Tethering.',
      };
    }
    try {
      const url =
        bridgeOrigin === 'local-agent'
          ? 'http://127.0.0.1:3845/bt-connect'
          : '/api/bluetooth/connect';
      const headers = await buildAuthHeaders();
      const res = await fetch(url, { method: 'POST', headers });
      const data = (await res.json()) as {
        ok: boolean;
        btPanActive?: boolean;
        btPanUrls?: string[];
        devices?: AdbDevice[];
        message?: string;
      };
      const list = data.devices || [];
      setDevices(list);
      const target = list.find((d) => d.state === 'device') || list[0];
      if (target) {
        startMirror(target);
        const msg = `Mirroring ${target.model || target.serial} over Bluetooth!`;
        setStatusMessage(msg);
        return {
          ok: true,
          btPanActive: Boolean(data.btPanActive),
          btPanUrls: data.btPanUrls || [],
          message: msg,
        };
      }
      const msg =
        data.message ||
        'Bluetooth link checked. Turn on Bluetooth Tethering on your phone, then scan QR or retry.';
      setStatusMessage(msg);
      return {
        ok: Boolean(data.ok),
        btPanActive: Boolean(data.btPanActive),
        btPanUrls: data.btPanUrls || [],
        message: msg,
      };
    } catch {
      return {
        ok: false,
        btPanActive: false,
        btPanUrls: [] as string[],
        message: 'Could not check Bluetooth bridge.',
      };
    }
  }, [bridgeOrigin, buildAuthHeaders, startMirror]);

  const openAndroidSettings = useCallback(
    async (
      target: 'cast' | 'display' | 'dev_options' | 'privacy' | 'apps' | 'bluetooth' | 'tether'
    ) => {
      const serial = selectedDevice?.serial || devices[0]?.serial;
      if (!serial || bridgeOrigin === 'none' || serial.startsWith('native:')) return false;
      try {
        const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
        const res = await fetch(`${apiBase}/open-settings`, {
          method: 'POST',
          headers,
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
    [apiBase, bridgeOrigin, buildAuthHeaders, devices, selectedDevice]
  );

  const refreshSmartViewStatus = useCallback(async () => {
    const endpoint =
      bridgeOriginRef.current === 'local-agent'
        ? 'http://127.0.0.1:3845/smartview-status'
        : '/api/smartview/status';
    try {
      const res = await fetch(endpoint, { signal: AbortSignal.timeout(3000) });
      if (res.ok) {
        const raw = (await res.json()) as {
          os?: string;
          platform?: string;
          receiverName?: string;
          receiverReady?: boolean;
          receiverAvailable?: boolean;
          receiverMode?: string;
          miracastSupported?: boolean;
          adbCastAvailable?: boolean;
          launchLabel?: string;
          receiverUri?: string | null;
          discoveredDisplays?: { name: string; address?: string; protocol: string }[];
        };
        const plat = raw.os || raw.platform || 'unknown';
        const mode = raw.receiverMode || '';
        const launchLabel =
          raw.launchLabel ||
          (mode === 'miracast-windows' || plat === 'win32'
            ? 'Windows Wireless Display (Miracast)'
            : mode === 'airplay-macos' || plat === 'darwin'
            ? 'macOS AirPlay Receiver'
            : mode === 'miracast-linux'
            ? 'GNOME Network Displays'
            : 'Smart View');
        const normalized: SmartViewStatus = {
          os: plat,
          receiverName: raw.receiverName || 'LocalDesk-PC',
          receiverReady: Boolean(raw.receiverReady ?? raw.receiverAvailable),
          miracastSupported: Boolean(
            raw.miracastSupported ?? (raw.receiverAvailable || plat === 'win32' || mode.includes('miracast'))
          ),
          adbCastAvailable: Boolean(raw.adbCastAvailable ?? bridgeOriginRef.current !== 'none'),
          discoveredDisplays: (raw.discoveredDisplays || []).map((d) => ({
            name: d.name,
            address: d.address || '',
            protocol: d.protocol,
          })),
          launchLabel,
          receiverUri: raw.receiverUri ?? null,
        };
        setSmartViewStatus(normalized);
        return normalized;
      }
    } catch {
      // Ignore transient Smart View probe failure
    }
    return null;
  }, []);

  useEffect(() => {
    void refreshSmartViewStatus();
  }, [refreshSmartViewStatus, bridgeOrigin]);

  const launchSmartView = useCallback(
    async (
      target: 'receiver' | 'phone_smartview' = 'receiver',
      serialOverride?: string
    ): Promise<{ ok: boolean; message: string; receiverUri?: string | null }> => {
      setSmartViewBusy(true);
      const endpoint =
        bridgeOriginRef.current === 'local-agent'
          ? 'http://127.0.0.1:3845/smartview-launch'
          : '/api/smartview/launch';
      const serial = serialOverride || selectedDeviceRef.current?.serial || devices[0]?.serial;
      try {
        const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
        const res = await fetch(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify({ target, serial }),
        });
        const data = (await res.json()) as {
          ok: boolean;
          message?: string;
          error?: string;
          receiverUri?: string | null;
        };
        const msg =
          data.message ||
          data.error ||
          (data.ok ? 'Smart View opened' : 'Could not launch Smart View');
        setStatusMessage(msg);
        await refreshSmartViewStatus();
        return { ok: Boolean(data.ok), message: msg, receiverUri: data.receiverUri };
      } catch {
        const msg = 'Smart View helper is offline on this host.';
        setStatusMessage(msg);
        return { ok: false, message: msg };
      } finally {
        setSmartViewBusy(false);
      }
    },
    [buildAuthHeaders, devices, refreshSmartViewStatus]
  );

  return {
    bridgeOrigin,
    isRemoteHosted,
    highFps,
    devices,
    selectedDevice,
    streaming,
    adbFrameUrl,
    adbMediaStream,
    adbQuality,
    adbFps,
    adbPath,
    adbFiles,
    adbFilesLoading,
    smartViewStatus,
    smartViewBusy,
    statusMessage,
    refreshStatus,
    refreshSmartViewStatus,
    launchSmartView,
    pairDevice,
    connectDevice,
    listAdbFiles,
    pullAdbFile,
    pushFileToAdb,
    startMirror,
    pairAndMirror,
    autoConnectWifiAdb,
    qrPairAndMirror,
    connectViaBluetooth,
    changeAdbQuality,
    stopMirror,
    sendAdbTap,
    sendAdbSwipe,
    sendAdbKey,
    sendAdbText,
    sendDesktopInput,
    openAndroidSettings,
  };
}
