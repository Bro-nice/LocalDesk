import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  Bluetooth,
  Camera,
  Cast,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Eraser,
  ExternalLink,
  EyeOff,
  FileUp,
  Flashlight,
  FolderOpen,
  Gamepad2,
  Image as ImageIcon,
  Lock,
  LogOut,
  MonitorSmartphone,
  MousePointer,
  PenTool,
  PhoneIncoming,
  PhoneOff,
  Play,
  QrCode,
  RefreshCw,
  Send,
  ShieldCheck,
  SkipBack,
  SkipForward,
  Smartphone,
  StopCircle,
  SwitchCamera,
  Trash2,
  Volume1,
  Volume2,
  VolumeX,
  WifiOff,
  X,
} from 'lucide-react';
import { sha256Hex } from '../lib/crypto';
import { launchAndroidSmartView, launchDeviceSettingsUri } from '../lib/deviceSettings';
import { showDeviceNotification } from '../lib/deviceNotifications';
import { useBluetoothBridge } from '../lib/useBluetoothBridge';
import { useBridgeClient } from '../lib/useBridgeClient';
import { usePWAInstall } from '../lib/usePWAInstall';
import { BridgeEvent } from '../types/bridge';
import { InstallAppModal } from './InstallAppModal';
import { MobileGamepad } from './MobileGamepad';
import { QrScannerModal } from './QrScannerModal';
import { ScamWarningModal } from './ScamWarningModal';
import { ShareScreenSetting } from './ShareScreenSetting';

interface MobileCompanionProps {
  initialRoomCode: string;
  initialSessionToken?: string;
  downloadAppUrl?: string;
  initialOpenInstall?: boolean;
  initialAutoShare?: boolean;
  onSwitchToDesktop: () => void;
}

