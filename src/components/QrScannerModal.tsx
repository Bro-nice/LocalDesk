import React, { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { Camera, QrCode, Upload, X } from 'lucide-react';

interface BarcodeDetectorLike {
  detect: (source: ImageBitmapSource) => Promise<Array<{ rawValue?: string }>>;
}

interface QrScannerModalProps {
  open: boolean;
  title: string;
  subtitle: string;
  preferredFacing?: 'environment' | 'user';
  secondaryActionLabel?: string;
  onSecondaryAction?: () => void;
  onClose: () => void;
  onScan: (payload: string) => void | Promise<void>;
}

export const QrScannerModal: React.FC<QrScannerModalProps> = ({
  open,
  title,
  subtitle,
  preferredFacing = 'environment',
  secondaryActionLabel,
  onSecondaryAction,
  onClose,
  onScan,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const handledRef = useRef<boolean>(false);
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string>('Starting camera...');
  const [facing, setFacing] = useState<'environment' | 'user'>(preferredFacing);

  useEffect(() => {
    setFacing(preferredFacing);
  }, [preferredFacing, open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    handledRef.current = false;
    setError(null);
    setStatus('Starting camera...');

    let cancelled = false;
    let rafTimer: number | null = null;

    const stopStream = () => {
      if (rafTimer !== null) {
        window.clearTimeout(rafTimer);
        rafTimer = null;
      }
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };

    const startCamera = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setError('Camera access is not available in this browser. Upload a QR screenshot instead.');
        return;
      }

      try {
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: facing },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
            audio: false,
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({
            video: true,
            audio: false,
          });
        }

        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = stream;
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play().catch(() => {});
        }
        setStatus('Point camera at QR code');

        const DetectorCtor = (
          window as unknown as {
            BarcodeDetector?: new (opts?: { formats?: string[] }) => BarcodeDetectorLike;
          }
        ).BarcodeDetector;
        const detector = DetectorCtor ? new DetectorCtor({ formats: ['qr_code'] }) : null;

        const scanFrame = async () => {
          if (cancelled || handledRef.current) return;
          const vid = videoRef.current;
          const canvas = canvasRef.current;
          if (vid && vid.readyState >= 2 && vid.videoWidth > 0 && vid.videoHeight > 0) {
            if (detector) {
              try {
                const hits = await detector.detect(vid);
                const val = hits.find((h) => h.rawValue)?.rawValue;
                if (val && !handledRef.current) {
                  handledRef.current = true;
                  stopStream();
                  await onScanRef.current(val);
                  return;
                }
              } catch {
                // Fall back to jsQR below
              }
            }

            if (canvas) {
              const targetW = Math.min(720, vid.videoWidth);
              const scale = targetW / vid.videoWidth;
              const targetH = Math.max(1, Math.round(vid.videoHeight * scale));
              if (canvas.width !== targetW || canvas.height !== targetH) {
                canvas.width = targetW;
                canvas.height = targetH;
              }
              const ctx = canvas.getContext('2d', { willReadFrequently: true });
              if (ctx) {
                ctx.drawImage(vid, 0, 0, targetW, targetH);
                const imgData = ctx.getImageData(0, 0, targetW, targetH);
                const decoded = jsQR(imgData.data, targetW, targetH, {
                  inversionAttempts: 'attemptBoth',
                });
                if (decoded?.data && !handledRef.current) {
                  handledRef.current = true;
                  stopStream();
                  await onScanRef.current(decoded.data);
                  return;
                }
              }
            }
          }
          rafTimer = window.setTimeout(scanFrame, 140);
        };

        rafTimer = window.setTimeout(scanFrame, 180);
      } catch (err) {
        setError(
          err instanceof Error
            ? `${err.message}. Allow camera access or upload a QR image below.`
            : 'Camera access was denied. Upload a QR image below.'
        );
      }
    };

    void startCamera();

    return () => {
      cancelled = true;
      stopStream();
    };
  }, [facing, open]);

  const handleImageUpload = async (file: File) => {
    try {
      const bitmap = await createImageBitmap(file);
      const canvas = canvasRef.current || document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(bitmap, 0, 0);
      const imgData = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
      const decoded = jsQR(imgData.data, bitmap.width, bitmap.height, {
        inversionAttempts: 'attemptBoth',
      });
      if (decoded?.data) {
        handledRef.current = true;
        await onScanRef.current(decoded.data);
      } else {
        setError('No QR code found in that image. Try a clearer photo.');
      }
    } catch {
      setError('Could not read the selected image.');
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] p-5 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <QrCode className="w-5 h-5 text-teal-600 dark:text-teal-400 shrink-0" />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                {title}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{subtitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 shrink-0"
            aria-label="Close QR Scanner"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="relative rounded-xl overflow-hidden bg-black aspect-[4/3] border border-slate-200 dark:border-slate-800 flex items-center justify-center">
          <video
            ref={videoRef}
            autoPlay
            muted
            playsInline
            className="w-full h-full object-cover"
          />
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="w-44 h-44 rounded-2xl border-2 border-teal-400/90 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]" />
          </div>
          <canvas ref={canvasRef} className="hidden" />
        </div>

        {error ? (
          <p className="text-xs text-amber-700 dark:text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-xl px-3 py-2">
            {error}
          </p>
        ) : (
          <p className="text-xs text-slate-500 dark:text-slate-400 text-center">{status}</p>
        )}

        <div className="grid grid-cols-2 gap-2.5 text-xs">
          <button
            type="button"
            onClick={() => setFacing((f) => (f === 'environment' ? 'user' : 'environment'))}
            className="min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-teal-500 font-medium flex items-center justify-center gap-1.5 whitespace-nowrap"
          >
            <Camera className="w-4 h-4 text-teal-600 dark:text-teal-400" />
            Switch Camera
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-teal-500 font-medium flex items-center justify-center gap-1.5 whitespace-nowrap"
          >
            <Upload className="w-4 h-4 text-teal-600 dark:text-teal-400" />
            Upload QR Image
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleImageUpload(f);
              e.target.value = '';
            }}
          />
        </div>

        {secondaryActionLabel && onSecondaryAction && (
          <button
            type="button"
            onClick={onSecondaryAction}
            className="w-full min-h-[40px] py-2 px-3 rounded-xl text-xs font-medium text-teal-600 dark:text-teal-400 hover:bg-teal-500/10 transition-colors"
          >
            {secondaryActionLabel}
          </button>
        )}
      </div>
    </div>
  );
};
