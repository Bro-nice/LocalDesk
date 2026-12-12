/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  Bluetooth,
  Cast,
  Check,
  ChevronDown,
  Clipboard,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Laptop,
  LogOut,
  Mic,
  MicOff,
  MonitorSmartphone,
  Moon,
  PhoneIncoming,
  QrCode,
  RefreshCw,
  Settings,
  ShieldCheck,
  Smartphone,
  Sun,
  Trash2,
  UploadCloud,
  Volume2,
  WifiOff,
} from 'lucide-react';
import { CallsAlertsView, ClipboardView, FilesView } from './components/MinimalViews';
import { GamesArcade } from './components/GamesArcade';
import { InstallAppModal } from './components/InstallAppModal';
import { MobileCompanion } from './components/MobileCompanion';
import { PhoneStage } from './components/PhoneStage';
import { QrScannerModal } from './components/QrScannerModal';
import { ScamWarningModal } from './components/ScamWarningModal';
import { ShareScreenSetting } from './components/ShareScreenSetting';
import { sha256Hex } from './lib/crypto';
import { showDeviceNotification } from './lib/deviceNotifications';
import { AdbQuality, useAdbBridge } from './lib/useAdbBridge';
import { useBluetoothBridge } from './lib/useBluetoothBridge';
import {
  loadTurnRelayConfig,
  saveTurnRelayConfig,
  TurnRelayConfig,
  useBridgeClient,
} from './lib/useBridgeClient';
import { usePWAInstall } from './lib/usePWAInstall';
import {
  BridgeEvent,
  DesktopPlatform,
  MobilePlatform,
  NetworkProfile,
  VideoQualityPreset,
} from './types/bridge';

type AppNavView = 'mirror' | 'games' | 'files' | 'clipboard' | 'calls';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateUniqueRandomCode(): string {
  const randomValues = new Uint32Array(8);
  crypto.getRandomValues(randomValues);
  let raw = '';
  for (let i = 0; i < 8; i++) {
    raw += CODE_ALPHABET[randomValues[i] % CODE_ALPHABET.length];
  }
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

function generateSessionToken(): string {
  const randomValues = new Uint32Array(16);
  crypto.getRandomValues(randomValues);
  let raw = '';
  for (let i = 0; i < 16; i++) {
    raw += CODE_ALPHABET[randomValues[i] % CODE_ALPHABET.length];
  }
  return raw;
}

function getOrCreateSessionToken(): string {
  if (typeof sessionStorage === 'undefined') return generateSessionToken();
  const existing = sessionStorage.getItem('localdesk_session_token');
  if (existing && existing.length >= 12) return existing;
  const fresh = generateSessionToken();
  sessionStorage.setItem('localdesk_session_token', fresh);
  return fresh;
}

function detectDesktopOs(): DesktopPlatform {
  if (typeof navigator === 'undefined') return 'macos';
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes('mac')) return 'macos';
  if (ua.includes('linux')) return 'linux';
  return 'windows';
}

function getOrCreatePermanentId(): string {
  if (typeof localStorage === 'undefined') return '849-201-374';
  const existing =
    localStorage.getItem('localdesk_permanent_id') ||
    localStorage.getItem('airdesk_permanent_id');
  if (existing && /^\d{3}-\d{3}-\d{3}$/.test(existing)) {
    localStorage.setItem('localdesk_permanent_id', existing);
    localStorage.removeItem('airdesk_permanent_id');
    return existing;
  }
  const nums = new Uint32Array(3);
  crypto.getRandomValues(nums);
  const id = Array.from(nums)
    .map((n) => String(100 + (n % 900)))
    .join('-');
  localStorage.setItem('localdesk_permanent_id', id);
  return id;
}

