import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bluetooth,
  Camera,
  Cast,
  Circle,
  Eraser,
  Eye,
  FlipHorizontal2,
  Grid3x3,
  Maximize2,
  Minimize2,
  MonitorSmartphone,
  PenTool,
  Phone,
  PictureInPicture2,
  RotateCw,
  ScanText,
  Sparkles,
  Square,
  UploadCloud,
  Usb,
  Video,
  Volume1,
  Volume2,
  ZoomIn,
} from 'lucide-react';
import {
  ActiveCall,
  BridgeEvent,
  DesktopPlatform,
  GestureFeedback,
  LaserPoint,
  MobilePlatform,
  PeerMetadata,
  WhiteboardStroke,
} from '../types/bridge';

interface PhoneStageProps {
  mobileOs: MobilePlatform;
  onChangeMobileOs: (os: MobilePlatform) => void;
  desktopOs: DesktopPlatform;
  remoteStream: MediaStream | null;
  remoteFallbackFrameUrl?: string | null;
  adbFrameUrl?: string | null;
  adbMediaStream?: MediaStream | null;
  adbDeviceName?: string | null;
  onAdbTap?: (normX: number, normY: number) => void;
  onAdbSwipe?: (x1: number, y1: number, x2: number, y2: number, durationMs: number) => void;
  onAdbKey?: (keycode: string) => void;
  onAdbText?: (text: string) => void;
  remotePeer: PeerMetadata | null;
  isConnected: boolean;
  landscape: boolean;
  onToggleLandscape: () => void;
  onSendEvent: (event: BridgeEvent, opts?: { queueIfOffline?: boolean }) => Promise<boolean>;
  onDropFiles: (files: FileList | File[]) => Promise<void>;
  onPushClipboardText: (text: string) => Promise<void>;
  activeCall: ActiveCall | null;
  onOpenCallsView?: () => void;
  viewOnly?: boolean;
  privacyCurtain?: boolean;
  laserPoints?: LaserPoint[];
  onLaserPoint?: (x: number, y: number, strokeId: string, clear?: boolean) => Promise<void> | void;
  whiteboardStrokes?: WhiteboardStroke[];
  onWhiteboardStroke?: (stroke: WhiteboardStroke) => Promise<void> | void;
  onClearWhiteboard?: () => Promise<void> | void;
  onSendScannedImage?: (dataUrl: string, caption?: string) => Promise<void>;
  onOpenSmartView?: () => void;
  smartViewLabel?: string | null;
  onRequestMobileMirror?: (mode: 'screen' | 'camera') => void;
  onOpenAdbSetup?: () => void;
  onConnectBluetooth?: () => void;
  bluetoothDeviceName?: string | null;
}

const WHITEBOARD_COLORS = ['#14B8A6', '#F59E0B', '#EF4444', '#38BDF8'];

