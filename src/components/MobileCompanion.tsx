import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bell,
  Camera,
  Check,
  ChevronDown,
  Copy,
  Download,
  EyeOff,
  FileUp,
  FolderOpen,
  Lock,
  LogOut,
  MessageSquare,
  MonitorSmartphone,
  Phone,
  PhoneIncoming,
  PhoneOff,
  RefreshCw,
  Send,
  ShieldCheck,
  Smartphone,
  StickyNote,
  StopCircle,
  SwitchCamera,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react';
import { sha256Hex } from '../lib/crypto';
import { launchDeviceSettingsUri } from '../lib/deviceSettings';
import { showDeviceNotification } from '../lib/deviceNotifications';
import { useBridgeClient } from '../lib/useBridgeClient';
import { usePWAInstall } from '../lib/usePWAInstall';
import { BridgeEvent, LaserPoint } from '../types/bridge';
import { InstallAppModal } from './InstallAppModal';
import { ScamWarningModal } from './ScamWarningModal';
import { ShareScreenSetting } from './ShareScreenSetting';

interface MobileCompanionProps {
  initialRoomCode: string;
  downloadAppUrl?: string;
  initialOpenInstall?: boolean;
  onSwitchToDesktop: () => void;
}

function detectMobilePlatform(): 'android' | 'ios' {
  if (typeof navigator === 'undefined') return 'android';
  return /iphone|ipad|ipod/i.test(navigator.userAgent) ? 'ios' : 'android';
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

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatSpeed(bps: number): string {
  if (!bps || bps <= 0) return '';
  if (bps < 1024 * 1024) return `${Math.round(bps / 1024)} KB/s`;
  return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
}

type CompanionTab = 'connect' | 'mirror' | 'files' | 'alerts';
type MobileApp = 'home' | 'notes' | 'messages' | 'files' | 'dialer';

export const MobileCompanion: React.FC<MobileCompanionProps> = ({
  initialRoomCode,
  downloadAppUrl,
  initialOpenInstall = false,
  onSwitchToDesktop,
}) => {
  const permanentId = useMemo(() => getOrCreatePermanentId(), []);
  const pwa = usePWAInstall();
  const [installModalOpen, setInstallModalOpen] = useState(initialOpenInstall);
  const [activeTab, setActiveTab] = useState<CompanionTab>('connect');
  const [roomCode, setRoomCode] = useState(initialRoomCode);
  const [roomInput, setRoomInput] = useState(initialRoomCode);
  const [requireApproval, setRequireApproval] = useState(false);
  const [unattendedPass, setUnattendedPass] = useState('');
  const [unattendedHash, setUnattendedHash] = useState<string | undefined>(undefined);
  const [chatInput, setChatInput] = useState('');
  const [activeApp, setActiveApp] = useState<MobileApp>('home');
  const [noteDraft, setNoteDraft] = useState(
    'Ready for direct keyboard & trackpad control.\nDrag any file onto your laptop mirror window to send directly here.'
  );
  const [cursor, setCursor] = useState<{ x: number; y: number; visible: boolean }>({
    x: 0.5,
    y: 0.5,
    visible: false,
  });
  const [tapRipple, setTapRipple] = useState<{ x: number; y: number; id: string } | null>(null);
  const [clipInput, setClipInput] = useState('');
  const [copiedClipId, setCopiedClipId] = useState<string | null>(null);
  const [mirrorError, setMirrorError] = useState<string | null>(null);
  const [mirrorType, setMirrorType] = useState<'none' | 'screen' | 'camera'>('none');
  const [cameraFacing, setCameraFacing] = useState<'environment' | 'user'>('environment');
  const [mirrorRequestNotice, setMirrorRequestNotice] = useState<'screen' | 'camera' | null>(null);
  const [fileFilter, setFileFilter] = useState<'all' | 'inbound' | 'outbound'>('all');
  const [scamWarningOpen, setScamWarningOpen] = useState(false);
  const [androidMirrorSetupOpen, setAndroidMirrorSetupOpen] = useState(false);
  const [showConnectAdvanced, setShowConnectAdvanced] = useState(false);
  const [showAdbFirstPair, setShowAdbFirstPair] = useState(false);
  const [showDeviceSettings, setShowDeviceSettings] = useState(false);
  const [showCompanionSurface, setShowCompanionSurface] = useState(false);
  const [adbConnectAddr, setAdbConnectAddr] = useState(() =>
    typeof localStorage !== 'undefined' ? localStorage.getItem('airdesk_last_adb_ip') || '' : ''
  );
  const [adbPairAddr, setAdbPairAddr] = useState('');
  const [adbPairCode, setAdbPairCode] = useState('');
  const [adbRemoteStatus, setAdbRemoteStatus] = useState<{ ok: boolean; message: string } | null>(null);
  const [adbSending, setAdbSending] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const screenBoxRef = useRef<HTMLDivElement | null>(null);
  const reverseVideoRef = useRef<HTMLVideoElement | null>(null);
  const localPreviewRef = useRef<HTMLVideoElement | null>(null);
  const platform = useMemo(() => detectMobilePlatform(), []);
  const deviceName = platform === 'ios' ? 'iPhone' : 'Android Phone';

  useEffect(() => {
    if (!unattendedPass.trim()) {
      setUnattendedHash(undefined);
      return;
    }
    const enc = new TextEncoder().encode(unattendedPass.trim());
    sha256Hex(enc.buffer)
      .then(setUnattendedHash)
      .catch(() => setUnattendedHash(undefined));
  }, [unattendedPass]);

  const handleRemoteEvent = (event: BridgeEvent) => {
    switch (event.kind) {
      case 'input:cursor':
        setCursor({ x: event.x, y: event.y, visible: event.visible });
        break;
      case 'input:tap': {
        setTapRipple({ x: event.x, y: event.y, id: crypto.randomUUID() });
        setTimeout(() => setTapRipple(null), 500);
        const box = screenBoxRef.current?.getBoundingClientRect();
        if (box) {
          const clientX = box.left + event.x * box.width;
          const clientY = box.top + event.y * box.height;
          const el = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
          if (el && screenBoxRef.current?.contains(el)) {
            el.click();
          }
        }
        break;
      }
      case 'input:swipe':
        if (event.gesture === 'home' || event.gesture === 'edge-back') {
          setActiveApp('home');
        } else if (screenBoxRef.current) {
          const dy = (event.startY - event.endY) * 320;
          screenBoxRef.current.scrollBy({ top: dy, behavior: 'smooth' });
        }
        break;
      case 'input:scroll':
        if (screenBoxRef.current) {
          screenBoxRef.current.scrollBy({ top: event.deltaY });
        }
        break;
      case 'input:key':
        if (event.action === 'home' || event.action === 'back') {
          setActiveApp('home');
        } else if (event.action === 'text' && event.text) {
          setActiveApp('notes');
          setNoteDraft((t) => t + event.text);
        } else if (event.action === 'backspace') {
          setNoteDraft((t) => t.slice(0, -1));
        } else if (event.action === 'enter') {
          setNoteDraft((t) => t + '\n');
        }
        break;
      case 'screen:sync':
        if (
          event.activeApp === 'home' ||
          event.activeApp === 'notes' ||
          event.activeApp === 'messages' ||
          event.activeApp === 'files' ||
          event.activeApp === 'dialer'
        ) {
          setActiveApp(event.activeApp);
        }
        if (typeof event.noteDraft === 'string') {
          setNoteDraft(event.noteDraft);
        }
        break;
      case 'screen:request_mirror':
        // Browsers require a direct user tap before getDisplayMedia/getUserMedia;
        // jump straight to Mirror tab and highlight the 1-tap allow card.
        setMirrorError(null);
        setMirrorRequestNotice(event.mode);
        setActiveTab('mirror');
        break;
      case 'adb:remote_status':
        setAdbSending(false);
        setAdbRemoteStatus({ ok: event.ok, message: event.message });
        break;
    }
  };

  const bridge = useBridgeClient({
    role: 'mobile',
    roomCode,
    deviceName,
    platform,
    unattendedPasswordHash: unattendedHash,
    requireApproval,
    onRemoteEvent: handleRemoteEvent,
  });

  useEffect(() => {
    const el = reverseVideoRef.current;
    if (el && bridge.remoteStream) {
      el.srcObject = bridge.remoteStream;
      el.play().catch(() => {});
    }
  }, [bridge.remoteStream]);

  useEffect(() => {
    const el = localPreviewRef.current;
    if (el) {
      el.srcObject = bridge.localStream;
      if (bridge.localStream) {
        el.play().catch(() => {});
      }
    }
  }, [bridge.localStream]);

  const navigateApp = (app: MobileApp) => {
    setActiveApp(app);
    bridge.sendEvent({
      kind: 'screen:sync',
      activeApp: app,
      noteDraft,
      locked: false,
      controlCenterOpen: false,
    });
  };

  const startConfirmedScreenShare = async () => {
    setMirrorError(null);
    setMirrorRequestNotice(null);
    await bridge.requestDeviceNotifications();
    void showDeviceNotification('Screen Share Security Reminder', {
      body: 'Never share your screen, banking apps, or OTP codes with strangers or unsolicited callers.',
      tag: 'airdesk-scam-warning',
    });

    try {
      if (!navigator.mediaDevices?.getDisplayMedia) {
        // Open seamless RustDesk-style Android full-OS Wireless ADB handoff without scary error popups
        setAndroidMirrorSetupOpen(true);
        return;
      }
      bridge.localStream?.getTracks().forEach((t) => t.stop());
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 30, max: 60 } },
        audio: false,
      });
      stream.getVideoTracks()[0].onended = () => {
        setMirrorType('none');
        void bridge.attachMediaStream(null, 'none');
      };
      await bridge.attachMediaStream(stream, 'screen');
      setMirrorType('screen');
      setAndroidMirrorSetupOpen(false);
    } catch (err) {
      if (platform === 'android') {
        setAndroidMirrorSetupOpen(true);
      } else {
        setMirrorError(err instanceof Error ? err.message : 'Unable to start screen mirror');
      }
    }
  };

  const requestStartScreenShare = () => {
    setScamWarningOpen(true);
  };

  const sendWirelessAdbToDesktop = async (e: React.FormEvent) => {
    e.preventDefault();
    const conn = adbConnectAddr.trim();
    if (!conn) return;
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('airdesk_last_adb_ip', conn);
    }
    setAdbSending(true);
    setAdbRemoteStatus(null);
    await bridge.sendEvent({
      kind: 'adb:remote_pair',
      connectAddress: conn,
      pairAddress: adbPairAddr.trim() || undefined,
      pairCode: adbPairCode.trim() || undefined,
    });
    window.setTimeout(() => setAdbSending(false), 6000);
  };

  const startCameraMirror = async (facing: 'environment' | 'user' = cameraFacing) => {
    setMirrorError(null);
    setMirrorRequestNotice(null);
    try {
      bridge.localStream?.getTracks().forEach((t) => t.stop());
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      stream.getVideoTracks()[0].onended = () => {
        setMirrorType('none');
        void bridge.attachMediaStream(null, 'none');
      };
      await bridge.attachMediaStream(stream, 'camera');
      setCameraFacing(facing);
      setMirrorType('camera');
    } catch (err) {
      setMirrorError(err instanceof Error ? err.message : 'Camera permission denied');
    }
  };

  const flipCamera = async () => {
    const next = cameraFacing === 'environment' ? 'user' : 'environment';
    await startCameraMirror(next);
  };

  const stopMirror = async () => {
    bridge.localStream?.getTracks().forEach((t) => t.stop());
    await bridge.attachMediaStream(null, 'none');
    setMirrorType('none');
    setMirrorRequestNotice(null);
  };

  const unreadAlertsCount =
    bridge.notifications.length + (bridge.activeSharingNotice ? 1 : 0);
  const visibleFiles = bridge.fileTransfers.filter((f) =>
    fileFilter === 'all' ? true : f.direction === fileFilter
  );

  return (
    <div className="min-h-screen bg-[#F4F7F7] dark:bg-[#0B1012] text-slate-900 dark:text-slate-100 flex flex-col pb-20">
      {/* Compact static top bar */}
      <header className="px-4 h-13 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <Smartphone className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
          <span className="font-display font-bold text-sm tracking-tight truncate">
            LocalDesk Phone
          </span>
          <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums truncate">
            {bridge.stage === 'connected'
              ? `· ${bridge.rttMs ?? 12} ms`
              : bridge.stage === 'disconnected'
              ? '· Disconnected'
              : '· Waiting'}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {!pwa.isInstalled && (
            <button
              type="button"
              onClick={() => setInstallModalOpen(true)}
              className="min-h-[36px] px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:border-teal-500 flex items-center gap-1 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
              Install
            </button>
          )}
          {bridge.stage === 'connected' ||
          bridge.stage === 'waiting-peer' ||
          bridge.stage === 'handshaking' ? (
            <button
              type="button"
              onClick={bridge.disconnect}
              className="min-h-[36px] px-3 py-1.5 text-xs font-medium rounded-lg bg-rose-600 hover:bg-rose-500 text-white flex items-center gap-1.5 whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" />
              Disconnect
            </button>
          ) : (
            <button
              type="button"
              onClick={bridge.reconnect}
              className="min-h-[36px] px-3 py-1.5 text-xs font-medium rounded-lg bg-teal-600 hover:bg-teal-500 text-white flex items-center gap-1.5 whitespace-nowrap"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Reconnect
            </button>
          )}
          <button
            type="button"
            onClick={onSwitchToDesktop}
            className="min-h-[36px] px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            Desktop
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-lg w-full mx-auto px-4 pt-4 space-y-4">
        {/* Persistent Active Data Sharing Notice (kept visible whenever sharing anything) */}
        {bridge.activeSharingNotice && (
          <section className="rounded-2xl border border-teal-500/40 bg-teal-500/10 p-3.5 flex items-center justify-between gap-3 text-xs text-teal-900 dark:text-teal-100">
            <div className="flex items-center gap-2.5 min-w-0">
              <ShieldCheck className="w-4 h-4 shrink-0 text-teal-600 dark:text-teal-400" />
              <div className="min-w-0">
                <div className="font-semibold">Sharing Data to {bridge.activeSharingNotice.targetDevice}</div>
                <div className="text-[11px] opacity-85 truncate">
                  {bridge.activeSharingNotice.message}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setActiveTab('alerts')}
              className="text-[11px] font-semibold text-teal-700 dark:text-teal-300 underline shrink-0"
            >
              Details
            </button>
          </section>
        )}

        {/* Incoming Session Approval Prompt */}
        {bridge.pendingAuthRequest && (
          <section className="rounded-2xl border border-teal-500/60 bg-white dark:bg-[#12191C] p-4 space-y-3">
            <div className="text-xs">
              <div className="font-semibold text-slate-900 dark:text-white">
                Incoming Remote Access Request
              </div>
              <div className="text-slate-500 dark:text-slate-400 mt-0.5">
                {bridge.pendingAuthRequest.deviceName} ({bridge.pendingAuthRequest.platform}) wants to connect
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2 text-xs">
              <button
                type="button"
                onClick={() => bridge.approvePendingPeer({ viewOnly: false, allowControl: true })}
                className="min-h-[44px] py-2 px-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white font-medium whitespace-nowrap"
              >
                Full Control
              </button>
              <button
                type="button"
                onClick={() => bridge.approvePendingPeer({ viewOnly: true, allowControl: false })}
                className="min-h-[44px] py-2 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 font-medium whitespace-nowrap"
              >
                View Only
              </button>
              <button
                type="button"
                onClick={() => bridge.rejectPendingPeer()}
                className="min-h-[44px] py-2 px-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-medium whitespace-nowrap"
              >
                Reject
              </button>
            </div>
          </section>
        )}

        {/* TAB 1: CONNECT */}
        {activeTab === 'connect' && (
          <div className="space-y-4">
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] p-4 space-y-3.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-slate-500 dark:text-slate-400">
                  {bridge.stage === 'connected' ? (
                    <span className="text-teal-600 dark:text-teal-400 font-medium tabular-nums">
                      Connected to {bridge.remotePeer?.deviceName ?? 'Laptop'} ·{' '}
                      {bridge.transportMode === 'webrtc-p2p' ? 'Direct P2P' : 'E2EE Relay'}
                      {bridge.rttMs ? ` · ${bridge.rttMs} ms` : ''}
                    </span>
                  ) : bridge.networkProfile === 'offline' ? (
                    <span className="text-amber-600 dark:text-amber-400 font-medium flex items-center gap-1">
                      <WifiOff className="w-3.5 h-3.5" />
                      Offline Queue ({bridge.queuedCount})
                    </span>
                  ) : (
                    <span>Status: {bridge.stage}</span>
                  )}
                </span>
                <span className="font-mono text-slate-500 uppercase">{platform}</span>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const clean = roomInput.trim().toUpperCase();
                  if (!clean) return;
                  if (clean !== roomCode) {
                    setRoomCode(clean);
                  } else if (bridge.stage === 'disconnected') {
                    bridge.reconnect();
                  }
                }}
                className="flex items-center gap-2"
              >
                <input
                  type="text"
                  value={roomInput}
                  onChange={(e) => setRoomInput(e.target.value.toUpperCase())}
                  placeholder="Enter code (e.g. K7M9-P4X2)"
                  className="flex-1 min-h-[44px] px-3 py-2 text-sm font-mono tracking-wider uppercase rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
                />
                {bridge.stage === 'connected' ? (
                  <button
                    type="button"
                    onClick={bridge.disconnect}
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium whitespace-nowrap"
                  >
                    Disconnect
                  </button>
                ) : (
                  <button
                    type="submit"
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-medium whitespace-nowrap"
                  >
                    Connect
                  </button>
                )}
              </form>

              {bridge.roomError && (
                <p className="text-xs text-rose-600 dark:text-rose-400">{bridge.roomError}</p>
              )}

              {bridge.fingerprint && (
                <div className="flex items-center justify-between pt-1 text-xs">
                  <span className="text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                    E2EE Verification Key
                  </span>
                  <span className="font-mono font-medium text-teal-700 dark:text-teal-400 tabular-nums">
                    {bridge.fingerprint}
                  </span>
                </div>
              )}

              {/* Collapsible Device ID & Password */}
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2.5 text-xs">
                <button
                  type="button"
                  onClick={() => setShowConnectAdvanced((v) => !v)}
                  className="w-full flex items-center justify-between text-slate-500 dark:text-slate-400"
                >
                  <span>Device ID &amp; Security Options</span>
                  <ChevronDown
                    className={`w-4 h-4 transition-transform ${showConnectAdvanced ? 'rotate-180' : ''}`}
                  />
                </button>
                {showConnectAdvanced && (
                  <div className="space-y-2.5 pt-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-500 dark:text-slate-400">
                        Device ID:{' '}
                        <span className="font-mono font-semibold text-slate-900 dark:text-white tabular-nums">
                          {permanentId}
                        </span>
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setRoomCode(permanentId);
                            setRoomInput(permanentId);
                          }}
                          className="min-h-[36px] px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 hover:border-teal-500 text-[11px] font-medium whitespace-nowrap"
                        >
                          Host ID
                        </button>
                        <button
                          type="button"
                          onClick={() => setRequireApproval((v) => !v)}
                          className={`min-h-[36px] px-2.5 py-1 rounded-lg border text-[11px] font-medium whitespace-nowrap ${
                            requireApproval
                              ? 'bg-teal-600 text-white border-teal-600'
                              : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                          }`}
                        >
                          {requireApproval ? 'Prompt On' : 'Auto Accept'}
                        </button>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <input
                        type="password"
                        value={unattendedPass}
                        onChange={(e) => setUnattendedPass(e.target.value)}
                        placeholder="Optional unattended password..."
                        className="flex-1 min-h-[40px] px-2.5 py-1.5 text-xs rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 focus:outline-none focus:border-teal-500"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        await bridge.clearAllLocalData();
                        setAdbConnectAddr('');
                      }}
                      className="w-full min-h-[40px] px-3 py-2 rounded-lg border border-rose-500/35 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 text-xs font-medium flex items-center justify-center gap-1.5"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Delete All Saved History &amp; Files
                    </button>
                  </div>
                )}
              </div>
            </section>

            {/* Quick Launch Shortcuts */}
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] p-4 space-y-2.5">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                Quick Actions
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setActiveTab('mirror')}
                  className="min-h-[48px] px-3 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-medium flex items-center justify-center gap-2 whitespace-nowrap"
                >
                  <MonitorSmartphone className="w-4 h-4" />
                  Live Screen Mirror
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('files');
                    fileInputRef.current?.click();
                  }}
                  className="min-h-[48px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium flex items-center justify-center gap-2 whitespace-nowrap"
                >
                  <FileUp className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                  Send Files
                </button>
              </div>
              {!pwa.isInstalled && (
                <button
                  type="button"
                  onClick={() => setInstallModalOpen(true)}
                  className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-teal-500/35 bg-teal-500/10 text-teal-800 dark:text-teal-200 text-xs font-medium flex items-center justify-center gap-2"
                >
                  <Download className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                  Download LocalDesk as App (Own Icon)
                </button>
              )}
            </section>
          </div>
        )}

        {/* TAB 2: MIRROR (Simple 1-Tap Screen Share) */}
        {activeTab === 'mirror' && (
          <div className="space-y-4">
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] p-4 space-y-3.5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold">Share Screen to Laptop</h2>
                {mirrorType !== 'none' && (
                  <span className="text-[11px] font-medium text-teal-600 dark:text-teal-400">
                    Live · {mirrorType === 'screen' ? 'Screen' : cameraFacing === 'user' ? 'Front Cam' : 'Rear Cam'}
                  </span>
                )}
              </div>

              {mirrorRequestNotice && mirrorType === 'none' && (
                <div className="text-xs text-teal-800 dark:text-teal-200 bg-teal-500/10 border border-teal-500/30 rounded-xl px-3 py-2.5">
                  Your laptop requested live screen mirroring. Tap <strong>Share Screen</strong> below.
                </div>
              )}

              {mirrorType === 'none' ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={requestStartScreenShare}
                      className="min-h-[48px] px-3 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap"
                    >
                      <MonitorSmartphone className="w-4 h-4" />
                      Share Screen
                    </button>
                    <button
                      type="button"
                      onClick={() => startCameraMirror(cameraFacing)}
                      className="min-h-[48px] px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium flex items-center justify-center gap-1.5 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                    >
                      <Camera className="w-4 h-4" />
                      Share Camera
                    </button>
                  </div>

                  {/* Clean 1-Input Android Wireless ADB Handoff (shown when Share Screen is tapped on Android) */}
                  {androidMirrorSetupOpen && (
                    <div className="rounded-xl border border-teal-500/35 bg-teal-500/5 p-3.5 space-y-3 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900 dark:text-white">
                          Full Android Screen Mirror
                        </span>
                        <button
                          type="button"
                          onClick={() => setAndroidMirrorSetupOpen(false)}
                          className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                          aria-label="Close Mirror Setup"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={() =>
                          launchDeviceSettingsUri(
                            'intent:#Intent;action=android.settings.APPLICATION_DEVELOPMENT_SETTINGS;end'
                          )
                        }
                        className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-teal-500/40 bg-white dark:bg-slate-900 text-teal-700 dark:text-teal-300 font-medium text-xs"
                      >
                        1. Open Wireless Debugging Settings
                      </button>

                      <form onSubmit={sendWirelessAdbToDesktop} className="space-y-2">
                        <input
                          type="text"
                          value={adbConnectAddr}
                          onChange={(e) => setAdbConnectAddr(e.target.value)}
                          placeholder="2. Enter IP:Port shown (e.g. 192.168.1.42:37845)"
                          className="w-full min-h-[44px] px-3 py-2 text-xs font-mono rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
                        />

                        <button
                          type="button"
                          onClick={() => setShowAdbFirstPair((v) => !v)}
                          className="text-[11px] text-teal-700 dark:text-teal-300 underline"
                        >
                          {showAdbFirstPair
                            ? 'Hide 6-digit pairing code'
                            : 'First time? Enter 6-digit pairing code'}
                        </button>

                        {showAdbFirstPair && (
                          <div className="grid grid-cols-2 gap-2">
                            <input
                              type="text"
                              value={adbPairAddr}
                              onChange={(e) => setAdbPairAddr(e.target.value)}
                              placeholder="Pair IP:Port"
                              className="min-h-[40px] px-2.5 py-1.5 text-xs font-mono rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
                            />
                            <input
                              type="text"
                              value={adbPairCode}
                              onChange={(e) => setAdbPairCode(e.target.value)}
                              placeholder="6-digit code"
                              className="min-h-[40px] px-2.5 py-1.5 text-xs font-mono rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
                            />
                          </div>
                        )}

                        <button
                          type="submit"
                          disabled={adbSending || !adbConnectAddr.trim()}
                          className="w-full min-h-[46px] px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white text-xs font-semibold"
                        >
                          {adbSending ? 'Connecting to Laptop...' : '3. Start Mirror on Laptop'}
                        </button>
                      </form>

                      {adbRemoteStatus && (
                        <p
                          className={`text-[11px] font-medium ${
                            adbRemoteStatus.ok
                              ? 'text-teal-700 dark:text-teal-300'
                              : 'text-amber-700 dark:text-amber-300'
                          }`}
                        >
                          {adbRemoteStatus.message}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-2.5">
                  <video
                    ref={localPreviewRef}
                    autoPlay
                    muted
                    playsInline
                    className="w-full max-h-48 rounded-xl bg-black object-contain"
                  />
                  <div className="flex items-center gap-2">
                    {mirrorType === 'camera' && (
                      <button
                        type="button"
                        onClick={flipCamera}
                        className="min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium flex items-center justify-center gap-1.5 whitespace-nowrap"
                      >
                        <SwitchCamera className="w-4 h-4" />
                        Flip Cam
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={stopMirror}
                      className="flex-1 min-h-[44px] px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium flex items-center justify-center gap-2 whitespace-nowrap"
                    >
                      <StopCircle className="w-4 h-4" />
                      Stop Sharing
                    </button>
                  </div>
                </div>
              )}

              {mirrorError && (
                <p className="text-xs text-amber-600 dark:text-amber-400 leading-relaxed">
                  {mirrorError}
                </p>
              )}

              {/* Collapsible Device Settings Toggle (keeps Mirror view uncluttered) */}
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowDeviceSettings((v) => !v)}
                  className="w-full flex items-center justify-between text-xs text-slate-500 dark:text-slate-400"
                >
                  <span>Device Screen-Share Settings</span>
                  <ChevronDown
                    className={`w-4 h-4 transition-transform ${showDeviceSettings ? 'rotate-180' : ''}`}
                  />
                </button>
                {showDeviceSettings && (
                  <div className="pt-3">
                    <ShareScreenSetting
                      os={platform}
                      isSharingActive={mirrorType === 'screen'}
                      onToggleShare={async (nextEnabled) => {
                        if (nextEnabled) {
                          requestStartScreenShare();
                        } else {
                          await stopMirror();
                        }
                      }}
                      compact
                    />
                  </div>
                )}
              </div>
            </section>

            {/* Incoming Reverse Laptop Screen Cast */}
            {bridge.remoteStream && (
              <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-black overflow-hidden">
                <div className="px-4 py-2.5 border-b border-white/10 text-xs text-teal-400 flex items-center justify-between">
                  <span>Live Laptop Screen Cast</span>
                  <span className="text-[11px] text-slate-400">E2EE WebRTC</span>
                </div>
                <video
                  ref={reverseVideoRef}
                  autoPlay
                  playsInline
                  className="w-full max-h-64 object-contain bg-black"
                />
              </section>
            )}

            {/* Collapsible Companion Touchpad & Notes */}
            {!(showCompanionSurface || bridge.privacyCurtain || activeApp !== 'home') ? (
              <button
                type="button"
                onClick={() => setShowCompanionSurface(true)}
                className="w-full min-h-[44px] px-4 py-2.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] text-xs font-medium text-slate-700 dark:text-slate-300 flex items-center justify-between"
              >
                <span>Open Shared Notes &amp; Touchpad</span>
                <ChevronDown className="w-4 h-4 text-slate-400" />
              </button>
            ) : (
              <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-950 text-white overflow-hidden relative">
                <div className="px-4 py-2.5 border-b border-white/10 flex items-center justify-between text-xs">
                  <span className="font-medium text-teal-400">Shared Notes &amp; Touchpad</span>
                  <div className="flex items-center gap-3">
                    {activeApp !== 'home' && (
                      <button
                        type="button"
                        onClick={() => navigateApp('home')}
                        className="min-h-[32px] text-slate-300 hover:text-white flex items-center gap-1"
                      >
                        <ArrowLeft className="w-3.5 h-3.5" />
                        Menu
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setShowCompanionSurface(false)}
                      className="text-slate-400 hover:text-white"
                      aria-label="Hide Touchpad"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div ref={screenBoxRef} className="relative h-64 overflow-y-auto p-4">
                {activeApp === 'home' && (
                  <div className="grid grid-cols-2 gap-3 pt-1">
                    {[
                      { id: 'notes' as const, label: 'Shared Notes', icon: StickyNote, cls: 'bg-teal-500/20 text-teal-300' },
                      { id: 'files' as const, label: 'Local Drop', icon: FolderOpen, cls: 'bg-sky-500/20 text-sky-300' },
                      { id: 'messages' as const, label: 'Alerts', icon: MessageSquare, cls: 'bg-emerald-500/20 text-emerald-300' },
                      { id: 'dialer' as const, label: 'Call Link', icon: Phone, cls: 'bg-slate-500/20 text-slate-200' },
                    ].map((app) => {
                      const Icon = app.icon;
                      return (
                        <button
                          key={app.id}
                          type="button"
                          onClick={() => navigateApp(app.id)}
                          className="min-h-[84px] flex flex-col items-center justify-center gap-2 p-3 rounded-2xl bg-white/[0.04] hover:bg-white/[0.1] border border-white/10"
                        >
                          <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${app.cls}`}>
                            <Icon className="w-5 h-5" />
                          </div>
                          <span className="text-xs">{app.label}</span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {activeApp === 'notes' && (
                  <textarea
                    value={noteDraft}
                    onChange={(e) => {
                      const val = e.target.value;
                      setNoteDraft(val);
                      bridge.sendEvent({
                        kind: 'screen:sync',
                        activeApp: 'notes',
                        noteDraft: val,
                        locked: false,
                        controlCenterOpen: false,
                      });
                    }}
                    className="w-full h-full bg-transparent text-xs text-slate-100 leading-relaxed resize-none focus:outline-none"
                    placeholder="Type here or directly from your laptop..."
                  />
                )}

                {activeApp === 'files' && (
                  <div className="space-y-2">
                    {bridge.fileTransfers.length === 0 ? (
                      <p className="text-xs text-slate-400 text-center py-10">
                        Files dropped on your laptop appear here.
                      </p>
                    ) : (
                      bridge.fileTransfers.slice(0, 6).map((f) => (
                        <div key={f.transferId} className="p-2.5 rounded-xl bg-white/5 flex items-center justify-between gap-2">
                          <span className="text-xs truncate">{f.name}</span>
                          {f.blobUrl && (
                            <a href={f.blobUrl} download={f.name} className="text-xs text-teal-400 shrink-0">
                              Save
                            </a>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                )}

                {activeApp === 'messages' && (
                  <div className="space-y-2">
                    {bridge.notifications.length === 0 ? (
                      <p className="text-xs text-slate-400 text-center py-10">No alerts yet</p>
                    ) : (
                      bridge.notifications.slice(0, 5).map((n) => (
                        <div key={n.id} className="p-2.5 rounded-xl bg-white/5 text-xs">
                          <div className="text-slate-400 text-[10px]">
                            {n.app} · {n.sender}
                          </div>
                          <div className="mt-0.5">{n.message}</div>
                        </div>
                      ))
                    )}
                  </div>
                )}

                {activeApp === 'dialer' && (
                  <div className="text-center py-10">
                    <Phone className="w-8 h-8 mx-auto text-teal-400 mb-2" />
                    <p className="text-xs text-slate-300">
                      {bridge.activeCall
                        ? `${bridge.activeCall.callerName} (${bridge.activeCall.status})`
                        : 'No active call'}
                    </p>
                  </div>
                )}

                {cursor.visible && (
                  <div
                    style={{ left: `${cursor.x * 100}%`, top: `${cursor.y * 100}%` }}
                    className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 w-4 h-4 rounded-full bg-teal-400/80 ring-4 ring-teal-400/25 z-30 transition-transform duration-75"
                  />
                )}

                {tapRipple && (
                  <div
                    style={{ left: `${tapRipple.x * 100}%`, top: `${tapRipple.y * 100}%` }}
                    className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 w-9 h-9 rounded-full border-2 border-teal-400 animate-ping z-30"
                  />
                )}

                {bridge.laserPoints.length > 0 && (
                  <svg
                    viewBox="0 0 100 100"
                    preserveAspectRatio="none"
                    className="absolute inset-0 w-full h-full pointer-events-none z-30"
                  >
                    {Array.from(
                      bridge.laserPoints
                        .reduce((map, pt) => {
                          const arr = map.get(pt.strokeId) || [];
                          arr.push(pt);
                          map.set(pt.strokeId, arr);
                          return map;
                        }, new Map<string, LaserPoint[]>())
                        .entries()
                    ).map(([strokeId, pts]) => {
                      const last = pts[pts.length - 1];
                      return (
                        <g key={strokeId}>
                          {pts.length > 1 && (
                            <polyline
                              fill="none"
                              stroke="#F59E0B"
                              strokeWidth="1.4"
                              strokeLinecap="round"
                              points={pts.map((p) => `${p.x * 100},${p.y * 100}`).join(' ')}
                            />
                          )}
                          {last && <circle cx={last.x * 100} cy={last.y * 100} r="2" fill="#FBBF24" />}
                        </g>
                      );
                    })}
                  </svg>
                )}
              </div>

              {bridge.privacyCurtain && (
                <div className="absolute inset-0 bg-black flex flex-col items-center justify-center p-6 text-center z-40 space-y-3">
                  <EyeOff className="w-7 h-7 text-teal-400" />
                  <div className="text-xs font-medium text-white">Privacy Curtain Active</div>
                  <p className="text-[11px] text-slate-400 max-w-xs">
                    Screen is dimmed on this device while controlled from your laptop.
                  </p>
                  <button
                    type="button"
                    onClick={() => bridge.togglePrivacyCurtain(false)}
                    className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-700 text-xs text-slate-200 hover:border-teal-500"
                  >
                    Show Screen
                  </button>
                </div>
              )}
              </section>
            )}
          </div>
        )}

        {/* TAB 3: FILES & CLIP */}
        {activeTab === 'files' && (
          <div className="space-y-4">
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold">Direct Xender / Local Drop</h2>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap"
                >
                  <FileUp className="w-4 h-4" />
                  Send Files
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.length) {
                      bridge.sendFiles(e.target.files);
                      e.target.value = '';
                    }
                  }}
                />
              </div>

              <div className="flex items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-1.5">
                  {(['all', 'inbound', 'outbound'] as const).map((tab) => (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setFileFilter(tab)}
                      className={`min-h-[36px] px-3 py-1 rounded-lg border capitalize font-medium whitespace-nowrap ${
                        fileFilter === tab
                          ? 'border-teal-600 bg-teal-600 text-white'
                          : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {tab === 'all' ? 'All' : tab === 'inbound' ? 'Received' : 'Sent'}
                    </button>
                  ))}
                </div>
                {bridge.fileTransfers.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void bridge.clearAllFiles()}
                    className="min-h-[36px] px-2.5 py-1 text-xs text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 whitespace-nowrap"
                  >
                    Clear All
                  </button>
                )}
              </div>

              {visibleFiles.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400 py-6 text-center">
                  No transfers yet. Tap Send Files above or drop files on your desktop.
                </p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {visibleFiles.slice(0, 10).map((f) => {
                    const spd = formatSpeed(f.speedBytesPerSec);
                    return (
                      <div key={f.transferId} className="py-2.5 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-xs font-medium truncate">{f.name}</div>
                            <div className="text-[11px] text-slate-500 tabular-nums">
                              {formatBytes(f.size)} · {f.status} · {f.progress}%
                              {spd ? ` · ${spd}` : ''}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {f.blobUrl && (
                              <a
                                href={f.blobUrl}
                                download={f.name}
                                className="min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium flex items-center gap-1"
                              >
                                <Download className="w-3.5 h-3.5" />
                                Save
                              </a>
                            )}
                            <button
                              type="button"
                              onClick={() => void bridge.removeFileFromVault(f.transferId)}
                              className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-500"
                              aria-label="Delete File"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                        {f.status === 'transferring' && (
                          <div className="w-full h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                            <div
                              className="h-full bg-teal-500 transition-all"
                              style={{ width: `${f.progress}%` }}
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Clipboard Sync */}
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold">Remote Clipboard</h2>
                {bridge.clipboardHistory.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void bridge.clearClipboardHistory()}
                    className="text-xs text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 whitespace-nowrap"
                  >
                    Clear All
                  </button>
                )}
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!clipInput.trim()) return;
                  bridge.sendClipboard(clipInput.trim());
                  setClipInput('');
                }}
                className="flex items-center gap-2"
              >
                <input
                  type="text"
                  value={clipInput}
                  onChange={(e) => setClipInput(e.target.value)}
                  placeholder="Send text to laptop clipboard..."
                  className="flex-1 min-h-[44px] px-3 py-2 text-xs rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
                />
                <button
                  type="submit"
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Send className="w-3.5 h-3.5" />
                  Send
                </button>
              </form>

              {bridge.clipboardHistory.slice(0, 5).map((item) => (
                <div
                  key={item.id}
                  className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2"
                >
                  <span className="text-xs font-mono truncate flex-1">{item.text}</span>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={async () => {
                        await navigator.clipboard.writeText(item.text).catch(() => {});
                        setCopiedClipId(item.id);
                        setTimeout(() => setCopiedClipId(null), 1500);
                      }}
                      className="min-w-[36px] min-h-[36px] flex items-center justify-center text-teal-600 dark:text-teal-400"
                      aria-label="Copy Clipboard Item"
                    >
                      {copiedClipId === item.id ? (
                        <Check className="w-4 h-4" />
                      ) : (
                        <Copy className="w-4 h-4" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => void bridge.deleteClipboardItem(item.id)}
                      className="min-w-[36px] min-h-[36px] flex items-center justify-center text-slate-400 hover:text-rose-500"
                      aria-label="Delete Clipboard Item"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </section>
          </div>
        )}

        {/* TAB 4: ALERTS, CALLS & CHAT */}
        {activeTab === 'alerts' && (
          <div className="space-y-4">
            {/* Notifications Section (shows live sharing status & OS notification toggle) */}
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2 text-xs font-semibold">
                <span className="flex items-center gap-1.5">
                  <Bell className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                  Notifications
                </span>
                <div className="flex items-center gap-2">
                  {bridge.notificationPermission === 'default' && (
                    <button
                      type="button"
                      onClick={() => void bridge.requestDeviceNotifications()}
                      className="text-[11px] font-medium text-teal-600 dark:text-teal-400 underline"
                    >
                      Enable Device Alerts
                    </button>
                  )}
                  {bridge.notifications.length > 0 && (
                    <button
                      type="button"
                      onClick={() => void bridge.clearAllNotifications()}
                      className="text-[11px] font-normal text-slate-500 hover:text-rose-500"
                    >
                      Clear All
                    </button>
                  )}
                  <span className="text-[11px] font-normal text-slate-500 tabular-nums">
                    {unreadAlertsCount}
                  </span>
                </div>
              </div>

              {bridge.activeSharingNotice && (
                <div className="p-3 rounded-xl border border-teal-500/40 bg-teal-500/10 text-xs text-teal-900 dark:text-teal-100 space-y-0.5">
                  <div className="font-semibold flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400 shrink-0" />
                    Live Data Sharing Active
                  </div>
                  <div className="text-[11px] opacity-90">{bridge.activeSharingNotice.message}</div>
                </div>
              )}

              {bridge.notifications.length === 0 && !bridge.activeSharingNotice ? (
                <p className="text-xs text-slate-500 dark:text-slate-400 py-4 text-center">
                  Important device notifications and active sharing notices appear here and in your phone notification tray.
                </p>
              ) : bridge.notifications.length > 0 ? (
                <div className="space-y-2 max-h-56 overflow-y-auto">
                  {bridge.notifications.slice(0, 12).map((n) => (
                      <div
                        key={n.id}
                        className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 flex items-start justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="text-[10px] text-slate-500">
                            {n.app} · {n.sender}
                          </div>
                          <div className="text-slate-900 dark:text-slate-100 mt-0.5">{n.message}</div>
                        </div>
                        <button
                          type="button"
                          onClick={() => bridge.dismissNotification(n.id)}
                          className="min-w-[32px] min-h-[32px] flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 shrink-0"
                          aria-label="Delete Notification"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                </div>
              ) : null}
            </section>

            {/* Call Link & Test Triggers */}
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] p-4 space-y-3">
              {bridge.activeCall ? (
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-semibold">{bridge.activeCall.callerName}</div>
                    <div className="text-[11px] text-slate-500">
                      {bridge.activeCall.status} · {bridge.activeCall.callerNumber}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => bridge.sendCallAction('hangup')}
                    className="min-h-[44px] px-3.5 py-2 rounded-xl bg-rose-600 text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <PhoneOff className="w-3.5 h-3.5" />
                    End Call
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() =>
                      bridge.pushNotification({
                        app: 'Messages',
                        sender: 'Alex Chen',
                        message: 'Ready when you are for the sync!',
                        canReply: true,
                      })
                    }
                    className="min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                  >
                    Test Alert
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      bridge.triggerCallState({
                        callId: crypto.randomUUID(),
                        status: 'ringing',
                        callerName: 'Maya Patel',
                        callerNumber: '+1 (415) 555-0194',
                        direction: 'incoming',
                        muted: false,
                        speakerOn: true,
                        audioRoutedToLaptop: true,
                      })
                    }
                    className="min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium flex items-center justify-center gap-1.5 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                  >
                    <PhoneIncoming className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                    Ring Laptop
                  </button>
                </div>
              )}
            </section>

            {/* Direct Encrypted Chat */}
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] p-4 space-y-2.5">
              <div className="flex items-center justify-between text-xs font-semibold">
                <span>Direct Encrypted Chat</span>
                <div className="flex items-center gap-2">
                  {bridge.chatMessages.length > 0 && (
                    <button
                      type="button"
                      onClick={bridge.clearChatMessages}
                      className="text-[11px] font-normal text-slate-500 hover:text-rose-500"
                    >
                      Clear
                    </button>
                  )}
                  <span className="text-[11px] font-normal text-slate-500 tabular-nums">
                    {bridge.chatMessages.length}
                  </span>
                </div>
              </div>
              {bridge.chatMessages.length > 0 && (
                <div className="max-h-40 overflow-y-auto space-y-1.5 text-xs">
                  {bridge.chatMessages.slice(-10).map((m) => (
                    <div
                      key={m.id}
                      className={`p-2 rounded-lg ${
                        m.senderRole === 'mobile'
                          ? 'bg-teal-600/10 text-teal-900 dark:text-teal-200 ml-6'
                          : 'bg-slate-100 dark:bg-slate-900 mr-6'
                      }`}
                    >
                      <div className="text-[10px] text-slate-500">{m.senderName}</div>
                      <div>{m.text}</div>
                    </div>
                  ))}
                </div>
              )}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!chatInput.trim()) return;
                  bridge.sendChatMessage(chatInput);
                  setChatInput('');
                }}
                className="flex items-center gap-2"
              >
                <input
                  type="text"
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  placeholder="Message laptop directly..."
                  className="flex-1 min-h-[44px] px-3 py-2 text-xs rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
                />
                <button
                  type="submit"
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-medium whitespace-nowrap"
                >
                  Send
                </button>
              </form>
            </section>
          </div>
        )}
      </main>

      {/* Bottom 4-Tab Thumb Navigation (56px height, <15% viewport cap) */}
      <nav
        aria-label="Mobile Companion Navigation"
        className="fixed bottom-0 inset-x-0 z-40 h-14 bg-white dark:bg-[#12191C] border-t border-slate-200 dark:border-slate-800 grid grid-cols-4"
      >
        {(
          [
            { id: 'connect', label: 'Connect', icon: Smartphone },
            { id: 'mirror', label: 'Mirror', icon: MonitorSmartphone },
            { id: 'files', label: 'Files', icon: FolderOpen },
            { id: 'alerts', label: 'Alerts', icon: Bell, badge: unreadAlertsCount },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium whitespace-nowrap relative ${
                active
                  ? 'text-teal-600 dark:text-teal-400'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <div className="relative">
                <Icon className="w-4 h-4" />
                {'badge' in tab && tab.badge > 0 && (
                  <span className="absolute -top-1.5 -right-2.5 text-[9px] font-bold tabular-nums text-teal-600 dark:text-teal-400">
                    {tab.badge}
                  </span>
                )}
              </div>
              <span>{tab.label}</span>
            </button>
          );
        })}
      </nav>
      <InstallAppModal
        open={installModalOpen}
        onClose={() => setInstallModalOpen(false)}
        downloadUrl={
          downloadAppUrl ||
          (typeof window !== 'undefined' ? `${window.location.origin}/?install=1` : '/?install=1')
        }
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
          void startConfirmedScreenShare();
        }}
      />
    </div>
  );
};
