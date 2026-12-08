/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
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
  RefreshCw,
  Settings,
  ShieldCheck,
  Smartphone,
  Sun,
  Trash2,
  UploadCloud,
  Usb,
  WifiOff,
} from 'lucide-react';
import { CallsAlertsView, ClipboardView, FilesView } from './components/MinimalViews';
import { InstallAppModal } from './components/InstallAppModal';
import { MobileCompanion } from './components/MobileCompanion';
import { PhoneStage, SyncedScreenState } from './components/PhoneStage';
import { ScamWarningModal } from './components/ScamWarningModal';
import { ShareScreenSetting } from './components/ShareScreenSetting';
import { sha256Hex } from './lib/crypto';
import { showDeviceNotification } from './lib/deviceNotifications';
import { AdbQuality, useAdbBridge } from './lib/useAdbBridge';
import { useBridgeClient } from './lib/useBridgeClient';
import { usePWAInstall } from './lib/usePWAInstall';
import {
  BridgeEvent,
  DesktopPlatform,
  MobilePlatform,
  NetworkProfile,
  VideoQualityPreset,
} from './types/bridge';

type AppNavView = 'mirror' | 'files' | 'clipboard' | 'calls';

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

function detectDesktopOs(): DesktopPlatform {
  if (typeof navigator === 'undefined') return 'macos';
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes('mac')) return 'macos';
  if (ua.includes('linux')) return 'linux';
  return 'windows';
}

function getOrCreatePermanentId(): string {
  if (typeof localStorage === 'undefined') return '849-201-374';
  const existing = localStorage.getItem('airdesk_permanent_id');
  if (existing && /^\d{3}-\d{3}-\d{3}$/.test(existing)) return existing;
  const nums = new Uint32Array(3);
  crypto.getRandomValues(nums);
  const id = Array.from(nums)
    .map((n) => String(100 + (n % 900)))
    .join('-');
  localStorage.setItem('airdesk_permanent_id', id);
  return id;
}

