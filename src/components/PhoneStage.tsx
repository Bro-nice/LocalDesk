import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Camera,
  ChevronUp,
  Circle,
  Copy,
  Eye,
  FileDown,
  FolderOpen,
  Image as ImageIcon,
  Lock,
  Maximize2,
  MessageSquare,
  Minimize2,
  MonitorSmartphone,
  Phone,
  RotateCw,
  SlidersHorizontal,
  Square,
  StickyNote,
  UploadCloud,
  Usb,
  Video,
  Volume1,
  Volume2,
  Wifi,
} from 'lucide-react';
import {
  ActiveCall,
  BridgeEvent,
  ClipboardItem,
  DesktopPlatform,
  FileTransferItem,
  GestureFeedback,
  LaserPoint,
  MobilePlatform,
  NotificationItem,
  PeerMetadata,
} from '../types/bridge';

export interface SyncedScreenState {
  activeApp: 'home' | 'notes' | 'messages' | 'files' | 'dialer' | 'browser';
  noteDraft: string;
  locked: boolean;
  controlCenterOpen: boolean;
}

interface PhoneStageProps {
  mobileOs: MobilePlatform;
  onChangeMobileOs: (os: MobilePlatform) => void;
  desktopOs: DesktopPlatform;
  remoteStream: MediaStream | null;
  adbFrameUrl?: string | null;
  adbDeviceName?: string | null;
  onAdbTap?: (normX: number, normY: number) => void;
  onAdbSwipe?: (x1: number, y1: number, x2: number, y2: number, durationMs: number) => void;
  onAdbKey?: (keycode: string) => void;
  onAdbText?: (text: string) => void;
  syncedScreen?: SyncedScreenState | null;
  remotePeer: PeerMetadata | null;
  isConnected: boolean;
  landscape: boolean;
  onToggleLandscape: () => void;
  onSendEvent: (event: BridgeEvent, opts?: { queueIfOffline?: boolean }) => Promise<boolean>;
  onDropFiles: (files: FileList | File[]) => Promise<void>;
  onPushClipboardText: (text: string) => Promise<void>;
  clipboardHistory: ClipboardItem[];
  fileTransfers: FileTransferItem[];
  notifications: NotificationItem[];
  activeCall: ActiveCall | null;
  onOpenCallsView?: () => void;
  viewOnly?: boolean;
  privacyCurtain?: boolean;
  laserPoints?: LaserPoint[];
  onLaserPoint?: (x: number, y: number, strokeId: string, clear?: boolean) => Promise<void> | void;
  onRequestMobileMirror?: (mode: 'screen' | 'camera') => void;
  onOpenAdbSetup?: () => void;
}

type PhoneAppId = 'home' | 'notes' | 'messages' | 'files' | 'dialer';