function detectMobilePlatform(): 'android' | 'ios' {
  if (typeof navigator === 'undefined') return 'android';
  return /iphone|ipad|ipod/i.test(navigator.userAgent) ? 'ios' : 'android';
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

type CompanionTab = 'connect' | 'mirror' | 'games' | 'files' | 'alerts';

export const MobileCompanion: React.FC<MobileCompanionProps> = ({
  initialRoomCode,
  initialSessionToken = '',
  downloadAppUrl,
  initialOpenInstall = false,
  initialAutoShare = false,
  onSwitchToDesktop,
}) => {
  const permanentId = useMemo(() => getOrCreatePermanentId(), []);
  const pwa = usePWAInstall();
  const [installModalOpen, setInstallModalOpen] = useState(initialOpenInstall);
  const [activeTab, setActiveTab] = useState<CompanionTab>(initialAutoShare ? 'mirror' : 'connect');
  const [roomCode, setRoomCode] = useState(initialRoomCode);
  const [roomInput, setRoomInput] = useState(initialRoomCode);
  const [sessionToken, setSessionToken] = useState(initialSessionToken);
  const [passkeyInput, setPasskeyInput] = useState(initialSessionToken);
  const [requireApproval, setRequireApproval] = useState(false);
  const [unattendedPass, setUnattendedPass] = useState('');
  const [unattendedHash, setUnattendedHash] = useState<string | undefined>(undefined);
  const [chatInput, setChatInput] = useState('');
  const [clipInput, setClipInput] = useState('');
  const [copiedClipId, setCopiedClipId] = useState<string | null>(null);
  const [mirrorError, setMirrorError] = useState<string | null>(null);
  const [mirrorType, setMirrorType] = useState<'none' | 'screen' | 'camera'>('none');
  const [cameraFacing, setCameraFacing] = useState<'environment' | 'user'>('environment');
  const [mirrorRequestNotice, setMirrorRequestNotice] = useState<'screen' | 'camera' | null>(
    initialAutoShare ? 'screen' : null
  );
  const [fileFilter, setFileFilter] = useState<'all' | 'inbound' | 'outbound'>('all');
  const [scamWarningOpen, setScamWarningOpen] = useState(false);
  const [qrScannerOpen, setQrScannerOpen] = useState(false);
  const [androidMirrorSetupOpen, setAndroidMirrorSetupOpen] = useState(false);
  const [showConnectAdvanced, setShowConnectAdvanced] = useState(false);
  const [showAdbFirstPair, setShowAdbFirstPair] = useState(false);
  const [showManualAdbEntry, setShowManualAdbEntry] = useState(false);
  const [showDeviceSettings, setShowDeviceSettings] = useState(false);
  const [pcControlActive, setPcControlActive] = useState(true);
  const [reverseDrawMode, setReverseDrawMode] = useState(false);
  const [activeReverseStroke, setActiveReverseStroke] = useState<{
    id: string;
    color: string;
    points: Array<{ x: number; y: number }>;
  } | null>(null);
  const [pcTypeDraft, setPcTypeDraft] = useState('');
  const [urlDraft, setUrlDraft] = useState('');
  const [torchOn, setTorchOn] = useState(false);
  const [smartViewMessage, setSmartViewMessage] = useState<string | null>(null);
  const [adbConnectAddr, setAdbConnectAddr] = useState(() => {
    if (typeof localStorage === 'undefined') return '';
    const v =
      localStorage.getItem('localdesk_last_adb_ip') ||
      localStorage.getItem('airdesk_last_adb_ip') ||
      '';
    if (v) {
      localStorage.setItem('localdesk_last_adb_ip', v);
      localStorage.removeItem('airdesk_last_adb_ip');
    }
    return v;
  });
  const [adbPairAddr, setAdbPairAddr] = useState('');
  const [adbPairCode, setAdbPairCode] = useState('');
  const [adbRemoteStatus, setAdbRemoteStatus] = useState<{ ok: boolean; message: string } | null>(null);
  const [adbSending, setAdbSending] = useState(false);

  const pendingAutoShareRef = useRef<boolean>(initialAutoShare);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const clipImgInputRef = useRef<HTMLInputElement | null>(null);
  const reverseVideoRef = useRef<HTMLVideoElement | null>(null);
  const localPreviewRef = useRef<HTMLVideoElement | null>(null);
  const trackpadLastRef = useRef<{ x: number; y: number; moved: boolean; ts: number } | null>(null);
  const platform = useMemo(() => detectMobilePlatform(), []);
  const deviceName = platform === 'ios' ? 'iPhone' : 'Android Phone';
  const bt = useBluetoothBridge('server', { autoPoll: false });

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
      case 'screen:request_mirror':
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
    sessionToken,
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

  const stopMirror = async () => {
    bridge.localStream?.getTracks().forEach((t) => t.stop());
    await bridge.attachMediaStream(null, 'none');
    setMirrorType('none');
    setTorchOn(false);
    setMirrorRequestNotice(null);
  };

  useEffect(() => {
    if (bridge.stage === 'connected' && pendingAutoShareRef.current && mirrorType === 'none') {
      pendingAutoShareRef.current = false;
      setActiveTab('mirror');
      setMirrorRequestNotice('screen');
      setScamWarningOpen(true);
    }
  }, [bridge.stage, mirrorType]);

  const handleDisconnect = () => {
    void stopMirror();
    bt.disconnectBluetooth();
    bridge.disconnect();
    setAndroidMirrorSetupOpen(false);
    setActiveTab('connect');
    setQrScannerOpen(true);
  };

  const triggerBluetoothMirror = async () => {
    const btPromise =
      bt.webBtSupported && !bt.connectedDevice ? bt.pairWebBluetooth() : Promise.resolve(null);
    setAdbSending(true);
    setAdbRemoteStatus(null);
    const gattRes = await btPromise;
    await bridge.sendEvent(
      {
        kind: 'bluetooth:mirror_request',
        deviceName: gattRes?.device?.name || bt.connectedDevice?.name || deviceName,
      },
      { queueIfOffline: false }
    );
    window.setTimeout(() => setAdbSending(false), 5000);
  };

  const triggerSmartViewConnect = async () => {
    if (platform === 'android') {
      launchAndroidSmartView();
      setSmartViewMessage(
        'Opening Smart View / Cast panel. Select your laptop wireless display to mirror natively.'
      );
    } else {
      setSmartViewMessage('Open Control Center → Screen Mirroring and select your laptop receiver.');
    }
    await bridge.sendEvent(
      { kind: 'smartview:connect_request', deviceName },
      { queueIfOffline: false }
    );
  };

  const toggleTorch = async () => {
    const track = bridge.localStream?.getVideoTracks()[0];
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as unknown as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      setMirrorError('Camera flash / torch control unsupported on this browser.');
    }
  };

  const startConfirmedScreenShare = async () => {
    setMirrorError(null);
    setMirrorRequestNotice(null);
    await bridge.requestDeviceNotifications();
    void showDeviceNotification('Screen Share Security Reminder', {
      body: 'Never share your screen, banking apps, or OTP codes with strangers or unsolicited callers.',
      tag: 'localdesk-scam-warning',
    });

    try {
      if (!navigator.mediaDevices?.getDisplayMedia) {
        setAndroidMirrorSetupOpen(true);
        void bridge.sendEvent({ kind: 'bluetooth:mirror_request', deviceName }, { queueIfOffline: false });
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
        void bridge.sendEvent({ kind: 'bluetooth:mirror_request', deviceName }, { queueIfOffline: false });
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
      localStorage.setItem('localdesk_last_adb_ip', conn);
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

        <div className="flex items-center shrink-0">
          {bridge.stage === 'connected' ||
          bridge.stage === 'waiting-peer' ||
          bridge.stage === 'handshaking' ? (
            <button
              type="button"
              onClick={handleDisconnect}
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
        </div>
      </header>

      <main className="flex-1 max-w-lg w-full mx-auto px-4 pt-4 space-y-4">
        {/* Find / Locate Ring Alert */}
        {bridge.ringingAlert && (
          <section className="rounded-2xl border border-amber-500/60 bg-amber-500/15 p-3.5 flex items-center justify-between gap-3 text-xs text-amber-950 dark:text-amber-100">
            <div className="flex items-center gap-2.5 min-w-0">
              <Volume2 className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <div className="min-w-0">
                <div className="font-semibold">Locate Alert from {bridge.ringingAlert.fromDevice}</div>
                <div className="text-[11px] opacity-85">Your laptop is ringing this device.</div>
              </div>
            </div>
            <button
              type="button"
              onClick={bridge.dismissRingAlert}
              className="px-3 py-1.5 rounded-xl bg-amber-600 text-white text-xs font-semibold shrink-0"
            >
              Stop Ring
            </button>
          </section>
        )}

        {/* Remote URL Handoff Banner */}
        {bridge.pendingOpenUrl && (
          <section className="rounded-2xl border border-teal-500/50 bg-white dark:bg-[#12191C] p-3.5 flex items-center justify-between gap-3 text-xs">
            <div className="min-w-0">
              <div className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                <ExternalLink className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400 shrink-0" />
                Link from {bridge.pendingOpenUrl.fromDevice}
              </div>
              <div className="text-[11px] font-mono text-slate-500 truncate mt-0.5">
                {bridge.pendingOpenUrl.url}
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <a
                href={bridge.pendingOpenUrl.url}
                target="_blank"
                rel="noreferrer"
                onClick={bridge.dismissPendingOpenUrl}
                className="px-3 py-1.5 rounded-xl bg-teal-600 text-white text-xs font-semibold"
              >
                Open
              </a>
              <button
                type="button"
                onClick={bridge.dismissPendingOpenUrl}
                className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                aria-label="Dismiss Link"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </section>
        )}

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

              <div className="grid grid-cols-1 gap-2">
                <button
                  type="button"
                  onClick={() => setQrScannerOpen(true)}
                  className="w-full min-h-[48px] px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold flex items-center justify-center gap-2 whitespace-nowrap"
                >
                  <QrCode className="w-4 h-4" />
                  Scan Laptop QR to Connect &amp; Share
                </button>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => void triggerSmartViewConnect()}
                    className="min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-teal-500 text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <Cast className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                    Smart View
                  </button>
                  <button
                    type="button"
                    onClick={() => void triggerBluetoothMirror()}
                    className="min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-teal-500 text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <Bluetooth className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                    {bt.connectedDevice ? bt.connectedDevice.name : 'Bluetooth'}
                  </button>
                </div>
              </div>
              {smartViewMessage && (
                <p className="text-[11px] text-teal-700 dark:text-teal-300 leading-snug">
                  {smartViewMessage}
                </p>
              )}
              {bt.btMessage && (
                <p className="text-[11px] text-teal-700 dark:text-teal-300 leading-snug">
                  {bt.btMessage}
                </p>
              )}

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const clean = roomInput.trim().toUpperCase();
                  if (!clean) return;
                  const cleanKey = passkeyInput.trim();
                  if (cleanKey !== sessionToken) {
                    setSessionToken(cleanKey);
                  }
                  if (clean !== roomCode) {
                    setRoomCode(clean);
                  } else if (bridge.stage === 'disconnected') {
                    bridge.reconnect();
                  }
                }}
                className="space-y-2"
              >
                <div className="flex items-center gap-2">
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
                      onClick={handleDisconnect}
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
                </div>
                <input
                  type="text"
                  value={passkeyInput}
                  onChange={(e) => setPasskeyInput(e.target.value.trim())}
                  placeholder="Pairing passkey (auto-filled when scanning QR)"
                  className="w-full min-h-[38px] px-3 py-1.5 text-xs font-mono rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
                />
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
                      onClick={onSwitchToDesktop}
                      className="w-full min-h-[40px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:border-teal-500 text-slate-700 dark:text-slate-200 text-xs font-medium flex items-center justify-center gap-1.5"
                    >
                      <MonitorSmartphone className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                      Switch to Desktop Host View
                    </button>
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

            {/* Always-Visible Live Laptop Touchpad */}
            <section className="rounded-2xl border border-teal-500/35 bg-white dark:bg-[#12191C] p-4 space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <MousePointer className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                  Live Laptop Touchpad
                </span>
                <span className={`text-[11px] font-medium ${bridge.stage === 'connected' ? 'text-teal-600 dark:text-teal-400' : 'text-amber-500'}`}>
                  {bridge.stage === 'connected' ? 'Live · Drag & Tap' : 'Connect to steer'}
                </span>
              </div>
              <div
                role="application"
                aria-label="Quick Laptop Cursor Touchpad"
                className="relative h-44 w-full rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 overflow-hidden select-none touch-none"
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  trackpadLastRef.current = {
                    x: e.clientX,
                    y: e.clientY,
                    moved: false,
                    ts: performance.now(),
                  };
                }}
                onPointerMove={(e) => {
                  const last = trackpadLastRef.current;
                  if (!last) return;
                  const dx = Math.round((e.clientX - last.x) * 2.1);
                  const dy = Math.round((e.clientY - last.y) * 2.1);
                  if (Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
                  last.moved = true;
                  const now = performance.now();
                  if (now - last.ts < 22) return;
                  last.x = e.clientX;
                  last.y = e.clientY;
                  last.ts = now;
                  void bridge.sendEvent(
                    { kind: 'desktop:input', action: 'delta_move', dx, dy },
                    { queueIfOffline: false }
                  );
                }}
                onPointerUp={() => {
                  const last = trackpadLastRef.current;
                  trackpadLastRef.current = null;
                  if (last && !last.moved) {
                    void bridge.sendEvent(
                      { kind: 'desktop:input', action: 'click', button: 'left' },
                      { queueIfOffline: false }
                    );
                  }
                }}
              >
                <div className="pointer-events-none absolute inset-0 grid grid-cols-4 grid-rows-3 opacity-30">
                  <div className="border-r border-b border-slate-300 dark:border-slate-700" />
                  <div className="border-r border-b border-slate-300 dark:border-slate-700" />
                  <div className="border-r border-b border-slate-300 dark:border-slate-700" />
                  <div className="border-b border-slate-300 dark:border-slate-700" />
                  <div className="border-r border-b border-slate-300 dark:border-slate-700" />
                  <div className="border-r border-b border-slate-300 dark:border-slate-700" />
                  <div className="border-r border-b border-slate-300 dark:border-slate-700" />
                  <div className="border-b border-slate-300 dark:border-slate-700" />
                  <div className="border-r border-slate-300 dark:border-slate-700" />
                  <div className="border-r border-slate-300 dark:border-slate-700" />
                  <div className="border-r border-slate-300 dark:border-slate-700" />
                  <div />
                </div>
                {bridge.remoteCursor?.visible ? (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute z-10 transition-transform duration-75"
                    style={{
                      left: `${bridge.remoteCursor.x * 100}%`,
                      top: `${bridge.remoteCursor.y * 100}%`,
                      transform: 'translate(-4px, -4px)',
                    }}
                  >
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" className="drop-shadow">
                      <path
                        d="M5 3L19 12L12.5 13.5L9.5 20L5 3Z"
                        fill="#0D9488"
                        stroke="#FFFFFF"
                        strokeWidth="1.8"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </div>
                ) : (
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-slate-400">
                    Slide finger to move desktop cursor
                  </div>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <button
                  type="button"
                  onClick={() =>
                    void bridge.sendEvent(
                      { kind: 'desktop:input', action: 'click', button: 'left' },
                      { queueIfOffline: false }
                    )
                  }
                  className="min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-medium active:bg-teal-600/20"
                >
                  Left Click
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void bridge.sendEvent(
                      { kind: 'desktop:input', action: 'click', button: 'right' },
                      { queueIfOffline: false }
                    )
                  }
                  className="min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-medium active:bg-teal-600/20"
                >
                  Right Click
                </button>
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
                  <button
                    type="button"
                    onClick={() => void triggerSmartViewConnect()}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-teal-500 text-xs font-medium flex items-center justify-center gap-2 whitespace-nowrap"
                  >
                    <Cast className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                    Connect Directly via Smart View / Cast
                  </button>

                  {/* Zero-IP Bluetooth Screen Mirror & Control Panel */}
                  {androidMirrorSetupOpen && (
                    <div className="rounded-xl border border-teal-500/35 bg-teal-500/5 p-3.5 space-y-3 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                          <Bluetooth className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                          Native Android &amp; Bluetooth PAN Setup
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

                      <div className="space-y-2">
                        <div className="grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              launchDeviceSettingsUri(
                                'intent:#Intent;action=android.settings.BLUETOOTH_SETTINGS;end'
                              )
                            }
                            className="min-h-[42px] px-3 py-2 rounded-xl border border-teal-500/40 bg-white dark:bg-slate-900 text-teal-700 dark:text-teal-300 font-medium text-xs"
                          >
                            1. Pair Bluetooth
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              launchDeviceSettingsUri(
                                'intent:#Intent;action=android.settings.TETHER_SETTINGS;end'
                              )
                            }
                            className="min-h-[42px] px-3 py-2 rounded-xl border border-teal-500/40 bg-white dark:bg-slate-900 text-teal-700 dark:text-teal-300 font-medium text-xs"
                          >
                            2. BT Tethering On
                          </button>
                        </div>
                        <button
                          type="button"
                          onClick={() => void triggerBluetoothMirror()}
                          disabled={adbSending}
                          className="w-full min-h-[46px] px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center justify-center gap-1.5"
                        >
                          <Bluetooth className="w-4 h-4" />
                          {adbSending
                            ? 'Linking Bluetooth PAN...'
                            : '3. Link & Mirror via Bluetooth PAN'}
                        </button>
                        <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                          Android browsers block OS-wide screen capture on HTTP/mobile webviews. Turn on Bluetooth Tethering (PAN) or use the LocalDesk Native Android App (Install menu) for full system mirroring &amp; touch control.
                        </p>
                      </div>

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

                      <button
                        type="button"
                        onClick={() => setShowManualAdbEntry((v) => !v)}
                        className="text-[11px] text-slate-500 dark:text-slate-400 underline"
                      >
                        {showManualAdbEntry ? 'Hide manual fallback' : 'Advanced manual fallback'}
                      </button>

                      {showManualAdbEntry && (
                        <form onSubmit={sendWirelessAdbToDesktop} className="space-y-2 pt-1">
                          <input
                            type="text"
                            value={adbConnectAddr}
                            onChange={(e) => setAdbConnectAddr(e.target.value)}
                            placeholder="IP:Port shown (e.g. 192.168.1.42:37845)"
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
                            className="w-full min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-teal-500 disabled:opacity-50 text-xs font-semibold"
                          >
                            Connect Manually
                          </button>
                        </form>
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
                      <>
                        <button
                          type="button"
                          onClick={flipCamera}
                          className="min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium flex items-center justify-center gap-1.5 whitespace-nowrap"
                        >
                          <SwitchCamera className="w-4 h-4" />
                          Flip
                        </button>
                        <button
                          type="button"
                          onClick={() => void toggleTorch()}
                          className={`min-h-[44px] px-3 py-2 rounded-xl border text-xs font-medium flex items-center justify-center gap-1.5 whitespace-nowrap ${
                            torchOn
                              ? 'bg-amber-500 border-amber-500 text-white'
                              : 'border-slate-200 dark:border-slate-700'
                          }`}
                        >
                          <Flashlight className="w-4 h-4" />
                          {torchOn ? 'Flash On' : 'Flash'}
                        </button>
                      </>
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

            {/* Incoming Reverse Laptop Screen Cast (Interactive Bidirectional Control & Annotations) */}
            {(bridge.remoteStream || bridge.remoteFallbackFrameUrl) ? (
              <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-black overflow-hidden">
                <div className="px-3.5 py-2.5 border-b border-white/10 text-xs text-teal-400 flex items-center justify-between gap-2">
                  <span className="truncate">Live Laptop Screen Cast</span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => setReverseDrawMode((v) => !v)}
                      className={`px-2 py-1 rounded-lg text-[11px] font-medium inline-flex items-center gap-1 transition-colors ${
                        reverseDrawMode
                          ? 'bg-amber-500 text-slate-950'
                          : 'bg-white/10 text-slate-300'
                      }`}
                      aria-label="Toggle Annotation Draw"
                    >
                      <PenTool className="w-3 h-3" />
                      {reverseDrawMode ? 'Drawing' : 'Draw'}
                    </button>
                    {bridge.whiteboardStrokes.length > 0 && (
                      <button
                        type="button"
                        onClick={() => void bridge.clearWhiteboard()}
                        className="px-2 py-1 rounded-lg bg-white/10 text-slate-300 hover:text-rose-400 text-[11px] inline-flex items-center gap-1"
                        aria-label="Clear Annotations"
                      >
                        <Eraser className="w-3 h-3" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setReverseDrawMode(false);
                        setPcControlActive((v) => !v);
                      }}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors ${
                        pcControlActive && !reverseDrawMode
                          ? 'bg-teal-600 text-white'
                          : 'bg-white/10 text-slate-300'
                      }`}
                    >
                      {pcControlActive && !reverseDrawMode ? 'Touch On' : 'View Only'}
                    </button>
                  </div>
                </div>
                <div
                  className="relative bg-black cursor-crosshair select-none touch-none"
                  onPointerDown={(e) => {
                    if (!reverseDrawMode) return;
                    const rect = e.currentTarget.getBoundingClientRect();
                    if (!rect.width || !rect.height) return;
                    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
                    setActiveReverseStroke({
                      id: crypto.randomUUID(),
                      color: '#14B8A6',
                      points: [{ x, y }],
                    });
                  }}
                  onPointerMove={(e) => {
                    if (!reverseDrawMode || !activeReverseStroke) return;
                    const rect = e.currentTarget.getBoundingClientRect();
                    if (!rect.width || !rect.height) return;
                    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
                    setActiveReverseStroke((prev) =>
                      prev ? { ...prev, points: [...prev.points, { x, y }] } : null
                    );
                  }}
                  onPointerUp={(e) => {
                    if (reverseDrawMode) {
                      if (activeReverseStroke && activeReverseStroke.points.length >= 2) {
                        void bridge.sendWhiteboardStroke(activeReverseStroke);
                      }
                      setActiveReverseStroke(null);
                      return;
                    }
                    if (!pcControlActive) return;
                    const rect = e.currentTarget.getBoundingClientRect();
                    if (!rect.width || !rect.height) return;
                    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
                    void bridge.sendEvent({
                      kind: 'desktop:input',
                      action: 'click',
                      x,
                      y,
                      button: 'left',
                    });
                  }}
                >
                  {bridge.remoteStream ? (
                    <video
                      ref={reverseVideoRef}
                      autoPlay
                      playsInline
                      className="w-full max-h-64 object-contain bg-black pointer-events-none"
                    />
                  ) : bridge.remoteFallbackFrameUrl ? (
                    <img
                      src={bridge.remoteFallbackFrameUrl}
                      alt="Encrypted Laptop Screen Relay"
                      className="w-full max-h-64 object-contain bg-black pointer-events-none"
                    />
                  ) : null}
                  {bridge.remoteCursor?.visible && (
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute z-20 transition-transform duration-75"
                      style={{
                        left: `${bridge.remoteCursor.x * 100}%`,
                        top: `${bridge.remoteCursor.y * 100}%`,
                        transform: 'translate(-2px, -2px)',
                      }}
                    >
                      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" className="drop-shadow-md">
                        <path
                          d="M5 3L19 12L12.5 13.5L9.5 20L5 3Z"
                          fill="#14B8A6"
                          stroke="#FFFFFF"
                          strokeWidth="1.8"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </div>
                  )}
                  {(bridge.whiteboardStrokes.length > 0 ||
                    activeReverseStroke ||
                    bridge.laserPoints.length > 0) && (
                    <svg
                      viewBox="0 0 100 100"
                      preserveAspectRatio="none"
                      className="absolute inset-0 w-full h-full pointer-events-none"
                    >
                      {[...bridge.whiteboardStrokes, ...(activeReverseStroke ? [activeReverseStroke] : [])].map(
                        (s) => (
                          <polyline
                            key={s.id}
                            fill="none"
                            stroke={s.color}
                            strokeWidth="1.4"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            points={s.points.map((p) => `${p.x * 100},${p.y * 100}`).join(' ')}
                          />
                        )
                      )}
                      {bridge.laserPoints.length > 0 && (
                        <>
                          <polyline
                            fill="none"
                            stroke="#F59E0B"
                            strokeWidth="1.2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            points={bridge.laserPoints
                              .map((p) => `${p.x * 100},${p.y * 100}`)
                              .join(' ')}
                            opacity="0.9"
                          />
                          <circle
                            cx={bridge.laserPoints[bridge.laserPoints.length - 1].x * 100}
                            cy={bridge.laserPoints[bridge.laserPoints.length - 1].y * 100}
                            r="2"
                            fill="#FBBF24"
                          />
                        </>
                      )}
                    </svg>
                  )}
                </div>
                {pcControlActive && (
                  <div className="p-2.5 bg-slate-950 border-t border-white/10 space-y-2">
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!pcTypeDraft) return;
                        void bridge.sendEvent({ kind: 'desktop:input', action: 'text', text: pcTypeDraft });
                        setPcTypeDraft('');
                      }}
                      className="flex items-center gap-1.5"
                    >
                      <input
                        type="text"
                        value={pcTypeDraft}
                        onChange={(e) => setPcTypeDraft(e.target.value)}
                        placeholder="Type onto laptop cursor..."
                        className="flex-1 min-h-[38px] px-2.5 py-1.5 text-xs rounded-lg bg-slate-900 border border-slate-800 text-white placeholder:text-slate-500"
                      />
                      <button
                        type="submit"
                        className="min-h-[38px] px-3 py-1.5 rounded-lg bg-teal-600 text-white text-xs font-medium"
                      >
                        Type
                      </button>
                    </form>
                    <div className="grid grid-cols-3 gap-1.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() =>
                          void bridge.sendEvent({ kind: 'desktop:input', action: 'click', button: 'right', x: 0.5, y: 0.5 })
                        }
                        className="py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-slate-200"
                      >
                        Right Click
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void bridge.sendEvent({ kind: 'desktop:input', action: 'key', key: 'enter' })
                        }
                        className="py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-slate-200"
                      >
                        Enter
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void bridge.sendEvent({ kind: 'desktop:input', action: 'key', key: 'backspace' })
                        }
                        className="py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-slate-200"
                      >
                        Backspace
                      </button>
                    </div>
                  </div>
                )}
              </section>
            ) : (bridge.whiteboardStrokes.length > 0 || bridge.laserPoints.length > 0) ? (
              <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] overflow-hidden">
                <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 text-xs flex items-center justify-between gap-2">
                  <span className="font-semibold flex items-center gap-1.5">
                    <PenTool className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                    Shared Whiteboard &amp; Laser
                  </span>
                  {bridge.whiteboardStrokes.length > 0 && (
                    <button
                      type="button"
                      onClick={() => void bridge.clearWhiteboard()}
                      className="text-[11px] text-rose-600 dark:text-rose-400 hover:underline font-medium"
                    >
                      Clear
                    </button>
                  )}
                </div>
                <div className="relative h-44 bg-slate-950">
                  <svg
                    viewBox="0 0 100 100"
                    preserveAspectRatio="none"
                    className="w-full h-full pointer-events-none"
                  >
                    {bridge.whiteboardStrokes.map((s) => (
                      <polyline
                        key={s.id}
                        fill="none"
                        stroke={s.color}
                        strokeWidth="1.4"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        points={s.points.map((p) => `${p.x * 100},${p.y * 100}`).join(' ')}
                      />
                    ))}
                    {bridge.laserPoints.length > 0 && (
                      <>
                        <polyline
                          fill="none"
                          stroke="#F59E0B"
                          strokeWidth="1.2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          points={bridge.laserPoints
                            .map((p) => `${p.x * 100},${p.y * 100}`)
                            .join(' ')}
                          opacity="0.9"
                        />
                        <circle
                          cx={bridge.laserPoints[bridge.laserPoints.length - 1].x * 100}
                          cy={bridge.laserPoints[bridge.laserPoints.length - 1].y * 100}
                          r="2"
                          fill="#FBBF24"
                        />
                      </>
                    )}
                  </svg>
                </div>
              </section>
            ) : null}

            {/* Direct Device Communication & Laptop Control Hub */}
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] p-4 space-y-4">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold flex items-center gap-1.5 text-slate-900 dark:text-white">
                    <Send className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                    Direct Laptop Hub &amp; Remote
                  </span>
                  <span className="text-[11px] text-teal-600 dark:text-teal-400 font-medium">
                    Encrypted live link
                  </span>
                </div>

                {/* Live Quick Chat between Phone & Laptop */}
                <div className="space-y-2">
                  {bridge.chatMessages.length > 0 && (
                    <div className="max-h-28 overflow-y-auto space-y-1.5 p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800">
                      {bridge.chatMessages.slice(-4).map((msg) => (
                        <div
                          key={msg.id}
                          className={`text-xs flex ${
                            msg.senderRole === 'mobile' ? 'justify-end' : 'justify-start'
                          }`}
                        >
                          <span
                            className={`px-2.5 py-1 rounded-lg max-w-[85%] break-words ${
                              msg.senderRole === 'mobile'
                                ? 'bg-teal-600 text-white'
                                : 'bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100'
                            }`}
                          >
                            {msg.text}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const txt = chatInput.trim();
                      if (!txt) return;
                      bridge.sendChatMessage(txt);
                      setChatInput('');
                    }}
                    className="flex items-center gap-2"
                  >
                    <input
                      type="text"
                      value={chatInput}
                      onChange={(e) => setChatInput(e.target.value)}
                      placeholder="Message laptop directly..."
                      className="flex-1 min-h-[40px] px-3 text-xs rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 focus:outline-none focus:border-teal-500"
                    />
                    <button
                      type="submit"
                      className="min-h-[40px] px-3.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold flex items-center gap-1.5"
                    >
                      <Send className="w-3.5 h-3.5" />
                      Send
                    </button>
                  </form>

                  <div className="flex flex-wrap gap-1.5">
                    {['Ready!', 'Check your screen', 'One sec', 'Done!'].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => bridge.sendChatMessage(preset)}
                        className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:border-teal-500 text-[11px] font-medium text-slate-700 dark:text-slate-300"
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Open URL / Link on Laptop */}
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!urlDraft.trim()) return;
                    const ok = await bridge.sendOpenUrl(urlDraft.trim());
                    if (ok) setUrlDraft('');
                  }}
                  className="flex items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800"
                >
                  <input
                    type="text"
                    value={urlDraft}
                    onChange={(e) => setUrlDraft(e.target.value)}
                    placeholder="Open link on laptop (https://...)"
                    className="flex-1 min-h-[38px] px-3 text-xs rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 focus:outline-none focus:border-teal-500"
                  />
                  <button
                    type="submit"
                    className="min-h-[38px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-teal-500 text-xs font-medium flex items-center gap-1"
                  >
                    <ExternalLink className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                    Open
                  </button>
                </form>

                {/* Live Touchpad Surface synced with Desktop Cursor */}
                <div className="space-y-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                    <span className="font-medium text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                      <MousePointer className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                      Live Laptop Touchpad
                    </span>
                    <span>Drag to move · Tap to click</span>
                  </div>

                  <div
                    role="application"
                    aria-label="Laptop Cursor Touchpad"
                    className="relative h-48 w-full rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 overflow-hidden select-none touch-none"
                    onPointerDown={(e) => {
                      e.currentTarget.setPointerCapture(e.pointerId);
                      trackpadLastRef.current = {
                        x: e.clientX,
                        y: e.clientY,
                        moved: false,
                        ts: performance.now(),
                      };
                    }}
                    onPointerMove={(e) => {
                      const last = trackpadLastRef.current;
                      if (!last) return;
                      const dx = Math.round((e.clientX - last.x) * 2.1);
                      const dy = Math.round((e.clientY - last.y) * 2.1);
                      if (Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
                      last.moved = true;
                      const now = performance.now();
                      if (now - last.ts < 22) return;
                      last.x = e.clientX;
                      last.y = e.clientY;
                      last.ts = now;
                      void bridge.sendEvent(
                        { kind: 'desktop:input', action: 'delta_move', dx, dy },
                        { queueIfOffline: false }
                      );
                    }}
                    onPointerUp={() => {
                      const last = trackpadLastRef.current;
                      trackpadLastRef.current = null;
                      if (last && !last.moved) {
                        void bridge.sendEvent(
                          { kind: 'desktop:input', action: 'click', button: 'left' },
                          { queueIfOffline: false }
                        );
                      }
                    }}
                  >
                    {/* Subtle tracking grid */}
                    <div className="pointer-events-none absolute inset-0 grid grid-cols-4 grid-rows-3 opacity-35">
                      <div className="border-r border-b border-slate-300 dark:border-slate-700" />
                      <div className="border-r border-b border-slate-300 dark:border-slate-700" />
                      <div className="border-r border-b border-slate-300 dark:border-slate-700" />
                      <div className="border-b border-slate-300 dark:border-slate-700" />
                      <div className="border-r border-b border-slate-300 dark:border-slate-700" />
                      <div className="border-r border-b border-slate-300 dark:border-slate-700" />
                      <div className="border-r border-b border-slate-300 dark:border-slate-700" />
                      <div className="border-b border-slate-300 dark:border-slate-700" />
                      <div className="border-r border-slate-300 dark:border-slate-700" />
                      <div className="border-r border-slate-300 dark:border-slate-700" />
                      <div className="border-r border-slate-300 dark:border-slate-700" />
                      <div />
                    </div>

                    {/* Live mirrored Desktop Cursor dot */}
                    {bridge.remoteCursor?.visible ? (
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute z-10 transition-transform duration-75"
                        style={{
                          left: `${bridge.remoteCursor.x * 100}%`,
                          top: `${bridge.remoteCursor.y * 100}%`,
                          transform: 'translate(-4px, -4px)',
                        }}
                      >
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" className="drop-shadow">
                          <path
                            d="M5 3L19 12L12.5 13.5L9.5 20L5 3Z"
                            fill="#0D9488"
                            stroke="#FFFFFF"
                            strokeWidth="1.8"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </div>
                    ) : (
                      <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-slate-400">
                        Slide finger to move desktop cursor
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <button
                      type="button"
                      onClick={() =>
                        void bridge.sendEvent(
                          { kind: 'desktop:input', action: 'click', button: 'left' },
                          { queueIfOffline: false }
                        )
                      }
                      className="min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-medium active:bg-teal-600/20"
                    >
                      Left Click
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void bridge.sendEvent(
                          { kind: 'desktop:input', action: 'click', button: 'right' },
                          { queueIfOffline: false }
                        )
                      }
                      className="min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-medium active:bg-teal-600/20"
                    >
                      Right Click
                    </button>
                  </div>
                </div>
              </section>

            {bridge.privacyCurtain && (
              <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-black text-white p-6 text-center space-y-3">
                <EyeOff className="w-7 h-7 text-teal-400 mx-auto" />
                <div className="text-xs font-medium text-white">Privacy Curtain Active</div>
                <p className="text-[11px] text-slate-400 max-w-xs mx-auto">
                  Screen is dimmed on this device while controlled from your laptop.
                </p>
                <button
                  type="button"
                  onClick={() => bridge.togglePrivacyCurtain(false)}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-700 text-xs text-slate-200 hover:border-teal-500"
                >
                  Show Screen
                </button>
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

            {/* Clipboard Sync, Image Clipboard, URL Handoff & Ring Laptop */}
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold">Clipboard &amp; Quick Handoff</h2>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void bridge.sendDeviceRing(true)}
                    className="text-xs font-medium text-teal-600 dark:text-teal-400 hover:underline flex items-center gap-1"
                  >
                    <Volume2 className="w-3.5 h-3.5" />
                    Ring Laptop
                  </button>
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
                  type="button"
                  onClick={() => clipImgInputRef.current?.click()}
                  className="min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium flex items-center justify-center"
                  aria-label="Send Image to Clipboard"
                >
                  <ImageIcon className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                </button>
                <input
                  ref={clipImgInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) {
                      const reader = new FileReader();
                      reader.onload = () => {
                        if (typeof reader.result === 'string') {
                          void bridge.sendClipboardImage(
                            reader.result,
                            file.type || 'image/jpeg',
                            file.name
                          );
                        }
                      };
                      reader.readAsDataURL(file);
                    }
                    e.target.value = '';
                  }}
                />
                <button
                  type="submit"
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Send className="w-3.5 h-3.5" />
                  Send
                </button>
              </form>

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!urlDraft.trim()) return;
                  const ok = await bridge.sendOpenUrl(urlDraft.trim());
                  if (ok) setUrlDraft('');
                }}
                className="flex items-center gap-2"
              >
                <input
                  type="text"
                  value={urlDraft}
                  onChange={(e) => setUrlDraft(e.target.value)}
                  placeholder="Open URL on laptop (https://...)"
                  className="flex-1 min-h-[40px] px-3 py-1.5 text-xs rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
                />
                <button
                  type="submit"
                  className="min-h-[40px] px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-teal-500 text-xs font-medium flex items-center gap-1 whitespace-nowrap"
                >
                  <ExternalLink className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                  Open
                </button>
              </form>

              {bridge.clipboardHistory.slice(0, 5).map((item) => (
                <div
                  key={item.id}
                  className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1.5"
                >
                  {item.imageDataUrl && (
                    <img
                      src={item.imageDataUrl}
                      alt={item.text}
                      className="max-h-36 w-auto rounded-lg object-contain bg-black mx-auto"
                    />
                  )}
                  <div className="flex items-center justify-between gap-2">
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

            {/* Real Call Link (only active during a live call) */}
            {bridge.activeCall && (
              <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] p-4 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-semibold flex items-center gap-1.5">
                      <PhoneIncoming className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                      {bridge.activeCall.callerName}
                    </div>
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
              </section>
            )}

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
        {activeTab === 'games' && (
          <MobileGamepad
            isConnected={bridge.stage === 'connected'}
            remoteGameState={bridge.remoteGameState}
            onSelectGame={bridge.sendGameSelect}
            onSendInput={bridge.sendGameInput}
          />
        )}
      </main>

      {/* Bottom 5-Tab Thumb Navigation (56px height, <15% viewport cap) */}
      <nav
        aria-label="Mobile Companion Navigation"
        className="fixed bottom-0 inset-x-0 z-40 h-14 bg-white dark:bg-[#12191C] border-t border-slate-200 dark:border-slate-800 grid grid-cols-5"
      >
        {(
          [
            { id: 'connect', label: 'Connect', icon: Smartphone },
            { id: 'mirror', label: 'Mirror', icon: MonitorSmartphone },
            { id: 'games', label: 'Games', icon: Gamepad2 },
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
          (typeof window !== 'undefined'
            ? `${window.location.origin}/?autoinstall=1`
            : '/?autoinstall=1')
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

      <QrScannerModal
        open={qrScannerOpen}
        title="Scan Laptop QR Code"
        subtitle="Point your phone camera at the QR code on your laptop screen to connect and share."
        preferredFacing="environment"
        onClose={() => setQrScannerOpen(false)}
        onScan={(payload) => {
          setQrScannerOpen(false);
          const trimmed = payload.trim();
          let nextCode = '';
          let nextToken = '';
          let wantsShare = true;
          try {
            const url = new URL(trimmed);
            const rawHash = url.hash ? url.hash.replace(/^#/, '') : '';
            const hashParams = new URLSearchParams(rawHash.startsWith('/') ? rawHash.slice(1) : rawHash);
            nextCode = (hashParams.get('code') || url.searchParams.get('code') || '')
              .trim()
              .toUpperCase();
            nextToken = (hashParams.get('token') || url.searchParams.get('token') || '').trim();
            const rawAutoShare = hashParams.get('autoshare') ?? url.searchParams.get('autoshare');
            if (rawAutoShare !== null) {
              wantsShare = rawAutoShare === '1';
            }
          } catch {
            if (/^[A-Z0-9-]{4,16}$/i.test(trimmed)) {
              nextCode = trimmed.toUpperCase();
            }
          }
          if (!nextCode) return;
          pendingAutoShareRef.current = wantsShare;
          setRoomInput(nextCode);
          if (nextToken) {
            setSessionToken(nextToken);
            setPasskeyInput(nextToken);
          }
          if (nextCode !== roomCode) {
            setRoomCode(nextCode);
          } else if (bridge.stage === 'disconnected') {
            bridge.reconnect();
          } else if (bridge.stage === 'connected' && wantsShare) {
            pendingAutoShareRef.current = false;
            setActiveTab('mirror');
            setMirrorRequestNotice('screen');
            setScamWarningOpen(true);
          }
          if (wantsShare) {
            setActiveTab('mirror');
          }
        }}
      />
    </div>
  );
};