export default function App() {
  const initialParams = useMemo(() => {
    if (typeof window === 'undefined') {
      return { mode: 'desktop' as const, code: '', openInstall: false };
    }
    const params = new URLSearchParams(window.location.search);
    const path = window.location.pathname.toLowerCase();
    const explicitMode = params.get('mode');
    const isMobileUa = /android|iphone|ipad|ipod/i.test(navigator.userAgent);
    const mode =
      explicitMode === 'mobile'
        ? ('mobile' as const)
        : explicitMode === 'desktop'
        ? ('desktop' as const)
        : isMobileUa
        ? ('mobile' as const)
        : ('desktop' as const);
    return {
      mode,
      code: (params.get('code') || '').trim().toUpperCase(),
      openInstall:
        params.get('install') === '1' ||
        path === '/download' ||
        path === '/install',
    };
  }, []);

  const permanentId = useMemo(() => getOrCreatePermanentId(), []);
  const [viewMode, setViewMode] = useState<'desktop' | 'mobile'>(initialParams.mode);
  const [roomCode, setRoomCode] = useState<string>(() => {
    if (initialParams.code) return initialParams.code;
    const saved =
      typeof localStorage !== 'undefined'
        ? localStorage.getItem('airdesk_room_code')
        : null;
    if (saved && saved.length >= 6) return saved;
    const fresh = generateUniqueRandomCode();
    localStorage.setItem('airdesk_room_code', fresh);
    return fresh;
  });

  const [joinCodeInput, setJoinCodeInput] = useState('');
  const [connectPassInput, setConnectPassInput] = useState('');
  const [connectPasswordHash, setConnectPasswordHash] = useState<string | undefined>(undefined);
  const [desktopOs, setDesktopOs] = useState<DesktopPlatform>(() => detectDesktopOs());
  const [deviceName, setDeviceName] = useState<string>(() => {
    const os = detectDesktopOs();
    return os === 'macos' ? 'MacBook' : os === 'linux' ? 'Linux PC' : 'Windows PC';
  });
  const [mobileOs, setMobileOs] = useState<MobilePlatform>('ios');
  const [activeNav, setActiveNav] = useState<AppNavView>('mirror');
  const [previewMirror, setPreviewMirror] = useState(false);
  const [landscape, setLandscape] = useState(false);
  const [autoClipboardSync, setAutoClipboardSync] = useState(true);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [syncedScreen, setSyncedScreen] = useState<SyncedScreenState | null>(null);
  const [adbPanelOpen, setAdbPanelOpen] = useState(false);
  const [adbPairAddr, setAdbPairAddr] = useState('');
  const [adbPairCode, setAdbPairCode] = useState('');
  const [adbConnAddr, setAdbConnAddr] = useState('');
  const [reverseCastActive, setReverseCastActive] = useState(false);
  const [chatInput, setChatInput] = useState('');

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
  const [pendingRemoteAdbPair, setPendingRemoteAdbPair] = useState<{
    pairAddress?: string;
    pairCode?: string;
    connectAddress: string;
  } | null>(null);

  const pwa = usePWAInstall();
  const lastAutoClipboardRef = useRef<string>('');
  const quickDropInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    localStorage.setItem('airdesk_room_code', roomCode);
  }, [roomCode]);

  useEffect(() => {
    fetch('/api/session-info')
      .then((r) => r.json())
      .then((data: { appUrl?: string; lanUrls?: string[] }) => {
        const origin = typeof window !== 'undefined' ? window.location.origin : '';
        if (origin.startsWith('https://')) {
          setBaseAppUrl(origin.replace(/\/$/, ''));
        } else if (data.appUrl) {
          setBaseAppUrl(data.appUrl.replace(/\/$/, ''));
        }
        if (Array.isArray(data.lanUrls) && data.lanUrls.length > 0) {
          setLanUrls(data.lanUrls);
          const host = typeof window !== 'undefined' ? window.location.hostname : '';
          if (host === 'localhost' || host === '127.0.0.1') {
            setUseLanQr(true);
          }
        }
      })
      .catch(() => {});
  }, []);

  const adb = useAdbBridge();

  const handleRemoteBridgeEvent = useCallback((event: BridgeEvent) => {
    if (event.kind === 'screen:sync') {
      setSyncedScreen((prev) => ({
        activeApp: event.activeApp,
        noteDraft: event.noteDraft ?? prev?.noteDraft ?? '',
        locked: event.locked ?? prev?.locked ?? false,
        controlCenterOpen: event.controlCenterOpen ?? prev?.controlCenterOpen ?? false,
      }));
    } else if (event.kind === 'adb:remote_pair') {
      setPendingRemoteAdbPair({
        pairAddress: event.pairAddress,
        pairCode: event.pairCode,
        connectAddress: event.connectAddress,
      });
    }
  }, []);

  const bridge = useBridgeClient({
    role: 'desktop',
    roomCode,
    deviceName,
    platform: desktopOs,
    connectPasswordHash,
    externalSharingLabel: adb.streaming ? 'Android Screen (ADB)' : null,
    onRemoteEvent: handleRemoteBridgeEvent,
  });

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
    setRoomCode(generateUniqueRandomCode());
  }, []);

  const handleDisconnect = useCallback(() => {
    bridge.disconnect();
    adb.stopMirror();
    setPreviewMirror(false);
  }, [adb, bridge]);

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
        tag: 'airdesk-scam-warning',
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

  const activeQrBase = useLanQr && lanUrls[0] ? lanUrls[0].replace(/\/$/, '') : baseAppUrl;
  const pairingUrl = `${activeQrBase}/?mode=mobile&code=${roomCode}`;
  const downloadAppUrl = `${baseAppUrl}/?install=1`;

  if (viewMode === 'mobile') {
    return (
      <MobileCompanion
        initialRoomCode={roomCode}
        downloadAppUrl={downloadAppUrl}
        initialOpenInstall={initialParams.openInstall}
        onSwitchToDesktop={() => {
          setViewMode('desktop');
          window.history.replaceState({}, '', '/');
        }}
      />
    );
  }

  const isPaired = bridge.stage === 'connected' || adb.streaming;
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

        <div className="shrink-0 flex items-center gap-2">
          {!pwa.isInstalled && (
            <button
              type="button"
              onClick={() => setInstallModalOpen(true)}
              className="px-3 py-2 text-xs font-medium rounded-xl border border-slate-200 dark:border-slate-700 hover:border-teal-500 text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
              Install App
            </button>
          )}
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
              className="px-4 py-2 text-xs font-medium rounded-xl bg-teal-600 hover:bg-teal-500 text-white transition-colors whitespace-nowrap shrink-0"
            >
              New Code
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
      <main className="flex-1 flex flex-col justify-center px-6 py-8">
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
                        className="text-teal-600 dark:text-teal-400 hover:underline flex items-center gap-1"
                      >
                        <RefreshCw className="w-3 h-3" />
                        New Code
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
                        setRoomCode(clean);
                        setJoinCodeInput('');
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
                    Point your phone camera here to connect wirelessly in one tap.
                  </p>
                </div>

                <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs">
                  <QRCodeSVG value={pairingUrl} size={172} level="M" />
                </div>

                <div className="w-full space-y-2.5">
                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => handleCopy(pairingUrl, 'pair-url')}
                      className="py-2.5 px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium flex items-center justify-center gap-1.5 hover:border-teal-500"
                    >
                      {copiedKey === 'pair-url' ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-teal-600" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          Copy Link
                        </>
                      )}
                    </button>
                    <a
                      href={pairingUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="py-2.5 px-3 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Open Phone View
                    </a>
                  </div>
                  {lanUrls.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setUseLanQr((v) => !v)}
                      className="text-[11px] font-mono text-teal-600 dark:text-teal-400 hover:underline"
                    >
                      {useLanQr
                        ? `Offline LAN QR (${lanUrls[0]})`
                        : `Use Offline LAN QR (${lanUrls[0]})`}
                    </button>
                  )}
                  <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 pt-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setPreviewMirror(true)}
                      className="text-slate-600 dark:text-slate-300 hover:text-teal-600 dark:hover:text-teal-400"
                    >
                      Open Mirror Window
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
                adbFrameUrl={adb.adbFrameUrl}
                adbDeviceName={adb.selectedDevice?.model}
                onAdbTap={adb.sendAdbTap}
                onAdbSwipe={adb.sendAdbSwipe}
                onAdbKey={adb.sendAdbKey}
                onAdbText={adb.sendAdbText}
                syncedScreen={syncedScreen}
                remotePeer={bridge.remotePeer}
                isConnected={bridge.stage === 'connected'}
                landscape={landscape}
                onToggleLandscape={() => setLandscape((v) => !v)}
                onSendEvent={bridge.sendEvent}
                onDropFiles={handleUnifiedFileDrop}
                onPushClipboardText={bridge.sendClipboard}
                clipboardHistory={bridge.clipboardHistory}
                fileTransfers={bridge.fileTransfers}
                notifications={bridge.notifications}
                activeCall={bridge.activeCall}
                onOpenCallsView={() => setActiveNav('calls')}
                viewOnly={bridge.permissions.viewOnly}
                privacyCurtain={bridge.privacyCurtain}
                laserPoints={bridge.laserPoints}
                onLaserPoint={bridge.sendLaserPoint}
                onRequestMobileMirror={(mode) =>
                  bridge.sendEvent({ kind: 'screen:request_mirror', mode })
                }
                onOpenAdbSetup={() => setAdbPanelOpen(true)}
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

              {/* Collapsible Drawer 1: Android USB / Wi-Fi Full Control */}
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
                <button
                  type="button"
                  onClick={() => setAdbPanelOpen((v) => !v)}
                  className="w-full flex items-center justify-between text-xs font-semibold text-slate-900 dark:text-white"
                >
                  <span className="flex items-center gap-1.5">
                    <Usb className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                    Android Full Control (USB / Wi-Fi)
                  </span>
                  <ChevronDown
                    className={`w-4 h-4 text-slate-400 transition-transform ${adbPanelOpen ? 'rotate-180' : ''}`}
                  />
                </button>

                {adbPanelOpen && (
                  <div className="space-y-2.5 text-xs">
                    {adb.bridgeOrigin === 'none' ? (
                      <div className="rounded-xl bg-[#F4F7F7] dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 p-3 space-y-2">
                        <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                          For full Android screen &amp; touch control, run the local helper once on your computer:
                        </p>
                        <div className="grid grid-cols-2 gap-1.5">
                          <a
                            href="/api/adb/bridge-script"
                            download="airdesk-local-bridge.mjs"
                            className="py-2 px-2.5 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-[11px] font-medium flex items-center justify-center gap-1 whitespace-nowrap"
                          >
                            <Download className="w-3.5 h-3.5" />
                            Download Helper
                          </a>
                          <button
                            type="button"
                            onClick={() =>
                              handleCopy(
                                `curl -sL "${baseAppUrl}/api/adb/bridge-script" -o airdesk-local-bridge.mjs && node airdesk-local-bridge.mjs`,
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
                  Disconnect
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setPreviewMirror(false)}
                  className="w-full py-2 text-xs text-slate-500 hover:text-teal-600 dark:hover:text-teal-400"
                >
                  Back to QR &amp; Code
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
            onDeleteClipboardItem={bridge.deleteClipboardItem}
            onClearClipboard={bridge.clearClipboardHistory}
          />
        )}

        {activeNav === 'calls' && (
          <CallsAlertsView
            activeCall={bridge.activeCall}
            onTriggerSampleCall={() =>
              bridge.triggerCallState({
                callId: crypto.randomUUID(),
                status: 'ringing',
                callerName: 'Elena Vance',
                callerNumber: '+1 (650) 555-0148',
                direction: 'incoming',
                muted: false,
                speakerOn: true,
                audioRoutedToLaptop: true,
              })
            }
            onCallAction={bridge.sendCallAction}
            notifications={bridge.notifications}
            onReplyNotification={bridge.replyNotification}
            onDismissNotification={bridge.dismissNotification}
            onClearNotifications={bridge.clearAllNotifications}
            onTriggerSampleNotification={() =>
              bridge.pushNotification({
                app: 'Messages',
                sender: 'Jordan Kim',
                message: 'Sent the latest files — ready to review on your laptop?',
                canReply: true,
              })
            }
            activeSharingNotice={bridge.activeSharingNotice}
            notificationPermission={bridge.notificationPermission}
            onRequestDeviceNotifications={bridge.requestDeviceNotifications}
          />
        )}
      </main>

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
    </div>
  );
}