export const PhoneStage: React.FC<PhoneStageProps> = ({
  mobileOs,
  onChangeMobileOs,
  desktopOs,
  remoteStream,
  remoteFallbackFrameUrl,
  adbFrameUrl,
  adbMediaStream,
  adbDeviceName,
  onAdbTap,
  onAdbSwipe,
  onAdbKey,
  onAdbText,
  remotePeer,
  isConnected,
  landscape,
  onToggleLandscape,
  onSendEvent,
  onDropFiles,
  onPushClipboardText,
  activeCall,
  onOpenCallsView,
  viewOnly = false,
  privacyCurtain = false,
  laserPoints = [],
  onLaserPoint,
  whiteboardStrokes = [],
  onWhiteboardStroke,
  onClearWhiteboard,
  onSendScannedImage,
  onOpenSmartView,
  smartViewLabel,
  onRequestMobileMirror,
  onOpenAdbSetup,
  onConnectBluetooth,
  bluetoothDeviceName,
}) => {
  const stageWrapRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const adbVideoRef = useRef<HTMLVideoElement | null>(null);
  const adbImgRef = useRef<HTMLImageElement | null>(null);
  const pipCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pipRafRef = useRef<number | null>(null);
  const pipVideoRef = useRef<HTMLVideoElement | null>(null);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const lastCursorSentRef = useRef<number>(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordRafRef = useRef<number | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const activeLaserStrokeRef = useRef<string | null>(null);

  const [isFocused, setIsFocused] = useState(true);
  const [gestures, setGestures] = useState<GestureFeedback[]>([]);
  const [isDragOver, setIsDragOver] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [isPipActive, setIsPipActive] = useState(false);
  const [whiteboardMode, setWhiteboardMode] = useState(false);
  const [inkColor, setInkColor] = useState<string>(WHITEBOARD_COLORS[0]);
  const [activeDrawStroke, setActiveDrawStroke] = useState<WhiteboardStroke | null>(null);
  const [zoomScale, setZoomScale] = useState(1);
  const [mirrorFlip, setMirrorFlip] = useState(false);
  const [showGrid, setShowGrid] = useState(false);
  const [cameraFilter, setCameraFilter] = useState<'normal' | 'lowlight' | 'crisp' | 'warm' | 'bw'>('normal');
  const [videoReady, setVideoReady] = useState(false);

  const filterCssMap: Record<typeof cameraFilter, string | undefined> = {
    normal: undefined,
    lowlight: 'brightness(1.28) contrast(1.08)',
    crisp: 'contrast(1.18) saturate(1.15)',
    warm: 'sepia(0.18) saturate(1.12) brightness(1.03)',
    bw: 'grayscale(1) contrast(1.15)',
  };
  const filterLabels: Record<typeof cameraFilter, string> = {
    normal: 'Normal',
    lowlight: 'Low-Light',
    crisp: 'Crisp',
    warm: 'Warm',
    bw: 'B&W',
  };
  const cycleCameraFilter = () => {
    const order: (typeof cameraFilter)[] = ['normal', 'lowlight', 'crisp', 'warm', 'bw'];
    setCameraFilter((curr) => order[(order.indexOf(curr) + 1) % order.length]);
  };
  const mediaTransform =
    zoomScale !== 1 || mirrorFlip
      ? `scale(${zoomScale}) scaleX(${mirrorFlip ? -1 : 1})`
      : undefined;

  const pointerDownRef = useRef<{
    x: number;
    y: number;
    time: number;
    timerId: number | null;
    isLong: boolean;
  } | null>(null);

  const isAdbActive = Boolean(adbMediaStream || adbFrameUrl);
  const hasRealMedia = isAdbActive || Boolean(remoteStream) || Boolean(remoteFallbackFrameUrl);

  useEffect(() => {
    const el = videoRef.current;
    setVideoReady(false);
    if (el && remoteStream) {
      el.srcObject = remoteStream;
      el.play().catch(() => {});
    }
  }, [remoteStream]);

  useEffect(() => {
    const el = adbVideoRef.current;
    if (el && adbMediaStream) {
      el.srcObject = adbMediaStream;
      el.play().catch(() => {});
    }
  }, [adbMediaStream]);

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
    const onLeavePip = () => {
      setIsPipActive(false);
      if (pipRafRef.current) {
        cancelAnimationFrame(pipRafRef.current);
        pipRafRef.current = null;
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('leavepictureinpicture', onLeavePip);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('leavepictureinpicture', onLeavePip);
      if (recordRafRef.current) cancelAnimationFrame(recordRafRef.current);
      if (pipRafRef.current) cancelAnimationFrame(pipRafRef.current);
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
      showToast('Fullscreen unavailable in preview');
    }
  };

  const captureScreenshot = () => {
    if (!hasRealMedia) {
      showToast('Connect a live screen stream first');
      return;
    }
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    if (adbVideoRef.current && adbVideoRef.current.videoWidth > 0) {
      canvas.width = adbVideoRef.current.videoWidth;
      canvas.height = adbVideoRef.current.videoHeight;
      ctx.drawImage(adbVideoRef.current, 0, 0);
    } else if (adbImgRef.current && adbImgRef.current.naturalWidth > 0) {
      canvas.width = adbImgRef.current.naturalWidth;
      canvas.height = adbImgRef.current.naturalHeight;
      ctx.drawImage(adbImgRef.current, 0, 0);
    } else if (videoRef.current && videoRef.current.videoWidth > 0) {
      canvas.width = videoRef.current.videoWidth;
      canvas.height = videoRef.current.videoHeight;
      ctx.drawImage(videoRef.current, 0, 0);
    } else {
      return;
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

  const captureDocumentScan = () => {
    if (!hasRealMedia) {
      showToast('Connect a live screen or camera stream first');
      return;
    }
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let srcW = 0;
    let srcH = 0;
    let srcEl: CanvasImageSource | null = null;
    if (adbVideoRef.current && adbVideoRef.current.videoWidth > 0) {
      srcW = adbVideoRef.current.videoWidth;
      srcH = adbVideoRef.current.videoHeight;
      srcEl = adbVideoRef.current;
    } else if (adbImgRef.current && adbImgRef.current.naturalWidth > 0) {
      srcW = adbImgRef.current.naturalWidth;
      srcH = adbImgRef.current.naturalHeight;
      srcEl = adbImgRef.current;
    } else if (videoRef.current && videoRef.current.videoWidth > 0) {
      srcW = videoRef.current.videoWidth;
      srcH = videoRef.current.videoHeight;
      srcEl = videoRef.current;
    }
    if (!srcEl || srcW <= 0 || srcH <= 0) return;

    canvas.width = srcW;
    canvas.height = srcH;
    ctx.filter = 'grayscale(100%) contrast(165%) brightness(108%)';
    ctx.drawImage(srcEl, 0, 0, srcW, srcH);

    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `localdesk-scan-${Date.now()}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      if (onSendScannedImage) {
        const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
        void onSendScannedImage(dataUrl, 'Scanned Document');
        showToast('Document scan saved & synced');
      } else {
        showToast('Document scan saved');
      }
    }, 'image/png');
  };

  const togglePictureInPicture = async () => {
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
        setIsPipActive(false);
        return;
      }
      if (!hasRealMedia) {
        showToast('Start a live stream first');
        return;
      }
      const directVideo =
        (adbVideoRef.current && adbVideoRef.current.videoWidth > 0 ? adbVideoRef.current : null) ||
        (videoRef.current && videoRef.current.videoWidth > 0 ? videoRef.current : null);
      if (directVideo && typeof directVideo.requestPictureInPicture === 'function') {
        await directVideo.requestPictureInPicture();
        setIsPipActive(true);
        return;
      }

      // Canvas-backed hidden video for JPEG/fallback frames
      if (!pipCanvasRef.current) {
        pipCanvasRef.current = document.createElement('canvas');
        pipCanvasRef.current.width = landscape ? 960 : 540;
        pipCanvasRef.current.height = landscape ? 540 : 960;
      }
      if (!pipVideoRef.current) {
        const v = document.createElement('video');
        v.muted = true;
        v.playsInline = true;
        pipVideoRef.current = v;
      }
      const canvas = pipCanvasRef.current;
      const ctx = canvas.getContext('2d');
      const v = pipVideoRef.current;
      if (!ctx || !v || typeof v.requestPictureInPicture !== 'function') {
        showToast('Picture-in-Picture unsupported');
        return;
      }

      const pump = () => {
        if (adbImgRef.current && adbImgRef.current.naturalWidth > 0) {
          ctx.fillStyle = '#000';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(adbImgRef.current, 0, 0, canvas.width, canvas.height);
        }
        pipRafRef.current = requestAnimationFrame(pump);
      };
      pump();

      if (!v.srcObject) {
        v.srcObject = canvas.captureStream(24);
      }
      await v.play();
      await v.requestPictureInPicture();
      setIsPipActive(true);
    } catch {
      showToast('Floating window blocked by browser');
    }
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
    if (!hasRealMedia) {
      showToast('Start a live screen stream first');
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
      if (adbVideoRef.current && adbVideoRef.current.videoWidth > 0) {
        ctx.drawImage(adbVideoRef.current, 0, 0, canvas.width, canvas.height);
      } else if (adbImgRef.current && adbImgRef.current.naturalWidth > 0) {
        ctx.drawImage(adbImgRef.current, 0, 0, canvas.width, canvas.height);
      } else if (videoRef.current && videoRef.current.videoWidth > 0) {
        ctx.drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);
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
    if (viewOnly || !hasRealMedia) return;
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
    ) {
      return;
    }

    const mod = desktopOs === 'macos' ? e.metaKey : e.ctrlKey;

    if (mod && e.key.toLowerCase() === 'h') {
      e.preventDefault();
      if (isAdbActive) onAdbKey?.('KEYCODE_HOME');
      else onSendEvent({ kind: 'input:key', action: 'home' });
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
            await onPushClipboardText(text);
            await onSendEvent({ kind: 'input:key', action: 'text', text });
          }
          showToast('Pasted to phone');
        }
      } catch {
        // Clipboard denied
      }
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      if (isAdbActive) onAdbKey?.('KEYCODE_BACK');
      else onSendEvent({ kind: 'input:key', action: 'back' });
      showToast('Back');
      return;
    }

    if (e.key === 'Backspace') {
      e.preventDefault();
      if (isAdbActive) onAdbKey?.('KEYCODE_DEL');
      else onSendEvent({ kind: 'input:key', action: 'backspace' });
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      if (isAdbActive) onAdbKey?.('KEYCODE_ENTER');
      else onSendEvent({ kind: 'input:key', action: 'enter' });
      return;
    }

    if (e.key === ' ') {
      e.preventDefault();
      if (isAdbActive) onAdbKey?.('KEYCODE_SPACE');
      else onSendEvent({ kind: 'input:key', action: 'text', text: ' ' });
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
      else onSendEvent({ kind: 'input:key', action: 'text', text: e.key });
    }
  };

  const getNormalizedCoords = (clientX: number, clientY: number) => {
    const rect = surfaceRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return { x: 0.5, y: 0.5 };

    const mediaWidth =
      (adbMediaStream
        ? adbVideoRef.current?.videoWidth
        : adbFrameUrl || remoteFallbackFrameUrl
        ? adbImgRef.current?.naturalWidth
        : videoRef.current?.videoWidth) || 0;
    const mediaHeight =
      (adbMediaStream
        ? adbVideoRef.current?.videoHeight
        : adbFrameUrl || remoteFallbackFrameUrl
        ? adbImgRef.current?.naturalHeight
        : videoRef.current?.videoHeight) || 0;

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
    if (whiteboardMode && activeDrawStroke) {
      setActiveDrawStroke((prev) =>
        prev ? { ...prev, points: [...prev.points.slice(-180), { x, y }] } : null
      );
      return;
    }
    if (activeLaserStrokeRef.current) {
      onLaserPoint?.(x, y, activeLaserStrokeRef.current);
      return;
    }
    if (!isConnected || isAdbActive || viewOnly || !hasRealMedia) return;
    const now = performance.now();
    if (now - lastCursorSentRef.current < 32) return;
    lastCursorSentRef.current = now;
    onSendEvent({ kind: 'input:cursor', x, y, visible: true }, { queueIfOffline: false });
  };

  const handlePointerLeave = () => {
    activeLaserStrokeRef.current = null;
    if (activeDrawStroke) {
      if (activeDrawStroke.points.length > 1) {
        void onWhiteboardStroke?.(activeDrawStroke);
      }
      setActiveDrawStroke(null);
    }
    if (!isConnected || isAdbActive || viewOnly || !hasRealMedia) return;
    onSendEvent(
      { kind: 'input:cursor', x: 0.5, y: 0.5, visible: false },
      { queueIfOffline: false }
    );
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    surfaceRef.current?.focus();
    if (e.button === 2) return;
    const { x, y } = getNormalizedCoords(e.clientX, e.clientY);

    if (whiteboardMode) {
      setActiveDrawStroke({
        id: crypto.randomUUID(),
        color: inkColor,
        points: [{ x, y }],
      });
      return;
    }

    if (!hasRealMedia) return;

    if (e.shiftKey) {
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

    pointerDownRef.current = { x, y, time: Date.now(), timerId, isLong: false };
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (whiteboardMode && activeDrawStroke) {
      const finalStroke =
        activeDrawStroke.points.length > 1
          ? activeDrawStroke
          : {
              ...activeDrawStroke,
              points: [
                ...activeDrawStroke.points,
                {
                  x: Math.min(1, activeDrawStroke.points[0].x + 0.004),
                  y: Math.min(1, activeDrawStroke.points[0].y + 0.004),
                },
              ],
            };
      setActiveDrawStroke(null);
      void onWhiteboardStroke?.(finalStroke);
      return;
    }
    if (activeLaserStrokeRef.current) {
      activeLaserStrokeRef.current = null;
      return;
    }
    const down = pointerDownRef.current;
    pointerDownRef.current = null;
    if (!down) return;
    if (down.timerId) window.clearTimeout(down.timerId);
    if (down.isLong || viewOnly || !hasRealMedia) return;

    const { x, y } = getNormalizedCoords(e.clientX, e.clientY);
    const dx = x - down.x;
    const dy = y - down.y;
    const dist = Math.hypot(dx, dy);
    const durationMs = Math.max(40, Date.now() - down.time);

    if (dist > 0.05) {
      pushGestureFeedback({ kind: 'swipe', x: down.x, y: down.y, endX: x, endY: y });
      if (isAdbActive) {
        onAdbSwipe?.(down.x, down.y, x, y, durationMs);
      } else {
        onSendEvent({
          kind: 'input:swipe',
          startX: down.x,
          startY: down.y,
          endX: x,
          endY: y,
          durationMs,
          gesture: 'swipe',
        });
      }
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
    if (viewOnly || !hasRealMedia) return;
    const { x, y } = getNormalizedCoords(e.clientX, e.clientY);
    pushGestureFeedback({ kind: 'tap', x, y });
    if (isAdbActive) {
      onAdbKey?.('KEYCODE_BACK');
      showToast('Back');
    } else {
      onSendEvent({ kind: 'input:tap', x, y, button: 'right', timestamp: Date.now() });
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (viewOnly || !hasRealMedia) return;
    const { x, y } = getNormalizedCoords(e.clientX, e.clientY);
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const scaleDelta = e.deltaY < 0 ? 0.1 : -0.1;
      setZoomScale((prev) => Math.max(1, Math.min(2, Number((prev + scaleDelta).toFixed(2)))));
      return;
    }
    if (isAdbActive) {
      const dir = e.deltaY > 0 ? -0.18 : 0.18;
      onAdbSwipe?.(x, y, x, Math.max(0.05, Math.min(0.95, y + dir)), 180);
    } else {
      onSendEvent({
        kind: 'input:scroll',
        x,
        y,
        deltaX: Math.round(e.deltaX),
        deltaY: Math.round(e.deltaY),
      });
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      const { x, y } = getNormalizedCoords(e.clientX, e.clientY);
      pushGestureFeedback({ kind: 'drop', x, y });
      await onDropFiles(e.dataTransfer.files);
      showToast(`Sending ${e.dataTransfer.files.length} file(s)`);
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
    if (action === 'rotate') {
      onToggleLandscape();
    }
    onSendEvent({ kind: 'input:key', action });
    showToast(label);
  };

  const modLabel = desktopOs === 'macos' ? 'Cmd' : 'Ctrl';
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
          <div className="text-sm font-medium text-slate-900 dark:text-white truncate">
            {isAdbActive
              ? `${adbDeviceName ?? 'Android Device'} (Native Screen)`
              : remotePeer
              ? remotePeer.deviceName
              : 'Phone Screen Mirror'}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
            {viewOnly
              ? 'View-Only Mode'
              : privacyCurtain
              ? 'Privacy Curtain Active on Phone'
              : isAdbActive
              ? 'Live Android OS Screen & Touch Control'
              : remoteStream
              ? 'Live WebRTC Video Stream'
              : isConnected
              ? `Paired · Waiting for phone screen share (${modLabel}+H Home)`
              : 'Waiting for phone connection'}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            title={whiteboardMode ? 'Exit Whiteboard Draw' : 'Draw / Annotate on Screen'}
            onClick={() => setWhiteboardMode((v) => !v)}
            className={`min-w-[32px] min-h-[32px] flex items-center justify-center rounded-lg border transition-colors focus-visible:outline-2 focus-visible:outline-teal-500 ${
              whiteboardMode
                ? 'bg-teal-600 border-teal-600 text-white'
                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] text-slate-600 dark:text-slate-300 hover:border-teal-500'
            }`}
            aria-label="Toggle Whiteboard Draw"
          >
            <PenTool className="w-3.5 h-3.5" />
          </button>
          {(whiteboardStrokes.length > 0 || whiteboardMode) && onClearWhiteboard && (
            <button
              type="button"
              title="Clear Whiteboard Strokes"
              onClick={() => void onClearWhiteboard()}
              className="min-w-[32px] min-h-[32px] flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] text-slate-600 dark:text-slate-300 hover:border-rose-500 transition-colors focus-visible:outline-2 focus-visible:outline-teal-500"
              aria-label="Clear Whiteboard"
            >
              <Eraser className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            title="Scan Document (High Contrast)"
            onClick={captureDocumentScan}
            className="min-w-[32px] min-h-[32px] flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] text-slate-600 dark:text-slate-300 hover:border-teal-500 transition-colors focus-visible:outline-2 focus-visible:outline-teal-500"
            aria-label="Scan Document"
          >
            <ScanText className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            title="Save Screenshot"
            onClick={captureScreenshot}
            className="min-w-[32px] min-h-[32px] flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] text-slate-600 dark:text-slate-300 hover:border-teal-500 transition-colors focus-visible:outline-2 focus-visible:outline-teal-500"
            aria-label="Save Screenshot"
          >
            <Camera className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            title={isPipActive ? 'Exit Floating Window' : 'Floating Picture-in-Picture Window'}
            onClick={() => void togglePictureInPicture()}
            className={`min-w-[32px] min-h-[32px] flex items-center justify-center rounded-lg border transition-colors focus-visible:outline-2 focus-visible:outline-teal-500 ${
              isPipActive
                ? 'bg-teal-600 border-teal-600 text-white'
                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] text-slate-600 dark:text-slate-300 hover:border-teal-500'
            }`}
            aria-label="Floating Picture in Picture"
          >
            <PictureInPicture2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            title={isRecording ? 'Stop Recording' : 'Record Screen'}
            onClick={toggleRecording}
            className={`min-w-[32px] min-h-[32px] flex items-center justify-center rounded-lg border text-xs transition-colors focus-visible:outline-2 focus-visible:outline-teal-500 ${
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
            title={`Zoom (${zoomScale}x)`}
            onClick={() => setZoomScale((z) => (z === 1 ? 1.5 : z === 1.5 ? 2 : 1))}
            className={`min-w-[32px] min-h-[32px] flex items-center justify-center rounded-lg border transition-colors focus-visible:outline-2 focus-visible:outline-teal-500 ${
              zoomScale > 1
                ? 'bg-teal-600 border-teal-600 text-white'
                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] text-slate-600 dark:text-slate-300 hover:border-teal-500'
            }`}
            aria-label="Cycle Zoom"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            title={mirrorFlip ? 'Unflip Camera (Normal)' : 'Mirror Flip Camera'}
            onClick={() => setMirrorFlip((v) => !v)}
            className={`min-w-[32px] min-h-[32px] flex items-center justify-center rounded-lg border transition-colors focus-visible:outline-2 focus-visible:outline-teal-500 ${
              mirrorFlip
                ? 'bg-teal-600 border-teal-600 text-white'
                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] text-slate-600 dark:text-slate-300 hover:border-teal-500'
            }`}
            aria-label="Toggle Mirror Flip"
          >
            <FlipHorizontal2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            title={`Camera Filter: ${filterLabels[cameraFilter]}`}
            onClick={() => {
              cycleCameraFilter();
              const order: (typeof cameraFilter)[] = ['normal', 'lowlight', 'crisp', 'warm', 'bw'];
              const next = order[(order.indexOf(cameraFilter) + 1) % order.length];
              showToast(`Filter: ${filterLabels[next]}`);
            }}
            className={`min-w-[32px] min-h-[32px] flex items-center justify-center rounded-lg border transition-colors focus-visible:outline-2 focus-visible:outline-teal-500 ${
              cameraFilter !== 'normal'
                ? 'bg-teal-600 border-teal-600 text-white'
                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] text-slate-600 dark:text-slate-300 hover:border-teal-500'
            }`}
            aria-label="Cycle Camera Filter"
          >
            <Sparkles className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            title={showGrid ? 'Hide Framing Grid' : 'Show Rule-of-Thirds Grid'}
            onClick={() => setShowGrid((v) => !v)}
            className={`min-w-[32px] min-h-[32px] flex items-center justify-center rounded-lg border transition-colors focus-visible:outline-2 focus-visible:outline-teal-500 ${
              showGrid
                ? 'bg-teal-600 border-teal-600 text-white'
                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] text-slate-600 dark:text-slate-300 hover:border-teal-500'
            }`}
            aria-label="Toggle Framing Grid"
          >
            <Grid3x3 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
            onClick={toggleFullscreen}
            className="min-w-[32px] min-h-[32px] flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] text-slate-600 dark:text-slate-300 hover:border-teal-500 transition-colors focus-visible:outline-2 focus-visible:outline-teal-500"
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

      {whiteboardMode && (
        <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] text-xs">
          <span className="font-medium text-slate-600 dark:text-slate-300">Ink:</span>
          {WHITEBOARD_COLORS.map((color) => (
            <button
              key={color}
              type="button"
              onClick={() => setInkColor(color)}
              className={`w-5 h-5 rounded-full border-2 transition-transform ${
                inkColor === color ? 'border-slate-900 dark:border-white scale-110' : 'border-transparent'
              }`}
              style={{ backgroundColor: color }}
              aria-label={`Ink Color ${color}`}
            />
          ))}
          {onClearWhiteboard && (
            <button
              type="button"
              onClick={() => void onClearWhiteboard()}
              className="ml-2 text-xs text-rose-600 dark:text-rose-400 hover:underline font-medium"
            >
              Clear
            </button>
          )}
        </div>
      )}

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
              title="Screen Power"
              onClick={() => triggerHardwareAction('power', 'Power')}
              className="absolute -right-1.5 top-32 w-1 h-14 bg-slate-600 hover:bg-teal-500 rounded-r cursor-pointer transition-colors"
            />
          </>
        )}

        {/* Focusable Real Screen Surface */}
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
            isFocused && hasRealMedia ? 'ring-2 ring-teal-500/60' : ''
          }`}
        >
          {viewOnly && hasRealMedia && (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 z-30 px-2.5 py-1 rounded-lg bg-black/70 text-[11px] text-amber-300 flex items-center gap-1">
              <Eye className="w-3 h-3" />
              View Only
            </div>
          )}

          {/* Priority 1: Native Android Screen Stream (H.264 WebCodecs or JPEG) */}
          {adbMediaStream ? (
            <div className="w-full h-full bg-black overflow-hidden">
              <video
                ref={adbVideoRef}
                autoPlay
                playsInline
                muted
                style={
                  zoomScale !== 1
                    ? { transform: `scale(${zoomScale})`, transformOrigin: 'center center' }
                    : undefined
                }
                className="w-full h-full object-contain bg-black pointer-events-none select-none transition-transform duration-100"
              />
            </div>
          ) : adbFrameUrl ? (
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
            /* Priority 2: WebRTC Live Video Stream */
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
                  mediaTransform || filterCssMap[cameraFilter]
                    ? {
                        transform: mediaTransform,
                        transformOrigin: 'center center',
                        filter: filterCssMap[cameraFilter],
                      }
                    : undefined
                }
                className="w-full h-full object-contain bg-black pointer-events-none transition-transform duration-100"
              />
              {showGrid && (
                <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3 opacity-45">
                  <div className="border-r border-b border-white/60" />
                  <div className="border-r border-b border-white/60" />
                  <div className="border-b border-white/60" />
                  <div className="border-r border-b border-white/60" />
                  <div className="border-r border-b border-white/60" />
                  <div className="border-b border-white/60" />
                  <div className="border-r border-white/60" />
                  <div className="border-r border-white/60" />
                  <div />
                </div>
              )}
              {!videoReady && remoteFallbackFrameUrl ? (
                <img
                  ref={adbImgRef}
                  src={remoteFallbackFrameUrl}
                  alt="Encrypted WebSocket Fallback Mirror"
                  draggable={false}
                  className="absolute inset-0 w-full h-full object-contain bg-black pointer-events-none select-none"
                />
              ) : !videoReady ? (
                <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-950/90 text-center p-6">
                  <MonitorSmartphone className="w-7 h-7 text-teal-400 mb-2" />
                  <p className="text-xs font-medium text-white">Negotiating live video frames...</p>
                  <p className="text-[11px] text-slate-400 mt-1">
                    End-to-end encrypted WebRTC stream
                  </p>
                </div>
              ) : null}
            </div>
          ) : remoteFallbackFrameUrl ? (
            /* Priority 3: Encrypted WebSocket Media Relay Fallback (5G / Symmetric NAT without TURN) */
            <div className="relative w-full h-full bg-black overflow-hidden">
              <img
                ref={adbImgRef}
                src={remoteFallbackFrameUrl}
                alt="Encrypted WebSocket Relay Mirror"
                draggable={false}
                style={
                  zoomScale !== 1
                    ? { transform: `scale(${zoomScale})`, transformOrigin: 'center center' }
                    : undefined
                }
                className="w-full h-full object-contain bg-black pointer-events-none select-none transition-transform duration-100"
              />
              <div className="absolute bottom-2.5 left-1/2 -translate-x-1/2 px-2 py-0.5 rounded bg-black/75 text-[10px] text-teal-300 pointer-events-none">
                E2EE WebSocket Relay Active
              </div>
            </div>
          ) : (
            /* Honest Waiting Stage (No simulated fake phone OS) */
            <div className="flex-1 flex flex-col items-center justify-center p-6 text-center bg-gradient-to-b from-[#0E1719] via-[#111C20] to-[#0A1012] gap-5">
              {activeCall && (
                <button
                  type="button"
                  onClick={() => onOpenCallsView?.()}
                  className="w-full px-3 py-2 rounded-xl bg-teal-600 text-white text-xs flex items-center justify-between"
                >
                  <span className="font-medium truncate flex items-center gap-1.5">
                    <Phone className="w-3.5 h-3.5" />
                    {activeCall.status === 'ringing' ? 'Incoming: ' : 'On Call: '}
                    {activeCall.callerName}
                  </span>
                  <span className="font-mono text-[10px]">Open</span>
                </button>
              )}

              <div className="w-12 h-12 rounded-2xl bg-teal-500/15 text-teal-400 flex items-center justify-center">
                <MonitorSmartphone className="w-6 h-6" />
              </div>

              <div className="space-y-1.5">
                <p className="text-sm font-semibold text-white">
                  {isConnected
                    ? `${remotePeer?.deviceName ?? 'Phone'} Paired`
                    : 'Waiting for Live Screen Stream'}
                </p>
                <p className="text-xs text-slate-400 leading-relaxed max-w-[230px]">
                  {isConnected
                    ? 'Request screen share on your phone, or connect native Android for full touch control.'
                    : 'Scan the QR code on your phone or connect over native Android / Bluetooth bridge.'}
                </p>
              </div>

              <div className="w-full space-y-2">
                {isConnected && (
                  <button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onPointerUp={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      onRequestMobileMirror?.('screen');
                      showToast('Requested screen share on phone');
                    }}
                    className="w-full py-2.5 px-4 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors focus-visible:outline-2 focus-visible:outline-teal-400"
                  >
                    <MonitorSmartphone className="w-4 h-4" />
                    Request Live Screen Share
                  </button>
                )}

                {onOpenSmartView && (
                  <button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onPointerUp={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenSmartView();
                    }}
                    className="w-full py-2 px-3 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors focus-visible:outline-2 focus-visible:outline-teal-400"
                  >
                    <Cast className="w-3.5 h-3.5 text-teal-400" />
                    {smartViewLabel || 'Connect via Smart View / Wireless Display'}
                  </button>
                )}

                {onConnectBluetooth && (
                  <button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onPointerUp={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      onConnectBluetooth();
                    }}
                    className="w-full py-2 px-3 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors focus-visible:outline-2 focus-visible:outline-teal-400"
                  >
                    <Bluetooth className="w-3.5 h-3.5 text-teal-400" />
                    {bluetoothDeviceName
                      ? `Bluetooth: ${bluetoothDeviceName}`
                      : 'Bluetooth Handshake & PAN'}
                  </button>
                )}

                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onPointerUp={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenAdbSetup?.();
                  }}
                  className="w-full py-2 px-3 rounded-xl bg-white/5 hover:bg-white/10 text-slate-300 text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors focus-visible:outline-2 focus-visible:outline-teal-400"
                >
                  <Usb className="w-3.5 h-3.5 text-teal-400" />
                  Native Android Bridge Setup
                </button>
              </div>

              <p className="text-[11px] text-slate-500">
                Drop any file onto this frame to transfer directly.
              </p>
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
                    <circle cx={last.x * 100} cy={last.y * 100} r="1.8" fill="#FBBF24" opacity="0.95" />
                  )}
                </g>
              );
            })}
            {[...whiteboardStrokes, ...(activeDrawStroke ? [activeDrawStroke] : [])].map((stroke) => (
              <polyline
                key={stroke.id}
                fill="none"
                stroke={stroke.color}
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
                points={stroke.points.map((p) => `${p.x * 100},${p.y * 100}`).join(' ')}
                opacity="0.92"
              />
            ))}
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
              <p className="text-xs text-teal-100 mt-1">Device-to-device · AES-256-GCM</p>
            </div>
          )}
        </div>
      </div>

      {/* Hardware Controls */}
      <div className="flex flex-wrap items-center justify-center gap-1.5 text-xs">
        <button
          type="button"
          onClick={() => triggerHardwareAction('back', 'Back')}
          className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 transition-colors whitespace-nowrap"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back
        </button>
        <button
          type="button"
          onClick={() => triggerHardwareAction('home', 'Home')}
          className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 transition-colors whitespace-nowrap"
        >
          <Circle className="w-3 h-3" />
          Home
        </button>
        <button
          type="button"
          onClick={() => triggerHardwareAction('recents', 'Recents')}
          className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 transition-colors whitespace-nowrap"
        >
          <Square className="w-3 h-3" />
          Recents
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
          className="min-w-[32px] min-h-[32px] flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
          aria-label="Volume Down"
        >
          <Volume1 className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => triggerHardwareAction('vol-up', 'Volume +')}
          className="min-w-[32px] min-h-[32px] flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
          aria-label="Volume Up"
        >
          <Volume2 className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