export default function App() {
  const initialParams = useMemo(() => {
    if (typeof window === 'undefined') {
      return {
        mode: 'desktop' as const,
        code: '',
        token: '',
        openInstall: false,
        autoshare: false,
        tab: 'mirror' as AppNavView,
      };
    }
    const searchParams = new URLSearchParams(window.location.search);
    const rawHash = window.location.hash ? window.location.hash.replace(/^#/, '') : '';
    const hashParams = new URLSearchParams(rawHash.startsWith('/') ? rawHash.slice(1) : rawHash);
    const getParam = (key: string) => hashParams.get(key) ?? searchParams.get(key);
    const path = window.location.pathname.toLowerCase();
    const explicitMode = getParam('mode');
    const isMobileUa = /android|iphone|ipad|ipod/i.test(navigator.userAgent);
    const mode =
      explicitMode === 'mobile'
        ? ('mobile' as const)
        : explicitMode === 'desktop'
        ? ('desktop' as const)
        : isMobileUa
        ? ('mobile' as const)
        : ('desktop' as const);
    const tabParam = getParam('tab');
    const tab: AppNavView =
      tabParam === 'files' || tabParam === 'clipboard' || tabParam === 'calls'
        ? tabParam
        : 'mirror';
    return {
      mode,
      code: (getParam('code') || '').trim().toUpperCase(),
      token: (getParam('token') || '').trim(),
      openInstall:
        getParam('install') === '1' ||
        getParam('autoinstall') === '1' ||
        path === '/download' ||
        path === '/install',
      autoshare: getParam('autoshare') === '1',
      tab,
    };
  }, []);

  const permanentId = useMemo(() => getOrCreatePermanentId(), []);
  const [viewMode, setViewMode] = useState<'desktop' | 'mobile'>(initialParams.mode);
  const [roomCode, setRoomCode] = useState<string>(() => {
    if (initialParams.code) return initialParams.code;
    const saved =
      typeof localStorage !== 'undefined'
        ? localStorage.getItem('localdesk_room_code') || localStorage.getItem('airdesk_room_code')
        : null;
    if (saved && saved.length >= 6) {
      localStorage.setItem('localdesk_room_code', saved);
      localStorage.removeItem('airdesk_room_code');
      return saved;
    }
    const fresh = generateUniqueRandomCode();
    localStorage.setItem('localdesk_room_code', fresh);
    return fresh;
  });

  const [sessionToken, setSessionToken] = useState<string>(() => {
    if (initialParams.token && initialParams.token.length >= 8) {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.setItem('localdesk_session_token', initialParams.token);
      }
      return initialParams.token;
    }
    return getOrCreateSessionToken();
  });
  const [joinCodeInput, setJoinCodeInput] = useState('');
  const [joinTokenInput, setJoinTokenInput] = useState('');
  const [connectPassInput, setConnectPassInput] = useState('');
  const [connectPasswordHash, setConnectPasswordHash] = useState<string | undefined>(undefined);
  const [codeRegenerated, setCodeRegenerated] = useState(false);
  const [phoneCursor, setPhoneCursor] = useState<{
    x: number;
    y: number;
    visible: boolean;
    clickedAt: number;
  }>({ x: 0.5, y: 0.5, visible: false, clickedAt: 0 });
  const phoneCursorPosRef = useRef<{ x: number; y: number }>({ x: 0.5, y: 0.5 });
  const phoneCursorHideTimerRef = useRef<number | null>(null);
  const [desktopOs, setDesktopOs] = useState<DesktopPlatform>(() => detectDesktopOs());
  const [deviceName, setDeviceName] = useState<string>(() => {
    const os = detectDesktopOs();
    return os === 'macos' ? 'MacBook' : os === 'linux' ? 'Linux PC' : 'Windows PC';
  });
  const [mobileOs, setMobileOs] = useState<MobilePlatform>('ios');
  const [activeNav, setActiveNav] = useState<AppNavView>(initialParams.tab);
  const [previewMirror, setPreviewMirror] = useState(false);
  const [landscape, setLandscape] = useState(false);
  const [autoClipboardSync, setAutoClipboardSync] = useState(true);
  const [allowDesktopControl, setAllowDesktopControl] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [adbPanelOpen, setAdbPanelOpen] = useState(false);
  const [adbPairAddr, setAdbPairAddr] = useState('');
  const [adbPairCode, setAdbPairCode] = useState('');
  const [adbConnAddr, setAdbConnAddr] = useState('');
  const [reverseCastActive, setReverseCastActive] = useState(false);
  const [chatInput, setChatInput] = useState('');
  const [turnConfig, setTurnConfig] = useState<TurnRelayConfig>(
    () => loadTurnRelayConfig() ?? { urls: '', username: '', credential: '' }
  );
  const [turnSaved, setTurnSaved] = useState(false);

  const [isDark, setIsDark] = useState<boolean>(() => {
    if (typeof document === 'undefined') return false;
    return document.documentElement.classList.contains('dark');
  });
  const [baseAppUrl, setBaseAppUrl] = useState<string>(() =>
    typeof window !== 'undefined' ? window.location.origin : ''
  );
  const [lanUrls, setLanUrls] = useState<string[]>([]);
  const [useLanQr, setUseLanQr] = useState(false);
  const [installModalOpen, setInstallModalOpen] = useState<boolean>(initialParams.openInstall);
  const [scamWarningOpen, setScamWarningOpen] = useState<boolean>(false);
  const [showPairingOptions, setShowPairingOptions] = useState<boolean>(false);
  const [showMoreControls, setShowMoreControls] = useState<boolean>(false);
  const [showFirstTimeAdbPair, setShowFirstTimeAdbPair] = useState<boolean>(false);
  const [showManualAdbEntry, setShowManualAdbEntry] = useState<boolean>(false);
  const [qrAutoShare, setQrAutoShare] = useState<boolean>(true);
  const [qrScannerOpen, setQrScannerOpen] = useState<boolean>(false);
  const [smartViewPromptFrom, setSmartViewPromptFrom] = useState<string | null>(null);
  const [pendingRemoteAutoMirror, setPendingRemoteAutoMirror] = useState<boolean>(false);
  const [pendingRemoteBtMirror, setPendingRemoteBtMirror] = useState<boolean>(false);
  const [pendingRemoteAdbPair, setPendingRemoteAdbPair] = useState<{
    pairAddress?: string;
    pairCode?: string;
    connectAddress: string;
  } | null>(null);

  const pwa = usePWAInstall();
  const lastAutoClipboardRef = useRef<string>('');
  const quickDropInputRef = useRef<HTMLInputElement | null>(null);
  const allowDesktopControlRef = useRef<boolean>(false);
  allowDesktopControlRef.current = allowDesktopControl;
  const bridgePushNotifRef = useRef<
    ((n: { app: string; sender: string; message: string; canReply: boolean }) => void) | null
  >(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const searchParams = new URLSearchParams(window.location.search);
    const hashStr = window.location.hash || '';
    const hasSecretInSearch = searchParams.has('code') || searchParams.has('token');
    const hasSecretInHash = hashStr.includes('code=') || hashStr.includes('token=');
    if (hasSecretInSearch || hasSecretInHash) {
      searchParams.delete('code');
      searchParams.delete('token');
      searchParams.delete('autoshare');
      const remaining = searchParams.toString();
      const cleanUrl = `${window.location.pathname}${remaining ? `?${remaining}` : ''}`;
      window.history.replaceState({}, '', cleanUrl);
    }
  }, []);

  useEffect(() => {
    localStorage.setItem('localdesk_room_code', roomCode);
  }, [roomCode]);

  useEffect(() => {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem('localdesk_session_token', sessionToken);
    }
  }, [sessionToken]);

  useEffect(() => {
    fetch('/api/session-info')
      .then((r) => r.json())
      .then((data: { appUrl?: string; lanUrls?: string[]; btPanUrls?: string[]; tlsEnabled?: boolean }) => {
        const origin = typeof window !== 'undefined' ? window.location.origin : '';
        if (origin.startsWith('https://')) {
          setBaseAppUrl(origin.replace(/\/$/, ''));
        } else if (data.appUrl) {
          setBaseAppUrl(data.appUrl.replace(/\/$/, ''));
        }
        const combinedLocal = [
          ...(Array.isArray(data.btPanUrls) ? data.btPanUrls : []),
          ...(Array.isArray(data.lanUrls) ? data.lanUrls : []),
        ];
        if (combinedLocal.length > 0) {
          setLanUrls(combinedLocal);
          const host = typeof window !== 'undefined' ? window.location.hostname : '';
          const proto = typeof window !== 'undefined' ? window.location.protocol : '';
          if ((host === 'localhost' || host === '127.0.0.1') && (data.tlsEnabled || proto === 'http:')) {
            setUseLanQr(true);
          }
        }
      })
      .catch(() => {});
  }, []);

  const adb = useAdbBridge({
    roomCode,
    sessionToken,
    onNativeNotification: (notif) => {
      bridgePushNotifRef.current?.({
        app: notif.app,
        sender: notif.sender,
        message: notif.message,
        canReply: false,
      });
    },
  });
  const bt = useBluetoothBridge(adb.bridgeOrigin);

  const sendDesktopInputRef = useRef(adb.sendDesktopInput);
  sendDesktopInputRef.current = adb.sendDesktopInput;

  const handleRemoteBridgeEvent = useCallback((event: BridgeEvent) => {
    if (event.kind === 'adb:remote_pair') {
      setPendingRemoteAdbPair({
        pairAddress: event.pairAddress,
        pairCode: event.pairCode,
        connectAddress: event.connectAddress,
      });
    } else if (event.kind === 'adb:auto_mirror') {
      setPendingRemoteAutoMirror(true);
    } else if (event.kind === 'bluetooth:mirror_request') {
      setPendingRemoteBtMirror(true);
    } else if (event.kind === 'smartview:connect_request') {
      setSmartViewPromptFrom(event.deviceName ?? 'Phone');
    } else if (event.kind === 'desktop:input') {
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 720;
      if (event.action === 'delta_move' && (event.dx || event.dy)) {
        const nextX = Math.max(0.005, Math.min(0.995, phoneCursorPosRef.current.x + (event.dx || 0) / Math.max(320, vw)));
        const nextY = Math.max(0.005, Math.min(0.995, phoneCursorPosRef.current.y + (event.dy || 0) / Math.max(320, vh)));
        phoneCursorPosRef.current = { x: nextX, y: nextY };
        setPhoneCursor((prev) => ({ ...prev, x: nextX, y: nextY, visible: true }));
        if (phoneCursorHideTimerRef.current) window.clearTimeout(phoneCursorHideTimerRef.current);
        phoneCursorHideTimerRef.current = window.setTimeout(() => {
          setPhoneCursor((prev) => ({ ...prev, visible: false }));
        }, 4000);
      } else if (event.action === 'move' && typeof event.x === 'number' && typeof event.y === 'number') {
        const nextX = Math.max(0.005, Math.min(0.995, event.x));
        const nextY = Math.max(0.005, Math.min(0.995, event.y));
        phoneCursorPosRef.current = { x: nextX, y: nextY };
        setPhoneCursor((prev) => ({ ...prev, x: nextX, y: nextY, visible: true }));
      } else if (event.action === 'click') {
        const cx = (typeof event.x === 'number' ? event.x : phoneCursorPosRef.current.x) * vw;
        const cy = (typeof event.y === 'number' ? event.y : phoneCursorPosRef.current.y) * vh;
        setPhoneCursor((prev) => ({ ...prev, x: cx / vw, y: cy / vh, visible: true, clickedAt: Date.now() }));
        if (event.button !== 'right' && typeof document !== 'undefined') {
          const target = document.elementFromPoint(cx, cy) as HTMLElement | null;
          if (target) {
            target.click();
          }
        }
      } else if (event.action === 'scroll' && typeof event.deltaY === 'number') {
        window.scrollBy({ top: event.deltaY, behavior: 'auto' });
      }
      if (allowDesktopControlRef.current) {
        void sendDesktopInputRef.current({
          action: event.action,
          x: event.x,
          y: event.y,
          dx: event.dx,
          dy: event.dy,
          button: event.button,
          deltaY: event.deltaY,
          key: event.key,
          text: event.text,
        });
      }
    }
  }, []);

  const bridge = useBridgeClient({
    role: 'desktop',
    roomCode,
    sessionToken,
    deviceName,
    platform: desktopOs,
    connectPasswordHash,
    externalSharingLabel: adb.streaming
      ? bt.connectedDevice
        ? `Bluetooth Mirror (${bt.connectedDevice.name})`
        : 'Android Screen (Encrypted)'
      : null,
    onRemoteEvent: handleRemoteBridgeEvent,
  });

  bridgePushNotifRef.current = bridge.pushNotification;

  useEffect(() => {
    if (!pendingRemoteAdbPair) return;
    const req = pendingRemoteAdbPair;
    setPendingRemoteAdbPair(null);
    (async () => {
      setPreviewMirror(true);
      setAdbPanelOpen(true);
      const res = await adb.pairAndMirror(req);
      await bridge.sendEvent(
        { kind: 'adb:remote_status', ok: res.ok, message: res.message },
        { queueIfOffline: false }
      );
    })();
  }, [pendingRemoteAdbPair, adb, bridge]);

  useEffect(() => {
    if (!pendingRemoteAutoMirror) return;
    setPendingRemoteAutoMirror(false);
    (async () => {
      setPreviewMirror(true);
      setAdbPanelOpen(true);
      const res = await adb.autoConnectWifiAdb();
      await bridge.sendEvent(
        { kind: 'adb:remote_status', ok: res.ok, message: res.message },
        { queueIfOffline: false }
      );
    })();
  }, [pendingRemoteAutoMirror, adb, bridge]);

  useEffect(() => {
    if (!pendingRemoteBtMirror) return;
    setPendingRemoteBtMirror(false);
    (async () => {
      setPreviewMirror(true);
      setAdbPanelOpen(true);
      const res = await adb.connectViaBluetooth();
      await bridge.sendEvent(
        { kind: 'adb:remote_status', ok: res.ok, message: res.message },
        { queueIfOffline: false }
      );
    })();
  }, [pendingRemoteBtMirror, adb, bridge]);

  useEffect(() => {
    if (adb.streaming) {
      setMobileOs('android');
    } else if (bridge.remotePeer?.platform === 'android' || bridge.remotePeer?.platform === 'ios') {
      setMobileOs(bridge.remotePeer.platform);
    }
  }, [adb.streaming, bridge.remotePeer]);

  useEffect(() => {
    if (adb.devices.length > 0 && !adb.streaming) {
      setAdbPanelOpen(true);
    }
  }, [adb.devices.length, adb.streaming]);

  useEffect(() => {
    if (!autoClipboardSync || viewMode !== 'desktop') return;
    const onFocus = async () => {
      try {
        const text = await navigator.clipboard.readText();
        if (text && text !== lastAutoClipboardRef.current) {
          lastAutoClipboardRef.current = text;
          await bridge.sendClipboard(text);
        }
      } catch {
        // Clipboard access may require user gesture
      }
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [autoClipboardSync, viewMode, bridge]);

  const toggleTheme = () => {
    const next = !isDark;
    setIsDark(next);
    document.documentElement.classList.toggle('dark', next);
  };

  const handleRegenerateCode = useCallback(() => {
    let nextCode = generateUniqueRandomCode();
    while (nextCode === roomCode) {
      nextCode = generateUniqueRandomCode();
    }
    const nextToken = generateSessionToken();
    try {
      localStorage.setItem('localdesk_room_code', nextCode);
      sessionStorage.setItem('localdesk_session_token', nextToken);
    } catch {
      // Ignore storage failures
    }
    setJoinCodeInput('');
    setJoinTokenInput('');
    bridge.disconnect();
    setRoomCode(nextCode);
    setSessionToken(nextToken);
    setCodeRegenerated(true);
    window.setTimeout(() => setCodeRegenerated(false), 1800);
    window.setTimeout(() => {
      bridge.reconnect();
    }, 80);
  }, [bridge, roomCode]);

  const handleDisconnect = useCallback(() => {
    bridge.disconnect();
    adb.stopMirror();
    bt.disconnectBluetooth();
    setPreviewMirror(false);
    setAdbPanelOpen(false);
    setReverseCastActive(false);
    setAllowDesktopControl(false);
    setActiveNav('mirror');
    setRoomCode(generateUniqueRandomCode());
    setSessionToken(generateSessionToken());
    setQrScannerOpen(true);
  }, [adb, bridge, bt]);

  const handleConnectViaBluetooth = useCallback(async () => {
    const gattPromise =
      bt.webBtSupported && !bt.connectedDevice ? bt.pairWebBluetooth() : Promise.resolve(null);
    const btRes = await adb.connectViaBluetooth();
    const gattRes = await gattPromise;
    await bt.refreshBluetoothStatus();
    if (btRes.ok && btRes.btPanActive) {
      setUseLanQr(true);
    }
    if (adb.devices.some((d) => d.state === 'device') || gattRes?.ok) {
      setAdbPanelOpen(true);
    }
  }, [adb, bt]);

  const handleCopy = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1500);
    } catch {
      // Ignore clipboard denial
    }
  };

  const handleUnifiedFileDrop = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files);
      if (adb.streaming && adb.selectedDevice) {
        await Promise.all(list.map((file) => adb.pushFileToAdb(file)));
      }
      if (bridge.stage === 'connected' || !adb.streaming) {
        await bridge.sendFiles(list);
      }
    },
    [adb, bridge]
  );

  const startConfirmedReverseCast = useCallback(async () => {
    try {
      await bridge.requestDeviceNotifications();
      void showDeviceNotification('Screen Share Security Reminder', {
        body: 'Never share your screen or banking/OTP codes with strangers or unsolicited callers.',
        tag: 'localdesk-scam-warning',
      });
      if (!navigator.mediaDevices?.getDisplayMedia) return;
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 30, max: 60 } },
        audio: false,
      });
      stream.getVideoTracks()[0].onended = () => {
        setReverseCastActive(false);
        bridge.attachMediaStream(null, 'none');
      };
      await bridge.attachMediaStream(stream, 'laptop');
      setReverseCastActive(true);
    } catch {
      setReverseCastActive(false);
    }
  }, [bridge]);

  const toggleReverseCast = useCallback(async () => {
    if (reverseCastActive) {
      bridge.localStream?.getTracks().forEach((t) => t.stop());
      await bridge.attachMediaStream(null, 'none');
      setReverseCastActive(false);
      return;
    }
    setScamWarningOpen(true);
  }, [bridge, reverseCastActive]);

  const handleQualityChange = useCallback(
    (q: VideoQualityPreset) => {
      bridge.setVideoQuality(q);
      const mapped: AdbQuality = q === 'high' ? 'high' : q === 'fast' ? 'fast' : 'balanced';
      adb.changeAdbQuality(mapped);
    },
    [adb, bridge]
  );

  const btOrLanUrls = bt.btPanUrls.length > 0 ? [...bt.btPanUrls, ...lanUrls] : lanUrls;
  const activeQrBase =
    useLanQr && btOrLanUrls[0]
      ? btOrLanUrls[0].replace(/\/$/, '')
      : baseAppUrl;
  const pairingUrl = `${activeQrBase}/#mode=mobile&code=${encodeURIComponent(roomCode)}&token=${encodeURIComponent(sessionToken)}${qrAutoShare ? '&autoshare=1' : ''}`;
  const downloadAppUrl = `${baseAppUrl}/?autoinstall=1`;

  const isPaired = bridge.stage === 'connected' || adb.streaming;

  // Broadcast desktop mouse position live to the paired phone
  useEffect(() => {
    if (viewMode !== 'desktop' || bridge.stage !== 'connected') return;
    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
      const nx = e.clientX / Math.max(1, window.innerWidth);
      const ny = e.clientY / Math.max(1, window.innerHeight);
      bridge.sendCursor(nx, ny, true);
    };
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    return () => window.removeEventListener('pointermove', onPointerMove);
  }, [bridge.sendCursor, bridge.stage, viewMode]);

  if (viewMode === 'mobile') {
    return (
      <MobileCompanion
        initialRoomCode={roomCode}
        initialSessionToken={sessionToken}
        downloadAppUrl={downloadAppUrl}
        initialOpenInstall={initialParams.openInstall}
        initialAutoShare={initialParams.autoshare}
        onSwitchToDesktop={() => {
          setViewMode('desktop');
          window.history.replaceState({}, '', '/');
        }}
      />
    );
  }

  const showMirrorStage = isPaired || previewMirror;
  const activeNotificationCount = bridge.notifications.length;

  return (
    <div className="min-h-screen flex flex-col bg-[#F4F7F7] dark:bg-[#0B1012] text-slate-900 dark:text-slate-100">
      {/* Top Bar Contract: 3 clean zones */}
      <header className="h-14 px-6 border-b border-slate-200 dark:border-slate-800/90 bg-white dark:bg-[#12191C] flex items-center justify-between gap-8 shrink-0">
        <a
          href="/"
          className="text-lg font-display font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0"
        >
          LocalDesk
        </a>

        <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600 dark:text-slate-400">
          {(
            [
              { id: 'mirror', label: 'Mirror' },
              { id: 'games', label: 'Games' },
              { id: 'files', label: 'Send & Receive' },
              { id: 'clipboard', label: 'Clipboard' },
              { id: 'calls', label: 'Calls & Alerts' },
            ] as { id: AppNavView; label: string }[]
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveNav(item.id)}
              className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                activeNav === item.id
                  ? 'border-teal-600 dark:border-teal-400 text-slate-900 dark:text-white'
                  : 'border-transparent hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {item.id === 'calls' && activeNotificationCount > 0
                ? `${item.label} (${activeNotificationCount})`
                : item.label}
            </button>
          ))}
        </nav>

        <div className="shrink-0 flex items-center">
          {isPaired ? (
            <button
              type="button"
              onClick={handleDisconnect}
              className="px-4 py-2 text-xs font-medium rounded-xl bg-rose-600 hover:bg-rose-500 text-white transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5"
            >
              <LogOut className="w-3.5 h-3.5" />
              Disconnect
            </button>
          ) : bridge.stage === 'disconnected' ? (
            <button
              type="button"
              onClick={bridge.reconnect}
              className="px-4 py-2 text-xs font-medium rounded-xl bg-teal-600 hover:bg-teal-500 text-white transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Reconnect
            </button>
          ) : (
            <button
              type="button"
              onClick={handleRegenerateCode}
              className="px-4 py-2 text-xs font-medium rounded-xl bg-teal-600 hover:bg-teal-500 text-white transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5"
            >
              {codeRegenerated ? (
                <>
                  <Check className="w-3.5 h-3.5" />
                  Updated
                </>
              ) : (
                'New Code'
              )}
            </button>
          )}
        </div>
      </header>

      {/* Persistent Active Data Sharing Indicator (shown whenever sharing screen/files/audio) */}
      {bridge.activeSharingNotice && (
        <div className="bg-teal-500/10 border-b border-teal-500/30 px-6 py-2 flex items-center justify-between gap-4 text-xs text-teal-900 dark:text-teal-200">
          <div className="flex items-center gap-2 min-w-0">
            <ShieldCheck className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
            <span className="font-medium truncate">{bridge.activeSharingNotice.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setActiveNav('calls')}
            className="text-teal-700 dark:text-teal-300 hover:underline font-medium whitespace-nowrap shrink-0"
          >
            Notification Details
          </button>
        </div>
      )}

      {/* Locate Ring Banner */}
      {bridge.ringingAlert && (
        <div className="bg-amber-500/15 border-b border-amber-500/40 px-6 py-2.5 flex items-center justify-between gap-4 text-xs text-amber-950 dark:text-amber-100">
          <div className="flex items-center gap-2 min-w-0">
            <Volume2 className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
            <span className="font-semibold">
              Find My Device ring from {bridge.ringingAlert.fromDevice}
            </span>
          </div>
          <button
            type="button"
            onClick={bridge.dismissRingAlert}
            className="px-3 py-1 rounded-lg bg-amber-600 text-white text-xs font-semibold shrink-0"
          >
            Silence
          </button>
        </div>
      )}

      {/* Smart View Connection Prompt */}
      {smartViewPromptFrom && (
        <div className="bg-teal-600/10 border-b border-teal-500/40 px-6 py-2.5 flex items-center justify-between gap-4 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <Cast className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
            <span className="font-medium text-slate-900 dark:text-white truncate">
              {smartViewPromptFrom} requested a direct Smart View / Wireless Display link
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                void adb.launchSmartView('receiver');
                setSmartViewPromptFrom(null);
              }}
              className="px-3 py-1 rounded-lg bg-teal-600 text-white text-xs font-semibold"
            >
              Open Receiver
            </button>
            <button
              type="button"
              onClick={() => setSmartViewPromptFrom(null)}
              className="text-slate-500 hover:text-slate-800 dark:hover:text-white"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Incoming Remote URL Handoff Banner */}
      {bridge.pendingOpenUrl && (
        <div className="bg-white dark:bg-[#12191C] border-b border-slate-200 dark:border-slate-800 px-6 py-2.5 flex items-center justify-between gap-4 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <ExternalLink className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
            <span className="font-medium truncate">
              Link from {bridge.pendingOpenUrl.fromDevice}:{' '}
              <span className="font-mono text-slate-500">{bridge.pendingOpenUrl.url}</span>
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <a
              href={bridge.pendingOpenUrl.url}
              target="_blank"
              rel="noreferrer"
              onClick={bridge.dismissPendingOpenUrl}
              className="px-3 py-1 rounded-lg bg-teal-600 text-white text-xs font-semibold"
            >
              Open in Browser
            </a>
            <button
              type="button"
              onClick={bridge.dismissPendingOpenUrl}
              className="text-slate-500 hover:text-slate-800 dark:hover:text-white"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Incoming Call Banner */}
      {bridge.activeCall && activeNav !== 'calls' && (
        <div className="bg-white dark:bg-[#12191C] border-b border-slate-200 dark:border-slate-800 px-6 py-2.5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 text-xs">
            <PhoneIncoming className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
            <span className="font-medium text-slate-900 dark:text-white">
              {bridge.activeCall.status === 'ringing' ? 'Incoming Call: ' : 'Active Call: '}
              {bridge.activeCall.callerName}
            </span>
            <span className="text-slate-500 font-mono">{bridge.activeCall.callerNumber}</span>
          </div>
          <div className="flex items-center gap-2">
            {bridge.activeCall.status === 'ringing' ? (
              <>
                <button
                  type="button"
                  onClick={() => bridge.sendCallAction('answer')}
                  className="px-3 py-1 rounded-lg bg-teal-600 text-white text-xs font-medium"
                >
                  Answer
                </button>
                <button
                  type="button"
                  onClick={() => bridge.sendCallAction('decline')}
                  className="px-3 py-1 rounded-lg bg-rose-600 text-white text-xs font-medium"
                >
                  Decline
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setActiveNav('calls')}
                className="px-3 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium"
              >
                Call Controls
              </button>
            )}
          </div>
        </div>
      )}

      {/* Main Canvas */}
      <main className="flex-1 flex flex-col justify-center px-4 sm:px-6 pt-6 pb-20 md:py-8">
        {activeNav === 'mirror' && !showMirrorStage && (
          <div className="max-w-4xl w-full mx-auto space-y-6">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <h1 className="text-2xl sm:text-3xl font-display font-semibold tracking-tight text-slate-900 dark:text-white">
                  Mirror &amp; control your phone directly
                </h1>
                <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
                  Device-to-device only · Zero cloud storage · End-to-end encrypted with AES-256-GCM
                </p>
              </div>

              <div className="flex items-center gap-2">
                <div className="flex items-center gap-1 p-1 rounded-xl bg-white dark:bg-[#12191C] border border-slate-200 dark:border-slate-800">
                  {(['windows', 'macos', 'linux'] as const).map((os) => (
                    <button
                      key={os}
                      type="button"
                      onClick={() => setDesktopOs(os)}
                      className={`px-2.5 py-1 text-xs font-medium rounded-lg capitalize transition-colors ${
                        desktopOs === os
                          ? 'bg-teal-600 text-white'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {os === 'macos' ? 'macOS' : os}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={toggleTheme}
                  className="p-2 rounded-xl bg-white dark:bg-[#12191C] border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:border-teal-500"
                  aria-label="Toggle Light/Dark Theme"
                >
                  {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] px-4 py-3">
                <div className="font-semibold text-slate-900 dark:text-white">
                  1. Quick Browser Mirror
                </div>
                <p className="text-slate-500 dark:text-slate-400 mt-0.5">
                  Scan QR or enter code on any phone to view screens, cast your laptop, and drop files with zero installs.
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] px-4 py-3">
                <div className="font-semibold text-slate-900 dark:text-white">
                  2. Full Native Control (Android APK / Local Helper)
                </div>
                <p className="text-slate-500 dark:text-slate-400 mt-0.5">
                  Scan the same QR with the LocalDesk Android app for encrypted H.264 touch control &amp; live phone alerts.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-stretch">
              {/* Left Card: Connect with Code */}
              <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] p-6 flex flex-col justify-between gap-5">
                <div className="space-y-5">
                  <div className="rounded-xl bg-[#F4F7F7] dark:bg-slate-900/70 border border-slate-200/80 dark:border-slate-800 p-4 space-y-2.5">
                    <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                      <span>Your Pairing Code</span>
                      <button
                        type="button"
                        onClick={handleRegenerateCode}
                        className="text-teal-600 dark:text-teal-400 hover:underline flex items-center gap-1 font-medium"
                      >
                        {codeRegenerated ? (
                          <>
                            <Check className="w-3 h-3" />
                            Updated!
                          </>
                        ) : (
                          <>
                            <RefreshCw className="w-3 h-3" />
                            New Code
                          </>
                        )}
                      </button>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-2xl font-mono font-semibold tracking-widest text-slate-900 dark:text-white tabular-nums">
                        {roomCode}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleCopy(roomCode, 'room-code')}
                        className="px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-medium flex items-center gap-1.5 hover:border-teal-500 shrink-0"
                      >
                        {copiedKey === 'room-code' ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-teal-600" />
                            Copied
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            Copy
                          </>
                        )}
                      </button>
                    </div>
                    <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-200/70 dark:border-slate-800/80 text-[11px] text-slate-500 dark:text-slate-400">
                      <span className="truncate">
                        Passkey:{' '}
                        <span className="font-mono font-medium text-slate-700 dark:text-slate-200">
                          {sessionToken}
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => handleCopy(sessionToken, 'session-token')}
                        className="text-teal-600 dark:text-teal-400 hover:underline shrink-0"
                      >
                        {copiedKey === 'session-token' ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                  </div>

                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const clean = joinCodeInput.trim().toUpperCase();
                      if (clean.length >= 4) {
                        if (connectPassInput.trim()) {
                          const buf = new TextEncoder().encode(connectPassInput.trim()).buffer;
                          const h = await sha256Hex(buf);
                          setConnectPasswordHash(h);
                        } else {
                          setConnectPasswordHash(undefined);
                        }
                        if (joinTokenInput.trim()) {
                          setSessionToken(joinTokenInput.trim());
                        }
                        setRoomCode(clean);
                        setJoinCodeInput('');
                        setJoinTokenInput('');
                      }
                    }}
                    className="space-y-2"
                  >
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      Or enter code from your phone
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={joinCodeInput}
                        onChange={(e) => setJoinCodeInput(e.target.value.toUpperCase())}
                        placeholder="XXXX-XXXX"
                        className="flex-1 px-3.5 py-2.5 text-sm font-mono uppercase tracking-wider rounded-xl bg-[#F4F7F7] dark:bg-slate-900 border border-slate-200 dark:border-slate-800 focus:outline-none focus:border-teal-500"
                      />
                      <button
                        type="submit"
                        className="px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold transition-colors whitespace-nowrap"
                      >
                        Connect
                      </button>
                    </div>
                    <input
                      type="text"
                      value={joinTokenInput}
                      onChange={(e) => setJoinTokenInput(e.target.value.trim())}
                      placeholder="Pairing passkey (shown on peer)"
                      className="w-full px-3 py-2 text-xs font-mono rounded-xl bg-[#F4F7F7] dark:bg-slate-900 border border-slate-200 dark:border-slate-800 focus:outline-none focus:border-teal-500"
                    />
                    {bridge.roomError && (
                      <p className="text-xs text-rose-600 dark:text-rose-400">{bridge.roomError}</p>
                    )}
                  </form>

                  {bridge.savedDevices.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                        <span>Recent Devices</span>
                        <button
                          type="button"
                          onClick={() => void bridge.clearAllSavedDevices()}
                          className="hover:text-rose-600 dark:hover:text-rose-400"
                        >
                          Clear All
                        </button>
                      </div>
                      <div className="divide-y divide-slate-200/80 dark:divide-slate-800 rounded-xl border border-slate-200/80 dark:border-slate-800 overflow-hidden">
                        {bridge.savedDevices.slice(0, 2).map((dev) => (
                          <div
                            key={dev.roomCode}
                            className="px-3 py-2 flex items-center justify-between gap-2 text-xs bg-[#F4F7F7]/60 dark:bg-slate-900/50"
                          >
                            <button
                              type="button"
                              onClick={() => setRoomCode(dev.roomCode)}
                              className="min-w-0 text-left flex-1 hover:text-teal-600 dark:hover:text-teal-400"
                            >
                              <div className="font-medium truncate text-slate-800 dark:text-slate-200">
                                {dev.deviceName}
                              </div>
                              <div className="text-[11px] font-mono text-slate-500">
                                {dev.roomCode}
                              </div>
                            </button>
                            <button
                              type="button"
                              onClick={() => bridge.removeSavedDevice(dev.roomCode)}
                              className="p-1 text-slate-400 hover:text-rose-500"
                              aria-label="Remove Saved Device"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Collapsible Device & Security Options */}
                <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3 text-xs">
                  <button
                    type="button"
                    onClick={() => setShowPairingOptions((v) => !v)}
                    className="w-full flex items-center justify-between text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200"
                  >
                    <span className="flex items-center gap-1.5">
                      <ShieldCheck className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                      Direct E2EE · Device &amp; Security Options
                    </span>
                    <ChevronDown
                      className={`w-4 h-4 transition-transform ${showPairingOptions ? 'rotate-180' : ''}`}
                    />
                  </button>

                  {showPairingOptions && (
                    <div className="space-y-2.5 pt-1">
                      <div className="flex items-center gap-2">
                        <Laptop className="w-4 h-4 text-slate-400 shrink-0" />
                        <input
                          type="text"
                          value={deviceName}
                          onChange={(e) => setDeviceName(e.target.value)}
                          aria-label="Device Name"
                          className="flex-1 px-2.5 py-1.5 text-xs rounded-lg bg-[#F4F7F7] dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
                        />
                      </div>
                      <input
                        type="password"
                        value={connectPassInput}
                        onChange={(e) => setConnectPassInput(e.target.value)}
                        placeholder="Optional unattended password"
                        className="w-full px-2.5 py-1.5 text-xs rounded-lg bg-[#F4F7F7] dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
                      />
                      <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                        <span>
                          Permanent ID:{' '}
                          <button
                            type="button"
                            onClick={() => handleCopy(permanentId, 'perm-id')}
                            className="font-mono font-semibold text-slate-700 dark:text-slate-200 hover:underline"
                          >
                            {copiedKey === 'perm-id' ? 'Copied!' : permanentId}
                          </button>
                        </span>
                        <button
                          type="button"
                          onClick={() => bridge.setStrictP2P(!bridge.strictP2P)}
                          className={`px-2 py-1 rounded-md border font-medium ${
                            bridge.strictP2P
                              ? 'bg-teal-600 text-white border-teal-600'
                              : 'border-slate-200 dark:border-slate-700'
                          }`}
                        >
                          {bridge.strictP2P ? 'Strict P2P' : 'Auto Direct'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </section>

              {/* Right Card: Scan QR Code */}
              <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] p-6 flex flex-col items-center justify-between text-center gap-5">
                <div className="space-y-1">
                  <div className="flex items-center justify-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
                    <Smartphone className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                    <span>Scan QR with Phone</span>
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 max-w-xs">
                    {qrAutoShare
                      ? 'Scan with your phone camera to connect and start sharing your screen right away.'
                      : 'Point your phone camera here to connect wirelessly in one tap.'}
                  </p>
                </div>

                <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs">
                  <QRCodeSVG value={pairingUrl} size={172} level="M" />
                </div>

                <div className="w-full space-y-2.5">
                  <label className="inline-flex items-center justify-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={qrAutoShare}
                      onChange={(e) => setQrAutoShare(e.target.checked)}
                      className="rounded border-slate-300 text-teal-600 focus:ring-teal-500"
                    />
                    <span>Auto-start screen share on scan</span>
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    <button
                      type="button"
                      onClick={() => void adb.launchSmartView('receiver')}
                      className="py-2.5 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium flex items-center justify-center gap-1.5 hover:border-teal-500 whitespace-nowrap"
                    >
                      <Cast className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                      Smart View
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleConnectViaBluetooth()}
                      className="py-2.5 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium flex items-center justify-center gap-1.5 hover:border-teal-500 whitespace-nowrap"
                    >
                      <Bluetooth className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                      {bt.connectedDevice ? bt.connectedDevice.name : 'Bluetooth'}
                    </button>
                    <a
                      href={pairingUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="py-2.5 px-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Phone View
                    </a>
                  </div>
                  {(bt.btMessage || bt.btPanActive || adb.statusMessage) && (
                    <p className="text-[11px] text-teal-600 dark:text-teal-400 leading-snug">
                      {adb.statusMessage ||
                        bt.btMessage ||
                        `Bluetooth PAN link ready (${bt.btPanUrls[0]}) — no Wi-Fi or IP typing needed.`}
                    </p>
                  )}
                  {btOrLanUrls.length > 0 && (
                    <div className="space-y-1">
                      <button
                        type="button"
                        onClick={() => setUseLanQr((v) => !v)}
                        className="text-[11px] font-mono text-teal-600 dark:text-teal-400 hover:underline"
                      >
                        {useLanQr
                          ? bt.btPanUrls.length > 0
                            ? `Using Bluetooth PAN QR (${btOrLanUrls[0]}) · Switch to HTTPS`
                            : `Using Local Direct QR (${btOrLanUrls[0]}) · Switch to HTTPS`
                          : bt.btPanUrls.length > 0
                          ? `Use Bluetooth PAN QR (${bt.btPanUrls[0]})`
                          : `Use Local Direct QR (${btOrLanUrls[0]})`}
                      </button>
                      {activeQrBase.startsWith('http://') && (
                        <p className="text-[11px] text-amber-600 dark:text-amber-400 leading-snug">
                          HTTP local QR supports Files, Clipboard, ADB &amp; Smart View; browser screen capture requires HTTPS or the Native Android app.
                        </p>
                      )}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 pt-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setQrScannerOpen(true)}
                      className="text-teal-600 dark:text-teal-400 hover:underline flex items-center gap-1"
                    >
                      <QrCode className="w-3 h-3" />
                      Scan Phone QR
                    </button>
                    <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
                      ·
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopy(pairingUrl, 'pair-url')}
                      className="text-slate-600 dark:text-slate-300 hover:text-teal-600 dark:hover:text-teal-400 flex items-center gap-1"
                    >
                      {copiedKey === 'pair-url' ? (
                        <>
                          <Check className="w-3 h-3 text-teal-600" />
                          Copied Link
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" />
                          Copy Link
                        </>
                      )}
                    </button>
                    <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
                      ·
                    </span>
                    <button
                      type="button"
                      onClick={() => setInstallModalOpen(true)}
                      className="text-teal-600 dark:text-teal-400 hover:underline flex items-center gap-1"
                    >
                      <Download className="w-3 h-3" />
                      Install App
                    </button>
                  </div>
                </div>
              </section>
            </div>
          </div>
        )}

        {activeNav === 'mirror' && showMirrorStage && (
          <div className="max-w-5xl w-full mx-auto grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_340px] gap-8 items-start">
            <div className="flex justify-center">
              <PhoneStage
                mobileOs={mobileOs}
                onChangeMobileOs={setMobileOs}
                desktopOs={desktopOs}
                remoteStream={bridge.remoteStream}
                remoteFallbackFrameUrl={bridge.remoteFallbackFrameUrl}
                adbFrameUrl={adb.adbFrameUrl}
                adbMediaStream={adb.adbMediaStream}
                adbDeviceName={adb.selectedDevice?.model}
                onAdbTap={adb.sendAdbTap}
                onAdbSwipe={adb.sendAdbSwipe}
                onAdbKey={adb.sendAdbKey}
                onAdbText={adb.sendAdbText}
                remotePeer={bridge.remotePeer}
                isConnected={bridge.stage === 'connected'}
                landscape={landscape}
                onToggleLandscape={() => setLandscape((v) => !v)}
                onSendEvent={bridge.sendEvent}
                onDropFiles={handleUnifiedFileDrop}
                onPushClipboardText={bridge.sendClipboard}
                activeCall={bridge.activeCall}
                onOpenCallsView={() => setActiveNav('calls')}
                viewOnly={bridge.permissions.viewOnly}
                privacyCurtain={bridge.privacyCurtain}
                laserPoints={bridge.laserPoints}
                onLaserPoint={bridge.sendLaserPoint}
                whiteboardStrokes={bridge.whiteboardStrokes}
                onWhiteboardStroke={bridge.sendWhiteboardStroke}
                onClearWhiteboard={bridge.clearWhiteboard}
                onSendScannedImage={async (dataUrl, caption) =>
                  bridge.sendClipboardImage(dataUrl, 'image/jpeg', caption)
                }
                onOpenSmartView={() => void adb.launchSmartView('receiver')}
                smartViewLabel={adb.smartViewStatus?.launchLabel}
                onRequestMobileMirror={(mode) =>
                  bridge.sendEvent({ kind: 'screen:request_mirror', mode })
                }
                onOpenAdbSetup={() => setAdbPanelOpen(true)}
                onConnectBluetooth={() => void handleConnectViaBluetooth()}
                bluetoothDeviceName={bt.connectedDevice?.name ?? null}
              />
            </div>

            {/* Clean, Simplified Companion Control Card */}
            <aside className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                    {adb.streaming
                      ? adb.selectedDevice?.model ?? 'Android Device'
                      : bridge.stage === 'connected'
                      ? bridge.remotePeer?.deviceName ?? 'Phone Connected'
                      : `Code ${roomCode}`}
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                    {adb.streaming
                      ? `Live Android Mirror${adb.adbFps > 0 ? ` · ${adb.adbFps} fps` : ''}`
                      : bridge.networkProfile === 'offline'
                      ? `Offline Mode · ${bridge.queuedCount} queued`
                      : bridge.stage === 'connected'
                      ? `${
                          bridge.transportMode === 'webrtc-p2p' ? 'Direct P2P' : 'Encrypted'
                        }${bridge.rttMs ? ` · ${bridge.rttMs} ms` : ''}`
                      : 'Waiting for phone to join'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={toggleTheme}
                  className="p-2 rounded-xl border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 shrink-0"
                  aria-label="Toggle Theme"
                >
                  {isDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
                </button>
              </div>

              {bridge.authStatus === 'pending' && (
                <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-700 dark:text-amber-300">
                  Waiting for approval on phone...
                </div>
              )}

              {bridge.authStatus === 'rejected' && (
                <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-700 dark:text-rose-300">
                  {bridge.authMessage || 'Access declined by remote phone'}
                </div>
              )}

              {/* Primary Screen Mirror Action */}
              {adb.streaming ? (
                <button
                  type="button"
                  onClick={adb.stopMirror}
                  className="w-full py-2.5 px-4 rounded-xl bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 text-white text-xs font-semibold flex items-center justify-center gap-2"
                >
                  Stop Android Mirror
                </button>
              ) : bridge.stage === 'connected' && !bridge.remoteStream ? (
                <button
                  type="button"
                  onClick={() => bridge.sendEvent({ kind: 'screen:request_mirror', mode: 'screen' })}
                  className="w-full py-2.5 px-4 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
                >
                  <MonitorSmartphone className="w-4 h-4" />
                  Request Live Phone Screen
                </button>
              ) : null}

              {/* 4 Everyday Quick Actions */}
              <div className="grid grid-cols-2 gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => quickDropInputRef.current?.click()}
                  className="py-2.5 px-3 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-teal-500 font-medium flex items-center justify-center gap-1.5 whitespace-nowrap"
                >
                  <UploadCloud className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                  Send Files
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const text = await navigator.clipboard.readText();
                      if (text) await bridge.sendClipboard(text);
                    } catch {
                      setActiveNav('clipboard');
                    }
                  }}
                  className="py-2.5 px-3 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-teal-500 font-medium flex items-center justify-center gap-1.5 whitespace-nowrap"
                >
                  <Clipboard className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                  Clipboard
                </button>
                <button
                  type="button"
                  onClick={toggleReverseCast}
                  className={`py-2.5 px-3 rounded-xl border font-medium flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                    reverseCastActive
                      ? 'bg-teal-600 text-white border-teal-600'
                      : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-teal-500'
                  }`}
                >
                  <Cast className="w-3.5 h-3.5" />
                  {reverseCastActive ? 'Stop Cast' : 'Cast Laptop'}
                </button>
                <button
                  type="button"
                  onClick={() => bridge.togglePrivacyCurtain()}
                  className={`py-2.5 px-3 rounded-xl border font-medium flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                    bridge.privacyCurtain
                      ? 'bg-teal-600 text-white border-teal-600'
                      : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-teal-500'
                  }`}
                >
                  <EyeOff className="w-3.5 h-3.5" />
                  Privacy
                </button>
              </div>
              <input
                ref={quickDropInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) {
                    handleUnifiedFileDrop(e.target.files);
                    e.target.value = '';
                  }
                }}
              />
              {bridge.fileTransfers[0] && (
                <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center justify-between">
                  <span className="truncate">{bridge.fileTransfers[0].name}</span>
                  <span className="font-mono shrink-0 ml-2 tabular-nums">
                    {bridge.fileTransfers[0].progress}%
                  </span>
                </div>
              )}

              {reverseCastActive && (
                <label className="flex items-center justify-between gap-2 p-2.5 rounded-xl border border-teal-500/35 bg-teal-500/5 text-xs cursor-pointer select-none">
                  <span className="font-medium text-slate-800 dark:text-slate-100">
                    Allow phone to control PC mouse &amp; keyboard
                  </span>
                  <input
                    type="checkbox"
                    checked={allowDesktopControl}
                    onChange={(e) => setAllowDesktopControl(e.target.checked)}
                    className="rounded border-slate-300 text-teal-600 focus:ring-teal-500"
                  />
                </label>
              )}

              {/* Collapsible Drawer 1: Native Android & Local Control */}
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
                <button
                  type="button"
                  onClick={() => setAdbPanelOpen((v) => !v)}
                  className="w-full flex items-center justify-between text-xs font-semibold text-slate-900 dark:text-white"
                >
                  <span className="flex items-center gap-1.5">
                    <Bluetooth className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                    Native Android &amp; Local Control
                  </span>
                  <ChevronDown
                    className={`w-4 h-4 text-slate-400 transition-transform ${adbPanelOpen ? 'rotate-180' : ''}`}
                  />
                </button>

                {adbPanelOpen && (
                  <div className="space-y-2.5 text-xs">
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => void adb.launchSmartView('receiver')}
                        disabled={adb.smartViewBusy}
                        className="py-2.5 px-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap"
                      >
                        <Cast className="w-3.5 h-3.5" />
                        Smart View Receiver
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleConnectViaBluetooth()}
                        className="py-2.5 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-teal-500 text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap"
                      >
                        <Bluetooth className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                        {bt.connectedDevice ? bt.connectedDevice.name : 'Bluetooth'}
                      </button>
                    </div>
                    {adb.smartViewStatus?.discoveredDisplays &&
                      adb.smartViewStatus.discoveredDisplays.length > 0 && (
                        <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-2.5 space-y-1 text-[11px]">
                          <div className="font-semibold text-slate-700 dark:text-slate-200">
                            Nearby Cast / Smart View Displays
                          </div>
                          {adb.smartViewStatus.discoveredDisplays.map((d) => (
                            <div key={`${d.name}-${d.address}`} className="flex justify-between text-slate-500">
                              <span className="truncate">{d.name}</span>
                              <span className="font-mono shrink-0 ml-2">{d.protocol}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    {bt.btMessage && (
                      <p className="text-[11px] text-teal-600 dark:text-teal-400 leading-snug">
                        {bt.btMessage}
                      </p>
                    )}

                    {adb.bridgeOrigin === 'none' ? (
                      <div className="rounded-xl bg-[#F4F7F7] dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 p-3 space-y-2">
                        <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                          {adb.isRemoteHosted
                            ? 'Running on cloud preview: this browser tab cannot access your laptop USB/Bluetooth ports until you run the LocalDesk Helper or Native Rust Server on your computer:'
                            : 'For full Android screen & touch control over Bluetooth PAN or USB, run the local helper once on your computer:'}
                        </p>
                        <div className="grid grid-cols-2 gap-1.5">
                          <a
                            href="/api/adb/bridge-script"
                            download="localdesk-local-bridge.mjs"
                            className="py-2 px-2.5 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-[11px] font-medium flex items-center justify-center gap-1 whitespace-nowrap"
                          >
                            <Download className="w-3.5 h-3.5" />
                            Download Helper
                          </a>
                          <button
                            type="button"
                            onClick={() =>
                              handleCopy(
                                `curl -sL "${baseAppUrl}/api/adb/bridge-script" -o localdesk-local-bridge.mjs && node localdesk-local-bridge.mjs`,
                                'adb-unix'
                              )
                            }
                            className="py-2 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:border-teal-500 text-[11px] font-medium flex items-center justify-center gap-1 whitespace-nowrap"
                          >
                            <Copy className="w-3 h-3" />
                            {copiedKey === 'adb-unix' ? 'Copied' : 'Copy Command'}
                          </button>
                        </div>
                        <button
                          type="button"
                          onClick={adb.refreshStatus}
                          className="text-[11px] text-teal-600 dark:text-teal-400 hover:underline"
                        >
                          Check Connection
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {adb.devices.map((dev) => (
                          <div
                            key={dev.serial}
                            className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <div className="font-medium truncate">
                                {dev.model || dev.serial}
                              </div>
                              <div className="text-[10px] text-slate-500 font-mono">
                                {dev.serial}
                              </div>
                            </div>
                            {adb.selectedDevice?.serial === dev.serial && adb.streaming ? (
                              <button
                                type="button"
                                onClick={adb.stopMirror}
                                className="px-2.5 py-1 rounded-lg bg-rose-600 text-white text-[11px]"
                              >
                                Stop
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => adb.startMirror(dev)}
                                className="px-2.5 py-1 rounded-lg bg-teal-600 text-white text-[11px]"
                              >
                                Mirror
                              </button>
                            )}
                          </div>
                        ))}

                        <div className="grid grid-cols-2 gap-1.5">
                          <button
                            type="button"
                            onClick={() => setQrScannerOpen(true)}
                            className="py-2 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-teal-500 text-[11px] font-medium flex items-center justify-center gap-1.5 whitespace-nowrap"
                          >
                            <QrCode className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                            Scan Phone QR
                          </button>
                          <button
                            type="button"
                            onClick={() => void adb.connectViaBluetooth()}
                            className="py-2 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-teal-500 text-[11px] font-medium flex items-center justify-center gap-1 whitespace-nowrap"
                          >
                            <RefreshCw className="w-3 h-3 text-teal-600 dark:text-teal-400" />
                            Auto-Discover
                          </button>
                        </div>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                          Pair phone via Bluetooth (+ Bluetooth Tethering) or hold your QR code to the camera — no IP typing needed.
                        </p>

                        <button
                          type="button"
                          onClick={() => setShowManualAdbEntry((v) => !v)}
                          className="text-[11px] text-slate-500 dark:text-slate-400 hover:text-teal-600 dark:hover:text-teal-400 underline"
                        >
                          {showManualAdbEntry ? 'Hide manual IP & port' : 'Or enter IP & port manually'}
                        </button>

                        {showManualAdbEntry && (
                          <div className="space-y-2 pt-1">
                            <form
                              onSubmit={(e) => {
                                e.preventDefault();
                                if (adbConnAddr.trim()) adb.connectDevice(adbConnAddr.trim());
                              }}
                              className="flex items-center gap-1.5"
                            >
                              <input
                                type="text"
                                value={adbConnAddr}
                                onChange={(e) => setAdbConnAddr(e.target.value)}
                                placeholder="Phone IP:Port (e.g. 192.168.1.42:5555)"
                                className="flex-1 px-2.5 py-1.5 text-[11px] font-mono rounded-lg bg-[#F4F7F7] dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
                              />
                              <button
                                type="submit"
                                className="px-2.5 py-1.5 rounded-lg bg-slate-900 dark:bg-slate-800 text-white text-[11px]"
                              >
                                Connect
                              </button>
                            </form>

                            <button
                              type="button"
                              onClick={() => setShowFirstTimeAdbPair((v) => !v)}
                              className="text-[11px] text-teal-600 dark:text-teal-400 hover:underline"
                            >
                              {showFirstTimeAdbPair ? 'Hide 6-digit pairing' : 'First time? Pair with 6-digit code'}
                            </button>

                            {showFirstTimeAdbPair && (
                              <form
                                onSubmit={(e) => {
                                  e.preventDefault();
                                  if (adbPairAddr.trim() && adbPairCode.trim()) {
                                    adb.pairDevice(adbPairAddr.trim(), adbPairCode.trim());
                                  }
                                }}
                                className="grid grid-cols-[1fr_72px_auto] gap-1.5"
                              >
                                <input
                                  type="text"
                                  value={adbPairAddr}
                                  onChange={(e) => setAdbPairAddr(e.target.value)}
                                  placeholder="Pair IP:Port"
                                  className="px-2.5 py-1.5 text-[11px] font-mono rounded-lg bg-[#F4F7F7] dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
                                />
                                <input
                                  type="text"
                                  value={adbPairCode}
                                  onChange={(e) => setAdbPairCode(e.target.value)}
                                  placeholder="Code"
                                  className="px-2 py-1.5 text-[11px] font-mono rounded-lg bg-[#F4F7F7] dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
                                />
                                <button
                                  type="submit"
                                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px]"
                                >
                                  Pair
                                </button>
                              </form>
                            )}
                          </div>
                        )}

                        {adb.statusMessage && (
                          <p className="text-[11px] text-teal-600 dark:text-teal-400">
                            {adb.statusMessage}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Collapsible Drawer 2: Settings, Quality, Audio & Chat */}
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3">
                <button
                  type="button"
                  onClick={() => setShowMoreControls((v) => !v)}
                  className="w-full flex items-center justify-between text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  <span className="flex items-center gap-1.5">
                    <Settings className="w-3.5 h-3.5 text-slate-500" />
                    More Controls &amp; Device Settings
                  </span>
                  <ChevronDown
                    className={`w-4 h-4 text-slate-400 transition-transform ${showMoreControls ? 'rotate-180' : ''}`}
                  />
                </button>

                {showMoreControls && (
                  <div className="space-y-3 pt-1">
                    {bridge.fingerprint && (
                      <div className="text-[11px] text-slate-500 flex items-center justify-between">
                        <span className="flex items-center gap-1 text-teal-600 dark:text-teal-400">
                          <ShieldCheck className="w-3.5 h-3.5" />
                          E2EE Key
                        </span>
                        <span className="font-mono tabular-nums">{bridge.fingerprint}</span>
                      </div>
                    )}

                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <button
                        type="button"
                        onClick={bridge.toggleAudioShare}
                        className={`py-2 px-2.5 rounded-xl border font-medium flex items-center justify-center gap-1.5 whitespace-nowrap ${
                          bridge.audioSharing
                            ? 'bg-teal-600 text-white border-teal-600'
                            : 'border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        {bridge.audioSharing ? <Mic className="w-3.5 h-3.5" /> : <MicOff className="w-3.5 h-3.5" />}
                        {bridge.audioSharing ? 'Audio Live' : 'Share Audio'}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          bridge.updatePermissions({
                            viewOnly: !bridge.permissions.viewOnly,
                            allowControl: bridge.permissions.viewOnly,
                          })
                        }
                        className={`py-2 px-2.5 rounded-xl border font-medium flex items-center justify-center gap-1.5 whitespace-nowrap ${
                          bridge.permissions.viewOnly
                            ? 'bg-amber-600 text-white border-amber-600'
                            : 'border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        <Eye className="w-3.5 h-3.5" />
                        {bridge.permissions.viewOnly ? 'View Only' : 'Full Input'}
                      </button>
                    </div>

                    <ShareScreenSetting
                      os={desktopOs}
                      isSharingActive={reverseCastActive}
                      onToggleShare={async (nextEnabled) => {
                        if (nextEnabled !== reverseCastActive) {
                          await toggleReverseCast();
                        }
                      }}
                      adbConnected={adb.bridgeOrigin !== 'none' && adb.devices.length > 0}
                      onOpenAdbSettings={adb.openAndroidSettings}
                      compact
                    />

                    <label className="flex items-center justify-between gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none">
                      <span>Allow connected phone to control PC mouse &amp; keys</span>
                      <input
                        type="checkbox"
                        checked={allowDesktopControl}
                        onChange={(e) => setAllowDesktopControl(e.target.checked)}
                        className="rounded border-slate-300 text-teal-600 focus:ring-teal-500"
                      />
                    </label>

                    <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#F4F7F7] dark:bg-slate-900">
                      {(
                        [
                          { id: 'fast', label: 'Fast' },
                          { id: 'balanced', label: 'Balanced' },
                          { id: 'high', label: 'HD' },
                        ] as { id: VideoQualityPreset; label: string }[]
                      ).map((q) => (
                        <button
                          key={q.id}
                          type="button"
                          onClick={() => handleQualityChange(q.id)}
                          className={`py-1.5 text-[11px] font-medium rounded-lg transition-colors ${
                            bridge.videoQuality === q.id
                              ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                              : 'text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          {q.label}
                        </button>
                      ))}
                    </div>

                    <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#F4F7F7] dark:bg-slate-900">
                      {(
                        [
                          { id: 'adaptive', label: 'Direct' },
                          { id: 'low-bandwidth', label: 'Low BW' },
                          { id: 'offline', label: 'Offline' },
                        ] as { id: NetworkProfile; label: string }[]
                      ).map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => bridge.setNetworkProfile(p.id)}
                          className={`py-1.5 text-[11px] font-medium rounded-lg transition-colors ${
                            bridge.networkProfile === p.id
                              ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                              : 'text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                    {bridge.networkProfile === 'offline' && (
                      <p className="text-[11px] text-amber-600 dark:text-amber-400 flex items-center gap-1">
                        <WifiOff className="w-3 h-3 shrink-0" />
                        Buffering locally until back online
                      </p>
                    )}

                    {/* Quick Chat */}
                    <div className="space-y-1.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                      {bridge.chatMessages.length > 0 && (
                        <div className="space-y-1">
                          <div className="flex justify-end">
                            <button
                              type="button"
                              onClick={bridge.clearChatMessages}
                              className="text-[11px] text-slate-500 hover:text-rose-500"
                            >
                              Clear Chat
                            </button>
                          </div>
                          <div className="max-h-24 overflow-y-auto space-y-1 text-xs">
                            {bridge.chatMessages.slice(-4).map((m) => (
                              <div
                                key={m.id}
                                className={`p-2 rounded-lg ${
                                  m.senderRole === 'desktop'
                                    ? 'bg-teal-600/10 text-teal-900 dark:text-teal-200 ml-4'
                                    : 'bg-[#F4F7F7] dark:bg-slate-900 mr-4'
                                }`}
                              >
                                {m.text}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (!chatInput.trim()) return;
                          bridge.sendChatMessage(chatInput);
                          setChatInput('');
                        }}
                        className="flex items-center gap-1.5"
                      >
                        <input
                          type="text"
                          value={chatInput}
                          onChange={(e) => setChatInput(e.target.value)}
                          placeholder="Message phone..."
                          className="flex-1 px-2.5 py-1.5 text-xs rounded-lg bg-[#F4F7F7] dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
                        />
                        <button
                          type="submit"
                          className="px-3 py-1.5 rounded-lg bg-teal-600 text-white text-xs font-medium"
                        >
                          Send
                        </button>
                      </form>
                    </div>

                    <div className="space-y-1.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                      <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                        TURN Relay (Optional for 5G / Strict Firewalls)
                      </div>
                      <input
                        type="text"
                        value={turnConfig.urls}
                        onChange={(e) => setTurnConfig((c) => ({ ...c, urls: e.target.value }))}
                        placeholder="turn:relay.example.com:3478"
                        className="w-full px-2.5 py-1.5 text-[11px] font-mono rounded-lg bg-[#F4F7F7] dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
                      />
                      <div className="grid grid-cols-[1fr_1fr_auto] gap-1.5">
                        <input
                          type="text"
                          value={turnConfig.username || ''}
                          onChange={(e) =>
                            setTurnConfig((c) => ({ ...c, username: e.target.value }))
                          }
                          placeholder="Username"
                          className="px-2 py-1.5 text-[11px] rounded-lg bg-[#F4F7F7] dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
                        />
                        <input
                          type="password"
                          value={turnConfig.credential || ''}
                          onChange={(e) =>
                            setTurnConfig((c) => ({ ...c, credential: e.target.value }))
                          }
                          placeholder="Credential"
                          className="px-2 py-1.5 text-[11px] rounded-lg bg-[#F4F7F7] dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            saveTurnRelayConfig(turnConfig.urls.trim() ? turnConfig : null);
                            setTurnSaved(true);
                            setTimeout(() => setTurnSaved(false), 1800);
                          }}
                          className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:border-teal-500 text-[11px] font-medium"
                        >
                          {turnSaved ? 'Saved' : 'Save'}
                        </button>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => void bridge.sendDeviceRing(true)}
                      className="w-full py-2 px-3 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-teal-500 text-xs font-medium flex items-center justify-center gap-1.5"
                    >
                      <Volume2 className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                      Find / Ring Paired Phone
                    </button>

                    {!pwa.isInstalled && (
                      <button
                        type="button"
                        onClick={() => setInstallModalOpen(true)}
                        className="w-full py-2 px-3 rounded-xl border border-teal-500/35 bg-teal-500/10 text-teal-800 dark:text-teal-200 hover:border-teal-500 text-xs font-medium flex items-center justify-center gap-1.5"
                      >
                        <Download className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                        Install LocalDesk App
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => void bridge.clearAllLocalData()}
                      className="w-full py-2 px-3 rounded-xl border border-rose-500/35 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 text-xs font-medium flex items-center justify-center gap-1.5"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Delete All Saved History &amp; Files
                    </button>
                  </div>
                )}
              </div>

              {isPaired ? (
                <button
                  type="button"
                  onClick={handleDisconnect}
                  className="w-full py-2.5 px-4 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium flex items-center justify-center gap-2 transition-colors"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Disconnect &amp; Scan QR
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setPreviewMirror(false);
                    setQrScannerOpen(true);
                  }}
                  className="w-full py-2 text-xs text-teal-600 dark:text-teal-400 hover:underline font-medium"
                >
                  Open QR Code Scanner
                </button>
              )}
            </aside>
          </div>
        )}

        {activeNav === 'files' && (
          <FilesView
            fileTransfers={bridge.fileTransfers}
            networkProfile={bridge.networkProfile}
            queuedCount={bridge.queuedCount}
            onSendFiles={bridge.sendFiles}
            onDeleteFile={bridge.removeFileFromVault}
            onClearFiles={bridge.clearAllFiles}
            onFlushQueue={bridge.flushOfflineQueue}
            adbConnected={adb.bridgeOrigin !== 'none' && adb.devices.length > 0}
            adbPath={adb.adbPath}
            adbFiles={adb.adbFiles}
            adbFilesLoading={adb.adbFilesLoading}
            onListAdbFiles={adb.listAdbFiles}
            onPullAdbFile={adb.pullAdbFile}
            onPushAdbFile={adb.pushFileToAdb}
          />
        )}

        {activeNav === 'clipboard' && (
          <ClipboardView
            clipboardHistory={bridge.clipboardHistory}
            autoClipboardSync={autoClipboardSync}
            onToggleAutoClipboard={() => setAutoClipboardSync((v) => !v)}
            onSendClipboard={bridge.sendClipboard}
            onSendClipboardImage={bridge.sendClipboardImage}
            onSendOpenUrl={bridge.sendOpenUrl}
            onDeleteClipboardItem={bridge.deleteClipboardItem}
            onClearClipboard={bridge.clearClipboardHistory}
          />
        )}

        {activeNav === 'calls' && (
          <CallsAlertsView
            activeCall={bridge.activeCall}
            onCallAction={bridge.sendCallAction}
            notifications={bridge.notifications}
            onReplyNotification={bridge.replyNotification}
            onDismissNotification={bridge.dismissNotification}
            onClearNotifications={bridge.clearAllNotifications}
            activeSharingNotice={bridge.activeSharingNotice}
            notificationPermission={bridge.notificationPermission}
            onRequestDeviceNotifications={bridge.requestDeviceNotifications}
          />
        )}
        {activeNav === 'games' && (
          <GamesArcade
            isPaired={isPaired}
            peerName={bridge.remotePeer?.deviceName}
            remoteSelectedGame={bridge.remoteSelectedGame}
            onSelectGame={bridge.sendGameSelect}
            onSyncState={bridge.sendGameState}
            subscribeGameInput={bridge.subscribeGameInput}
          />
        )}
      </main>

      <nav
        aria-label="Mobile Desktop Navigation"
        className="md:hidden fixed bottom-0 inset-x-0 z-30 h-14 bg-white dark:bg-[#12191C] border-t border-slate-200 dark:border-slate-800 grid grid-cols-5"
      >
        {(
          [
            { id: 'mirror', label: 'Mirror' },
            { id: 'games', label: 'Games' },
            { id: 'files', label: 'Files' },
            { id: 'clipboard', label: 'Clipboard' },
            {
              id: 'calls',
              label: activeNotificationCount > 0 ? `Alerts (${activeNotificationCount})` : 'Alerts',
            },
          ] as { id: AppNavView; label: string }[]
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setActiveNav(item.id)}
            className={`text-xs font-medium whitespace-nowrap tabular-nums border-t-2 transition-colors ${
              activeNav === item.id
                ? 'border-teal-600 dark:border-teal-400 text-teal-600 dark:text-teal-400'
                : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {item.label}
          </button>
        ))}
      </nav>

      <InstallAppModal
        open={installModalOpen}
        onClose={() => setInstallModalOpen(false)}
        downloadUrl={downloadAppUrl}
        os={pwa.os}
        isInstallable={pwa.isInstallable}
        isInstalled={pwa.isInstalled}
        installing={pwa.installing}
        onTriggerInstall={pwa.install}
      />

      <ScamWarningModal
        open={scamWarningOpen}
        peerName={bridge.remotePeer?.deviceName}
        fingerprint={bridge.fingerprint}
        onCancel={() => setScamWarningOpen(false)}
        onConfirm={() => {
          setScamWarningOpen(false);
          void startConfirmedReverseCast();
        }}
      />

      <QrScannerModal
        open={qrScannerOpen}
        title="Scan Phone QR Code"
        subtitle="Scan your phone QR code to pair & mirror right away, or switch to show your laptop QR."
        preferredFacing="user"
        secondaryActionLabel="Show My Laptop Pairing QR Instead"
        onSecondaryAction={() => setQrScannerOpen(false)}
        onClose={() => setQrScannerOpen(false)}
        onScan={async (payload) => {
          setQrScannerOpen(false);
          const trimmed = payload.trim();
          if (trimmed.toUpperCase().startsWith('WIFI:')) {
            setPreviewMirror(true);
            setAdbPanelOpen(true);
            await adb.qrPairAndMirror(trimmed);
            return;
          }
          try {
            const parsedUrl = new URL(trimmed);
            const rawHash = parsedUrl.hash ? parsedUrl.hash.replace(/^#/, '') : '';
            const hashParams = new URLSearchParams(rawHash.startsWith('/') ? rawHash.slice(1) : rawHash);
            const code = (hashParams.get('code') || parsedUrl.searchParams.get('code') || '')
              .trim()
              .toUpperCase();
            const token = (hashParams.get('token') || parsedUrl.searchParams.get('token') || '').trim();
            if (token) {
              setSessionToken(token);
            }
            if (code) {
              setRoomCode(code);
              return;
            }
          } catch {
            // Not a URL; check plain code
          }
          if (/^[A-Z0-9-]{4,16}$/i.test(trimmed)) {
            setRoomCode(trimmed.toUpperCase());
          }
        }}
      />

      {/* Live Phone Remote Cursor Overlay */}
      {phoneCursor.visible && (
        <div
          aria-hidden="true"
          className="fixed z-[100] pointer-events-none transition-transform duration-75"
          style={{
            left: `${phoneCursor.x * 100}%`,
            top: `${phoneCursor.y * 100}%`,
            transform: 'translate(-2px, -2px)',
          }}
        >
          {Date.now() - phoneCursor.clickedAt < 380 && (
            <span className="absolute -left-3 -top-3 w-7 h-7 rounded-full border-2 border-teal-400 animate-ping" />
          )}
          <svg
            width="24"
            height="24"
            viewBox="0 0 24 24"
            fill="none"
            className="drop-shadow-lg"
          >
            <path
              d="M5 3L19 12L12.5 13.5L9.5 20L5 3Z"
              fill="#0D9488"
              stroke="#FFFFFF"
              strokeWidth="1.8"
              strokeLinejoin="round"
            />
          </svg>
        </div>
      )}
    </div>
  );
}