export const PhoneStage: React.FC<PhoneStageProps> = ({
  mobileOs,
  onChangeMobileOs,
  desktopOs,
  remoteStream,
  adbFrameUrl,
  adbDeviceName,
  onAdbTap,
  onAdbSwipe,
  onAdbKey,
  onAdbText,
  syncedScreen,
  remotePeer,
  isConnected,
  landscape,
  onToggleLandscape,
  onSendEvent,
  onDropFiles,
  onPushClipboardText,
  clipboardHistory,
  fileTransfers,
  notifications,
  activeCall,
  onOpenCallsView,
  viewOnly = false,
  privacyCurtain = false,
  laserPoints = [],
  onLaserPoint,
  onRequestMobileMirror,
  onOpenAdbSetup,
}) => {
  const stageWrapRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const adbImgRef = useRef<HTMLImageElement | null>(null);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const lastCursorSentRef = useRef<number>(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordRafRef = useRef<number | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const activeLaserStrokeRef = useRef<string | null>(null);

  const [isFocused, setIsFocused] = useState(true);
  const [gestures, setGestures] = useState<GestureFeedback[]>([]);
  const [isDragOver, setIsDragOver] = useState(false);
  const [activeApp, setActiveApp] = useState<PhoneAppId>('home');
  const [controlCenterOpen, setControlCenterOpen] = useState(false);
  const [phoneLocked, setPhoneLocked] = useState(false);
  const [noteDraft, setNoteDraft] = useState(
    'Ready for direct keyboard & trackpad control.\nDrag any file onto this window to send directly to your phone.'
  );
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const fitMode = 'contain' as const;
  const laserMode = false;
  const [isRecording, setIsRecording] = useState(false);
  const [zoomScale, setZoomScale] = useState(1);
  const [videoReady, setVideoReady] = useState(false);

  const pointerDownRef = useRef<{
    x: number;
    y: number;
    time: number;
    timerId: number | null;
    isLong: boolean;
  } | null>(null);

  const isAdbActive = Boolean(adbFrameUrl);

  // Sync incoming screen state from paired phone companion
  useEffect(() => {
    if (!syncedScreen) return;
    if (
      syncedScreen.activeApp === 'home' ||
      syncedScreen.activeApp === 'notes' ||
      syncedScreen.activeApp === 'messages' ||
      syncedScreen.activeApp === 'files' ||
      syncedScreen.activeApp === 'dialer'
    ) {
      setActiveApp(syncedScreen.activeApp);
    }
    if (typeof syncedScreen.noteDraft === 'string') {
      setNoteDraft(syncedScreen.noteDraft);
    }
    setPhoneLocked(syncedScreen.locked);
    setControlCenterOpen(syncedScreen.controlCenterOpen);
  }, [syncedScreen]);

  useEffect(() => {
    const el = videoRef.current;
    setVideoReady(false);
    if (el && remoteStream) {
      el.srcObject = remoteStream;
      el.play().catch(() => {});
    }
  }, [remoteStream]);

  useEffect(() => {
    if (gestures.length === 0) return;
    const t = window.setTimeout(() => {
      const cutoff = Date.now() - 620;
      setGestures((prev) => prev.filter((g) => g.createdAt > cutoff));
    }, 650);
    return () => window.clearTimeout(t);
  }, [gestures]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      if (recordRafRef.current) cancelAnimationFrame(recordRafRef.current);
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
      }
    };
  }, []);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((cur) => (cur === msg ? null : cur));
    }, 1800);
  };

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement && stageWrapRef.current) {
        await stageWrapRef.current.requestFullscreen();
      } else if (document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch {
      // Fullscreen may be blocked in embedded iframe
      showToast('Fullscreen unavailable in preview');
    }
  };

  const captureScreenshot = () => {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    if (adbImgRef.current && adbImgRef.current.naturalWidth > 0) {
      canvas.width = adbImgRef.current.naturalWidth;
      canvas.height = adbImgRef.current.naturalHeight;
      ctx.drawImage(adbImgRef.current, 0, 0);
    } else if (videoRef.current && videoRef.current.videoWidth > 0) {
      canvas.width = videoRef.current.videoWidth;
      canvas.height = videoRef.current.videoHeight;
      ctx.drawImage(videoRef.current, 0, 0);
    } else {
      canvas.width = 720;
      canvas.height = 1480;
      ctx.fillStyle = '#0E1719';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#E2E8F0';
      ctx.font = '600 28px sans-serif';
      ctx.fillText(remotePeer?.deviceName || 'LocalDesk Mirror', 48, 88);
      ctx.fillStyle = '#94A3B8';
      ctx.font = '20px sans-serif';
      ctx.fillText(`Active View: ${activeApp}`, 48, 128);
    }

    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `localdesk-shot-${Date.now()}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      showToast('Screenshot saved');
    }, 'image/png');
  };

  const toggleRecording = () => {
    if (isRecording) {
      if (recordRafRef.current) {
        cancelAnimationFrame(recordRafRef.current);
        recordRafRef.current = null;
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
      }
      setIsRecording(false);
      showToast('Recording saved');
      return;
    }

    const canvas = document.createElement('canvas');
    canvas.width = landscape ? 1280 : 720;
    canvas.height = landscape ? 720 : 1480;
    const ctx = canvas.getContext('2d');
    if (!ctx || typeof MediaRecorder === 'undefined') {
      showToast('Recording unsupported in browser');
      return;
    }

    const drawFrame = () => {
      ctx.fillStyle = '#06090B';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      if (adbImgRef.current && adbImgRef.current.naturalWidth > 0) {
        ctx.drawImage(adbImgRef.current, 0, 0, canvas.width, canvas.height);
      } else if (videoRef.current && videoRef.current.videoWidth > 0) {
        ctx.drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);
      } else {
        ctx.fillStyle = '#0F172A';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = '#14B8A6';
        ctx.font = '600 24px sans-serif';
        ctx.fillText('LocalDesk Session Recording', 36, 72);
      }
      recordRafRef.current = requestAnimationFrame(drawFrame);
    };
    drawFrame();

    const stream = canvas.captureStream(30);
    const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
      ? 'video/webm;codecs=vp9'
      : 'video/webm';
    const recorder = new MediaRecorder(stream, { mimeType: mime });
    recordedChunksRef.current = [];
    recorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) recordedChunksRef.current.push(ev.data);
    };
    recorder.onstop = () => {
      const blob = new Blob(recordedChunksRef.current, { type: 'video/webm' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `localdesk-session-${Date.now()}.webm`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      stream.getTracks().forEach((t) => t.stop());
    };
    mediaRecorderRef.current = recorder;
    recorder.start(500);
    setIsRecording(true);
    showToast('Recording started');
  };

  const handleWindowKeyDown = async (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (viewOnly) return;
    const target = e.target as HTMLElement | null;
    const inNativeInput =
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.isContentEditable);

    if (inNativeInput) return;

    const mod = desktopOs === 'macos' ? e.metaKey : e.ctrlKey;

    if (mod && e.key.toLowerCase() === 'h') {
      e.preventDefault();
      if (isAdbActive) onAdbKey?.('KEYCODE_HOME');
      else {
        setActiveApp('home');
        setControlCenterOpen(false);
        onSendEvent({ kind: 'input:key', action: 'home' });
      }
      showToast('Home');
      return;
    }

    if (mod && e.key.toLowerCase() === 'v') {
      e.preventDefault();
      try {
        const text = await navigator.clipboard.readText();
        if (text) {
          if (isAdbActive) onAdbText?.(text);
          else {
            setNoteDraft((prev) => prev + text);
            await onPushClipboardText(text);
            await onSendEvent({ kind: 'input:key', action: 'text', text });
          }
          showToast('Pasted to phone');
        }
      } catch {
        // Ignore clipboard permission denial
      }
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      if (isAdbActive) onAdbKey?.('KEYCODE_BACK');
      else {
        if (controlCenterOpen) setControlCenterOpen(false);
        else setActiveApp('home');
        onSendEvent({ kind: 'input:key', action: 'back' });
      }
      showToast('Back');
      return;
    }

    if (e.key === 'Backspace') {
      e.preventDefault();
      if (isAdbActive) onAdbKey?.('KEYCODE_DEL');
      else {
        setNoteDraft((prev) => prev.slice(0, -1));
        onSendEvent({ kind: 'input:key', action: 'backspace' });
      }
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      if (isAdbActive) onAdbKey?.('KEYCODE_ENTER');
      else {
        setNoteDraft((prev) => prev + '\n');
        onSendEvent({ kind: 'input:key', action: 'enter' });
      }
      return;
    }

    if (e.key === ' ') {
      e.preventDefault();
      if (isAdbActive) onAdbKey?.('KEYCODE_SPACE');
      else {
        setNoteDraft((prev) => prev + ' ');
        onSendEvent({ kind: 'input:key', action: 'text', text: ' ' });
      }
      return;
    }

    if (e.key === 'Tab') {
      e.preventDefault();
      if (isAdbActive) onAdbKey?.('KEYCODE_TAB');
      return;
    }

    if (isAdbActive) {
      const arrowMap: Record<string, string> = {
        ArrowUp: 'KEYCODE_DPAD_UP',
        ArrowDown: 'KEYCODE_DPAD_DOWN',
        ArrowLeft: 'KEYCODE_DPAD_LEFT',
        ArrowRight: 'KEYCODE_DPAD_RIGHT',
      };
      if (arrowMap[e.key]) {
        e.preventDefault();
        onAdbKey?.(arrowMap[e.key]);
        return;
      }
    }

    if (e.key.length === 1 && !mod && !e.altKey) {
      e.preventDefault();
      if (isAdbActive) onAdbText?.(e.key);
      else {
        setNoteDraft((prev) => prev + e.key);
        onSendEvent({ kind: 'input:key', action: 'text', text: e.key });
      }
    }
  };

  const getNormalizedCoords = (clientX: number, clientY: number) => {
    const rect = surfaceRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return { x: 0.5, y: 0.5 };

    // Account for letterboxed media (object-contain) so ADB / video taps hit exact phone pixels
    const mediaWidth =
      (isAdbActive ? adbImgRef.current?.naturalWidth : videoRef.current?.videoWidth) || 0;
    const mediaHeight =
      (isAdbActive ? adbImgRef.current?.naturalHeight : videoRef.current?.videoHeight) || 0;

    if (mediaWidth > 0 && mediaHeight > 0) {
      const containerAspect = rect.width / rect.height;
      const mediaAspect = mediaWidth / mediaHeight;
      let renderW = rect.width;
      let renderH = rect.height;
      let offsetX = 0;
      let offsetY = 0;

      if (mediaAspect > containerAspect) {
        renderH = rect.width / mediaAspect;
        offsetY = (rect.height - renderH) / 2;
      } else {
        renderW = rect.height * mediaAspect;
        offsetX = (rect.width - renderW) / 2;
      }

      return {
        x: Math.max(0, Math.min(1, (clientX - rect.left - offsetX) / renderW)),
        y: Math.max(0, Math.min(1, (clientY - rect.top - offsetY) / renderH)),
      };
    }

    return {
      x: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)),
    };
  };

  const pushGestureFeedback = (g: Omit<GestureFeedback, 'id' | 'createdAt'>) => {
    setGestures((prev) => [
      ...prev.slice(-6),
      { ...g, id: crypto.randomUUID(), createdAt: Date.now() },
    ]);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const { x, y } = getNormalizedCoords(e.clientX, e.clientY);
    if (activeLaserStrokeRef.current) {
      onLaserPoint?.(x, y, activeLaserStrokeRef.current);
      return;
    }
    if (!isConnected || isAdbActive || viewOnly) return;
    const now = performance.now();
    if (now - lastCursorSentRef.current < 32) return;
    lastCursorSentRef.current = now;
    onSendEvent({ kind: 'input:cursor', x, y, visible: true }, { queueIfOffline: false });
  };

  const handlePointerLeave = () => {
    activeLaserStrokeRef.current = null;
    if (!isConnected || isAdbActive || viewOnly) return;
    onSendEvent(
      { kind: 'input:cursor', x: 0.5, y: 0.5, visible: false },
      { queueIfOffline: false }
    );
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    surfaceRef.current?.focus();
    if (e.button === 2) return;
    const { x, y } = getNormalizedCoords(e.clientX, e.clientY);

    if (laserMode || e.shiftKey) {
      const strokeId = crypto.randomUUID();
      activeLaserStrokeRef.current = strokeId;
      onLaserPoint?.(x, y, strokeId);
      return;
    }

    if (viewOnly) {
      showToast('View-Only mode active');
      return;
    }

    const timerId = window.setTimeout(() => {
      if (pointerDownRef.current) {
        pointerDownRef.current.isLong = true;
        pushGestureFeedback({ kind: 'long', x, y });
        if (isAdbActive) {
          onAdbSwipe?.(x, y, x, y, 650);
        } else {
          onSendEvent({
            kind: 'input:tap',
            x,
            y,
            button: 'long',
            timestamp: Date.now(),
          });
        }
      }
    }, 450);

    pointerDownRef.current = {
      x,
      y,
      time: Date.now(),
      timerId,
      isLong: false,
    };
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activeLaserStrokeRef.current) {
      activeLaserStrokeRef.current = null;
      return;
    }
    const down = pointerDownRef.current;
    pointerDownRef.current = null;
    if (!down) return;
    if (down.timerId) window.clearTimeout(down.timerId);
    if (down.isLong || viewOnly) return;

    const { x, y } = getNormalizedCoords(e.clientX, e.clientY);
    const dx = x - down.x;
    const dy = y - down.y;
    const dist = Math.hypot(dx, dy);
    const durationMs = Math.max(40, Date.now() - down.time);

    if (dist > 0.05) {
      if (isAdbActive) {
        pushGestureFeedback({ kind: 'swipe', x: down.x, y: down.y, endX: x, endY: y });
        onAdbSwipe?.(down.x, down.y, x, y, durationMs);
        return;
      }

      let gesture: 'swipe' | 'edge-back' | 'home' | 'recents' | 'control-center' = 'swipe';
      if (down.y > 0.88 && dy < -0.14) {
        gesture = durationMs > 380 ? 'recents' : 'home';
        setActiveApp('home');
        setControlCenterOpen(false);
        showToast(gesture === 'recents' ? 'App Switcher' : 'Home');
      } else if (down.y < 0.14 && dy > 0.12) {
        gesture = 'control-center';
        setControlCenterOpen(true);
        showToast('Control Center');
      } else if ((down.x < 0.08 && dx > 0.14) || (down.x > 0.92 && dx < -0.14)) {
        gesture = 'edge-back';
        if (controlCenterOpen) setControlCenterOpen(false);
        else setActiveApp('home');
        showToast('Back');
      }

      pushGestureFeedback({
        kind: 'swipe',
        x: down.x,
        y: down.y,
        endX: x,
        endY: y,
      });

      onSendEvent({
        kind: 'input:swipe',
        startX: down.x,
        startY: down.y,
        endX: x,
        endY: y,
        durationMs,
        gesture,
      });
    } else {
      pushGestureFeedback({ kind: 'tap', x, y });
      if (isAdbActive) {
        onAdbTap?.(x, y);
      } else {
        onSendEvent({
          kind: 'input:tap',
          x,
          y,
          button: 'left',
          timestamp: Date.now(),
        });
      }
    }
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (viewOnly) return;
    const { x, y } = getNormalizedCoords(e.clientX, e.clientY);
    pushGestureFeedback({ kind: 'tap', x, y });
    if (isAdbActive) {
      onAdbKey?.('KEYCODE_BACK');
      showToast('Back');
      return;
    }
    if (mobileOs === 'android') {
      if (controlCenterOpen) setControlCenterOpen(false);
      else setActiveApp('home');
      onSendEvent({ kind: 'input:key', action: 'back' });
      showToast('Back');
    } else {
      onSendEvent({ kind: 'input:tap', x, y, button: 'right', timestamp: Date.now() });
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (viewOnly) return;
    const { x, y } = getNormalizedCoords(e.clientX, e.clientY);
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const scaleDelta = e.deltaY < 0 ? 0.1 : -0.1;
      setZoomScale((prev) => Math.max(1, Math.min(2, Number((prev + scaleDelta).toFixed(2)))));
      onSendEvent({ kind: 'input:pinch', x, y, scaleDelta }, { queueIfOffline: false });
      return;
    }
    if (isAdbActive) {
      const dir = e.deltaY > 0 ? -0.18 : 0.18;
      onAdbSwipe?.(x, y, x, Math.max(0.05, Math.min(0.95, y + dir)), 180);
      return;
    }
    onSendEvent({
      kind: 'input:scroll',
      x,
      y,
      deltaX: Math.round(e.deltaX),
      deltaY: Math.round(e.deltaY),
    });
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      const { x, y } = getNormalizedCoords(e.clientX, e.clientY);
      pushGestureFeedback({ kind: 'drop', x, y });
      await onDropFiles(e.dataTransfer.files);
      showToast(`Sending ${e.dataTransfer.files.length} file(s) directly`);
    }
  };

  const triggerHardwareAction = (
    action: Extract<BridgeEvent, { kind: 'input:key' }>['action'],
    label: string
  ) => {
    if (isAdbActive) {
      const keyMap: Record<string, string> = {
        home: 'KEYCODE_HOME',
        back: 'KEYCODE_BACK',
        recents: 'KEYCODE_APP_SWITCH',
        power: 'KEYCODE_POWER',
        'vol-up': 'KEYCODE_VOLUME_UP',
        'vol-down': 'KEYCODE_VOLUME_DOWN',
      };
      if (keyMap[action]) {
        onAdbKey?.(keyMap[action]);
        showToast(label);
        return;
      }
    }

    if (action === 'home') {
      setActiveApp('home');
      setControlCenterOpen(false);
    } else if (action === 'back') {
      if (controlCenterOpen) setControlCenterOpen(false);
      else setActiveApp('home');
    } else if (action === 'control-center') {
      setControlCenterOpen((v) => !v);
    } else if (action === 'power') {
      setPhoneLocked((v) => !v);
    } else if (action === 'rotate') {
      onToggleLandscape();
    }
    onSendEvent({ kind: 'input:key', action });
    showToast(label);
  };

  const openAppFromDesktop = (app: PhoneAppId) => {
    setActiveApp(app);
    onSendEvent({
      kind: 'screen:sync',
      activeApp: app,
      noteDraft,
      locked: phoneLocked,
      controlCenterOpen,
    });
  };

  const latestFiles = fileTransfers.slice(0, 6);
  const visibleNotifications = notifications.slice(0, 5);
  const modLabel = desktopOs === 'macos' ? 'Cmd' : 'Ctrl';

  // Group laser points by strokeId for clean SVG polylines
  const laserStrokes = new Map<string, LaserPoint[]>();
  for (const pt of laserPoints) {
    const arr = laserStrokes.get(pt.strokeId) || [];
    arr.push(pt);
    laserStrokes.set(pt.strokeId, arr);
  }

  return (
    <div
      ref={stageWrapRef}
      className={`flex flex-col items-center gap-4 select-none ${
        isFullscreen ? 'bg-[#0B1012] p-6 justify-center min-h-screen w-full' : ''
      }`}
    >
      {/* Window Title Strip */}
      <div className="w-full max-w-[460px] flex items-center justify-between gap-3 px-2">
        <div className="min-w-0">
          <div className="text-sm font-medium text-slate-900 dark:text-white truncate flex items-center gap-1.5">
            <span>
              {isAdbActive
                ? `${adbDeviceName ?? 'Android Device'} (Native ADB)`
                : remotePeer
                ? remotePeer.deviceName
                : 'Phone Mirror Window'}
            </span>
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
            {viewOnly ? (
              <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400">
                <Eye className="w-3 h-3" />
                View-Only Mode
              </span>
            ) : privacyCurtain ? (
              <span className="text-teal-600 dark:text-teal-400">
                Privacy Curtain Active on Phone
              </span>
            ) : isAdbActive ? (
              'Native OS Mirror & Touch Control Active'
            ) : remoteStream ? (
              'Live WebRTC Screen Video Active'
            ) : isFocused ? (
              `Keyboard & trackpad active · ${modLabel}+H Home`
            ) : (
              'Click phone screen to type & control'
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            title="Save Screenshot"
            onClick={captureScreenshot}
            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] text-slate-600 dark:text-slate-300 hover:border-teal-500 transition-colors"
            aria-label="Save Screenshot"
          >
            <Camera className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            title={isRecording ? 'Stop Recording' : 'Record Screen'}
            onClick={toggleRecording}
            className={`p-1.5 rounded-lg border text-xs transition-colors ${
              isRecording
                ? 'bg-rose-600 border-rose-600 text-white'
                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] text-slate-600 dark:text-slate-300 hover:border-teal-500'
            }`}
            aria-label="Toggle Session Recording"
          >
            <Video className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
            onClick={toggleFullscreen}
            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] text-slate-600 dark:text-slate-300 hover:border-teal-500 transition-colors"
            aria-label="Toggle Fullscreen"
          >
            {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>

          <div className="flex items-center gap-1 p-0.5 rounded-lg bg-slate-200/80 dark:bg-slate-800/80 shrink-0">
            <button
              type="button"
              onClick={() => onChangeMobileOs('ios')}
              className={`px-2 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                mobileOs === 'ios'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              iOS
            </button>
            <button
              type="button"
              onClick={() => onChangeMobileOs('android')}
              className={`px-2 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                mobileOs === 'android'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Android
            </button>
          </div>
        </div>
      </div>

      {/* Hardware Bezel */}
      <div
        className={`relative rounded-[2.6rem] p-2.5 bg-slate-900 dark:bg-[#06090B] border border-slate-700/80 dark:border-slate-800 shadow-[0_24px_60px_-15px_rgba(15,23,42,0.28)] dark:shadow-[0_24px_60px_-15px_rgba(0,0,0,0.7)] transition-all duration-200 ${
          landscape
            ? isFullscreen
              ? 'w-[760px] h-[396px]'
              : 'w-[560px] h-[292px]'
            : isFullscreen
            ? 'w-[374px] h-[720px]'
            : 'w-[316px] h-[610px]'
        }`}
      >
        {!landscape && (
          <>
            <button
              type="button"
              title="Volume Up"
              onClick={() => triggerHardwareAction('vol-up', 'Volume +')}
              className="absolute -left-1.5 top-28 w-1 h-10 bg-slate-600 hover:bg-teal-500 rounded-l cursor-pointer transition-colors"
            />
            <button
              type="button"
              title="Volume Down"
              onClick={() => triggerHardwareAction('vol-down', 'Volume -')}
              className="absolute -left-1.5 top-40 w-1 h-10 bg-slate-600 hover:bg-teal-500 rounded-l cursor-pointer transition-colors"
            />
            <button
              type="button"
              title="Lock / Wake"
              onClick={() => triggerHardwareAction('power', phoneLocked ? 'Unlocked' : 'Locked')}
              className="absolute -right-1.5 top-32 w-1 h-14 bg-slate-600 hover:bg-teal-500 rounded-r cursor-pointer transition-colors"
            />
          </>
        )}

        {/* Focusable Interactive Screen Surface */}
        <div
          ref={surfaceRef}
          tabIndex={0}
          onFocus={() => setIsFocused(true)}
          onBlur={() => setIsFocused(false)}
          onKeyDown={handleWindowKeyDown}
          onPointerMove={handlePointerMove}
          onPointerLeave={handlePointerLeave}
          onPointerDown={handlePointerDown}
          onPointerUp={handlePointerUp}
          onContextMenu={handleContextMenu}
          onWheel={handleWheel}
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragOver(true);
          }}
          onDragLeave={() => setIsDragOver(false)}
          onDrop={handleDrop}
          className={`relative w-full h-full rounded-[2rem] overflow-hidden bg-slate-950 text-white flex flex-col outline-none transition-shadow ${
            laserMode ? 'cursor-crosshair' : ''
          } ${isFocused ? 'ring-2 ring-teal-500/60' : ''}`}
        >
          {/* Priority 1: Native Android Physical Screen Stream (ADB Wireless) */}
          {adbFrameUrl ? (
            <div className="w-full h-full bg-black overflow-hidden">
              <img
                ref={adbImgRef}
                src={adbFrameUrl}
                alt="Live Android Phone Screen"
                draggable={false}
                style={
                  zoomScale !== 1
                    ? { transform: `scale(${zoomScale})`, transformOrigin: 'center center' }
                    : undefined
                }
                className="w-full h-full object-contain bg-black pointer-events-none select-none transition-transform duration-100"
              />
            </div>
          ) : remoteStream ? (
            /* Priority 2: WebRTC Live Screen / Camera Stream */
            <div className="relative w-full h-full bg-black">
              <video
                key={remoteStream.id}
                ref={videoRef}
                autoPlay
                playsInline
                muted
                onLoadedMetadata={() => setVideoReady(true)}
                onPlaying={() => setVideoReady(true)}
                style={
                  zoomScale !== 1
                    ? { transform: `scale(${zoomScale})`, transformOrigin: 'center center' }
                    : undefined
                }
                className="w-full h-full object-contain bg-black pointer-events-none transition-transform duration-100"
              />
              {!videoReady && (
                <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-950/90 text-center p-6">
                  <MonitorSmartphone className="w-7 h-7 text-teal-400 mb-2" />
                  <p className="text-xs font-medium text-white">Negotiating live video frames...</p>
                  <p className="text-[11px] text-slate-400 mt-1">
                    End-to-end encrypted WebRTC stream
                  </p>
                </div>
              )}
            </div>
          ) : (
            /* Priority 3: Real-time Synchronized Mobile Companion Screen */
            <div className="flex flex-col w-full h-full bg-gradient-to-b from-[#0E1719] via-[#111C20] to-[#0A1012]">
              <div className="flex items-center justify-between px-5 pt-3 pb-1.5 text-[11px] font-medium text-slate-200 tabular-nums shrink-0">
                <span>19:31</span>
                {mobileOs === 'ios' ? (
                  <div className="w-20 h-4 bg-black rounded-full border border-slate-800" />
                ) : (
                  <div className="w-2.5 h-2.5 bg-black rounded-full border border-slate-800" />
                )}
                <div className="flex items-center gap-1.5">
                  <Wifi className="w-3 h-3 text-slate-200" />
                  <span>{remotePeer?.batteryLevel ?? 94}%</span>
                </div>
              </div>

              {activeCall && (
                <button
                  type="button"
                  onClick={() => {
                    openAppFromDesktop('dialer');
                    onOpenCallsView?.();
                  }}
                  className="mx-3 mb-1.5 px-3 py-1.5 rounded-xl bg-teal-600 text-white text-xs flex items-center justify-between shrink-0"
                >
                  <span className="font-medium truncate">
                    {activeCall.status === 'ringing' ? 'Incoming: ' : 'On Call: '}
                    {activeCall.callerName}
                  </span>
                  <span className="font-mono text-[10px]">Handle</span>
                </button>
              )}

              {phoneLocked ? (
                <div className="flex-1 flex flex-col items-center justify-between py-12 px-6 text-center">
                  <div>
                    <Lock className="w-5 h-5 mx-auto mb-3 text-slate-400" />
                    <div className="text-4xl font-display font-semibold tracking-tight tabular-nums">
                      19:31
                    </div>
                    <div className="text-xs text-slate-400 mt-1">Monday, Dec 7</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPhoneLocked(false)}
                    className="px-4 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-medium transition-colors"
                  >
                    Click to Unlock
                  </button>
                </div>
              ) : (
                <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 flex flex-col">
                  {activeApp === 'home' && (
                    <div className="flex-1 flex flex-col justify-between py-4 gap-4">
                      <div className="my-auto text-center space-y-4 px-2">
                        <div className="w-12 h-12 rounded-2xl bg-teal-500/15 text-teal-400 flex items-center justify-center mx-auto">
                          <MonitorSmartphone className="w-6 h-6" />
                        </div>
                        <div className="space-y-1">
                          <p className="text-sm font-semibold text-white">
                            {isConnected
                              ? `${remotePeer?.deviceName ?? 'Phone'} Connected`
                              : 'Waiting for Phone'}
                          </p>
                          <p className="text-xs text-slate-400 leading-relaxed">
                            {isConnected
                              ? 'Tap below to show your live phone screen here.'
                              : 'Scan the QR code on your phone to mirror and control.'}
                          </p>
                        </div>

                        <div className="space-y-2 pt-1">
                          {isConnected && (
                            <button
                              type="button"
                              onPointerDown={(e) => e.stopPropagation()}
                              onPointerUp={(e) => {
                                e.stopPropagation();
                                onRequestMobileMirror?.('screen');
                                showToast('Requested screen share on phone');
                              }}
                              className="w-full py-2.5 px-4 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors"
                            >
                              <MonitorSmartphone className="w-4 h-4" />
                              Show Live Phone Screen
                            </button>
                          )}
                          <button
                            type="button"
                            onPointerDown={(e) => e.stopPropagation()}
                            onPointerUp={(e) => {
                              e.stopPropagation();
                              onOpenAdbSetup?.();
                            }}
                            className="w-full py-2 px-3 rounded-xl bg-white/8 hover:bg-white/15 text-slate-200 text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors"
                          >
                            <Usb className="w-3.5 h-3.5 text-teal-400" />
                            Full Android Control (USB / Wi-Fi)
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-4 gap-1.5 pt-2 border-t border-white/10">
                        {[
                          { id: 'notes' as const, label: 'Notes', icon: StickyNote },
                          { id: 'files' as const, label: 'Files', icon: FolderOpen },
                          { id: 'messages' as const, label: 'Alerts', icon: MessageSquare },
                          { id: 'dialer' as const, label: 'Calls', icon: Phone },
                        ].map((app) => {
                          const Icon = app.icon;
                          return (
                            <button
                              key={app.id}
                              type="button"
                              onClick={() => openAppFromDesktop(app.id)}
                              className="flex flex-col items-center justify-center gap-1 py-2 rounded-xl bg-white/[0.04] hover:bg-white/[0.1] text-slate-300 transition-colors"
                            >
                              <Icon className="w-4 h-4 text-teal-400" />
                              <span className="text-[10px]">{app.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {activeApp === 'notes' && (
                    <div className="flex-1 flex flex-col">
                      <div className="flex items-center justify-between pb-2 mb-2 border-b border-white/10">
                        <button
                          type="button"
                          onClick={() => openAppFromDesktop('home')}
                          className="text-xs text-teal-400 flex items-center gap-1"
                        >
                          <ArrowLeft className="w-3.5 h-3.5" />
                          Home
                        </button>
                        <span className="text-xs font-medium">Notes</span>
                        <button
                          type="button"
                          onClick={() => onPushClipboardText(noteDraft)}
                          className="text-[11px] text-slate-300 hover:text-white flex items-center gap-1"
                        >
                          <Copy className="w-3 h-3" />
                          Copy
                        </button>
                      </div>
                      <textarea
                        value={noteDraft}
                        onChange={(e) => {
                          const val = e.target.value;
                          setNoteDraft(val);
                          onSendEvent({
                            kind: 'screen:sync',
                            activeApp: 'notes',
                            noteDraft: val,
                            locked: phoneLocked,
                            controlCenterOpen,
                          });
                        }}
                        className="flex-1 w-full bg-transparent text-xs text-slate-100 leading-relaxed resize-none focus:outline-none"
                        placeholder="Type directly with your keyboard..."
                      />
                    </div>
                  )}

                  {activeApp === 'messages' && (
                    <div className="flex-1 flex flex-col">
                      <div className="flex items-center justify-between pb-2 mb-2 border-b border-white/10">
                        <button
                          type="button"
                          onClick={() => openAppFromDesktop('home')}
                          className="text-xs text-teal-400 flex items-center gap-1"
                        >
                          <ArrowLeft className="w-3.5 h-3.5" />
                          Home
                        </button>
                        <span className="text-xs font-medium">Messages</span>
                        <span className="text-[11px] text-slate-400 tabular-nums">
                          {visibleNotifications.length}
                        </span>
                      </div>
                      <div className="space-y-2 overflow-y-auto flex-1">
                        {visibleNotifications.length === 0 ? (
                          <p className="text-xs text-slate-400 text-center py-8">
                            No notifications yet
                          </p>
                        ) : (
                          visibleNotifications.map((n) => (
                            <div
                              key={n.id}
                              className="rounded-lg bg-white/5 border border-white/10 p-2.5"
                            >
                              <div className="text-[10px] text-slate-400">
                                {n.app} · {n.sender}
                              </div>
                              <div className="text-xs text-slate-100 mt-0.5">{n.message}</div>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  )}

                  {activeApp === 'files' && (
                    <div className="flex-1 flex flex-col">
                      <div className="flex items-center justify-between pb-2 mb-2 border-b border-white/10">
                        <button
                          type="button"
                          onClick={() => openAppFromDesktop('home')}
                          className="text-xs text-teal-400 flex items-center gap-1"
                        >
                          <ArrowLeft className="w-3.5 h-3.5" />
                          Home
                        </button>
                        <span className="text-xs font-medium">Direct Files</span>
                        <span className="text-[11px] text-slate-400 tabular-nums">
                          {latestFiles.length}
                        </span>
                      </div>
                      <div className="space-y-2 overflow-y-auto flex-1">
                        {latestFiles.length === 0 ? (
                          <div className="text-center py-10 px-3">
                            <UploadCloud className="w-6 h-6 mx-auto text-slate-500 mb-2" />
                            <p className="text-xs text-slate-400">
                              Drop any file directly onto this phone screen
                            </p>
                          </div>
                        ) : (
                          latestFiles.map((f) => (
                            <div
                              key={f.transferId}
                              className="rounded-lg bg-white/5 border border-white/10 p-2 flex items-center justify-between gap-2"
                            >
                              <div className="min-w-0">
                                <div className="text-xs text-slate-100 truncate">{f.name}</div>
                                <div className="text-[10px] text-slate-400 tabular-nums">
                                  {(f.size / 1024).toFixed(1)} KB · {f.status}
                                </div>
                              </div>
                              {f.blobUrl && (
                                <a
                                  href={f.blobUrl}
                                  download={f.name}
                                  className="p-1.5 rounded bg-white/10 hover:bg-white/20 text-slate-200 shrink-0"
                                >
                                  {f.mimeType.startsWith('image/') ? (
                                    <ImageIcon className="w-3.5 h-3.5" />
                                  ) : (
                                    <FileDown className="w-3.5 h-3.5" />
                                  )}
                                </a>
                              )}
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  )}

                  {activeApp === 'dialer' && (
                    <div className="flex-1 flex flex-col justify-between py-2">
                      <div className="flex items-center justify-between pb-2 border-b border-white/10">
                        <button
                          type="button"
                          onClick={() => openAppFromDesktop('home')}
                          className="text-xs text-teal-400 flex items-center gap-1"
                        >
                          <ArrowLeft className="w-3.5 h-3.5" />
                          Home
                        </button>
                        <span className="text-xs font-medium">Phone</span>
                        <span className="w-8" />
                      </div>
                      <div className="my-auto text-center px-2">
                        <Phone className="w-8 h-8 mx-auto text-teal-400 mb-2" />
                        <p className="text-sm font-medium">
                          {activeCall ? activeCall.callerName : 'No Active Call'}
                        </p>
                        <p className="text-xs text-slate-400 mt-1">
                          {activeCall
                            ? `${activeCall.status} · ${activeCall.callerNumber}`
                            : 'Open Calls & Alerts to dial or answer'}
                        </p>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {controlCenterOpen && (
                <div className="absolute inset-x-0 top-0 bg-slate-950/95 backdrop-blur-md border-b border-white/10 p-4 z-20">
                  <div className="flex items-center justify-between mb-3">
                    <span className="text-xs font-medium text-slate-200">
                      {mobileOs === 'ios' ? 'Control Center' : 'Quick Settings'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setControlCenterOpen(false)}
                      className="text-xs text-teal-400 flex items-center gap-1"
                    >
                      <ChevronUp className="w-3.5 h-3.5" />
                      Close
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <button
                      type="button"
                      onClick={() => triggerHardwareAction('rotate', 'Rotated')}
                      className="p-2.5 rounded-lg bg-white/5 border border-white/10 flex items-center gap-2 hover:bg-white/10"
                    >
                      <RotateCw className="w-3.5 h-3.5 text-teal-400" />
                      <span>Rotate</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => triggerHardwareAction('screenshot', 'Screenshot')}
                      className="p-2.5 rounded-lg bg-white/5 border border-white/10 flex items-center gap-2 hover:bg-white/10"
                    >
                      <Camera className="w-3.5 h-3.5 text-teal-400" />
                      <span>Screenshot</span>
                    </button>
                  </div>
                </div>
              )}

              {mobileOs === 'android' ? (
                <div className="flex items-center justify-around py-2 border-t border-white/10 bg-black/40 shrink-0">
                  <button
                    type="button"
                    onClick={() => triggerHardwareAction('back', 'Back')}
                    className="p-1.5 text-slate-400 hover:text-white"
                    aria-label="Back"
                  >
                    <ArrowLeft className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => triggerHardwareAction('home', 'Home')}
                    className="p-1.5 text-slate-400 hover:text-white"
                    aria-label="Home"
                  >
                    <Circle className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => triggerHardwareAction('recents', 'Recents')}
                    className="p-1.5 text-slate-400 hover:text-white"
                    aria-label="Recents"
                  >
                    <Square className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : (
                <div className="flex items-center justify-center py-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => triggerHardwareAction('home', 'Home')}
                    className="w-24 h-1 rounded-full bg-white/40 hover:bg-white/70 transition-colors"
                    aria-label="Home Bar"
                  />
                </div>
              )}
            </div>
          )}

          {/* Gesture & Laser Annotation Visual Feedback */}
          <svg
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            className="absolute inset-0 w-full h-full pointer-events-none z-30"
          >
            {gestures.map((g) => {
              if (g.kind === 'swipe' && g.endX !== undefined && g.endY !== undefined) {
                return (
                  <g key={g.id}>
                    <line
                      x1={g.x * 100}
                      y1={g.y * 100}
                      x2={g.endX * 100}
                      y2={g.endY * 100}
                      stroke="#14B8A6"
                      strokeWidth="0.9"
                      strokeLinecap="round"
                      opacity="0.85"
                    />
                    <circle
                      cx={g.endX * 100}
                      cy={g.endY * 100}
                      r="1.8"
                      fill="#14B8A6"
                      opacity="0.9"
                    />
                  </g>
                );
              }
              return (
                <circle
                  key={g.id}
                  cx={g.x * 100}
                  cy={g.y * 100}
                  r={g.kind === 'long' ? '5.5' : '3.2'}
                  fill="none"
                  stroke="#14B8A6"
                  strokeWidth="0.8"
                  opacity="0.9"
                />
              );
            })}
            {Array.from(laserStrokes.entries()).map(([strokeId, pts]) => {
              const last = pts[pts.length - 1];
              const pointsAttr = pts.map((p) => `${p.x * 100},${p.y * 100}`).join(' ');
              return (
                <g key={strokeId}>
                  {pts.length > 1 && (
                    <polyline
                      fill="none"
                      stroke="#F59E0B"
                      strokeWidth="1.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      points={pointsAttr}
                      opacity="0.9"
                    />
                  )}
                  {last && (
                    <circle
                      cx={last.x * 100}
                      cy={last.y * 100}
                      r="1.8"
                      fill="#FBBF24"
                      opacity="0.95"
                    />
                  )}
                </g>
              );
            })}
          </svg>

          {toastMsg && (
            <div className="absolute top-10 left-1/2 -translate-x-1/2 px-3 py-1 rounded-lg bg-slate-900/95 border border-slate-700 text-[11px] font-medium text-white shadow-lg z-40 whitespace-nowrap">
              {toastMsg}
            </div>
          )}

          {isDragOver && (
            <div className="absolute inset-0 bg-teal-600/25 backdrop-blur-xs border-2 border-dashed border-teal-400 rounded-[2rem] flex flex-col items-center justify-center p-6 text-center z-50">
              <UploadCloud className="w-10 h-10 text-teal-300 mb-2" />
              <p className="text-sm font-medium text-white">Drop to Send Directly</p>
              <p className="text-xs text-teal-100 mt-1">
                Device-to-device · AES-256-GCM
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Hardware Controls */}
      <div className="flex flex-wrap items-center justify-center gap-1.5 text-xs">
        <button
          type="button"
          onClick={() => triggerHardwareAction('back', 'Back')}
          className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap"
        >
          Back
        </button>
        <button
          type="button"
          onClick={() => triggerHardwareAction('home', 'Home')}
          className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap"
        >
          Home
        </button>
        <button
          type="button"
          onClick={() => triggerHardwareAction('recents', 'Recents')}
          className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap"
        >
          Recents
        </button>
        <button
          type="button"
          onClick={() => triggerHardwareAction('control-center', 'Quick Panel')}
          className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center gap-1.5 transition-colors whitespace-nowrap"
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
          Panel
        </button>
        <button
          type="button"
          onClick={() => triggerHardwareAction('rotate', landscape ? 'Portrait' : 'Landscape')}
          className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center gap-1.5 transition-colors whitespace-nowrap"
        >
          <RotateCw className="w-3.5 h-3.5" />
          Rotate
        </button>
        <button
          type="button"
          onClick={() => triggerHardwareAction('vol-down', 'Volume -')}
          className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
          aria-label="Volume Down"
        >
          <Volume1 className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => triggerHardwareAction('vol-up', 'Volume +')}
          className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
          aria-label="Volume Up"
        >
          <Volume2 className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
