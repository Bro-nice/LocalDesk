import React, { useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Share,
  Smartphone,
  X,
} from 'lucide-react';
import { DeviceOsKind } from '../lib/deviceSettings';

interface InstallAppModalProps {
  open: boolean;
  onClose: () => void;
  downloadUrl: string;
  os: DeviceOsKind;
  isInstallable: boolean;
  isInstalled: boolean;
  installing?: boolean;
  onTriggerInstall: () => Promise<'accepted' | 'dismissed' | 'manual'>;
}

function getDeviceLabel(os: DeviceOsKind): string {
  switch (os) {
    case 'android':
      return 'Android';
    case 'ios':
      return 'iPhone / iPad';
    case 'macos':
      return 'Mac';
    case 'windows':
      return 'Windows';
    case 'linux':
      return 'Linux';
    default:
      return 'this device';
  }
}

export const InstallAppModal: React.FC<InstallAppModalProps> = ({
  open,
  onClose,
  downloadUrl,
  os,
  isInstallable,
  isInstalled,
  installing = false,
  onTriggerInstall,
}) => {
  const [copied, setCopied] = useState(false);
  const [showManualHint, setShowManualHint] = useState(false);
  const [installDone, setInstallDone] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const isInIframe =
    typeof window !== 'undefined' && window.self !== window.top;
  const deviceLabel = getDeviceLabel(os);

  // Build universal mobile QR link so scanning on any phone opens mobile installer directly
  const mobileQrUrl = (() => {
    try {
      const u = new URL(downloadUrl);
      u.searchParams.set('autoinstall', '1');
      if (!u.searchParams.has('mode')) {
        u.searchParams.set('mode', 'mobile');
      }
      return u.toString();
    } catch {
      return downloadUrl;
    }
  })();

  const desktopInstallUrl = (() => {
    try {
      const u = new URL(downloadUrl);
      u.searchParams.set('autoinstall', '1');
      return u.toString();
    } catch {
      return downloadUrl;
    }
  })();

  const handleInstallClick = async () => {
    const result = await onTriggerInstall();
    if (result === 'accepted') {
      setInstallDone(true);
      setShowManualHint(false);
    } else if (result === 'manual') {
      setShowManualHint(true);
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(desktopInstallUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore clipboard restriction
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Install LocalDesk"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] text-slate-900 dark:text-slate-100 p-6 space-y-5 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3.5">
            <img
              src="/pwa-192x192.png"
              alt="LocalDesk Icon"
              className="w-14 h-14 rounded-2xl border border-slate-200/70 dark:border-slate-700 shrink-0"
            />
            <div>
              <h2 className="font-display text-lg font-semibold leading-tight">
                Install LocalDesk
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Ready for {deviceLabel} — zero manual file downloads
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
            aria-label="Close Install Dialog"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Universal Single-Action Installer */}
        {isInstalled || installDone ? (
          <div className="rounded-xl border border-teal-500/40 bg-teal-500/10 p-3.5 text-xs text-teal-800 dark:text-teal-200 flex items-center gap-2.5">
            <Check className="w-4 h-4 shrink-0 text-teal-600 dark:text-teal-400" />
            <span>
              LocalDesk is installed on {deviceLabel} with its own app icon.
            </span>
          </div>
        ) : os === 'ios' ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 p-4 space-y-2.5 text-xs">
            <div className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
              <Share className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
              2-Tap Install on iPhone / iPad
            </div>
            {isInIframe && (
              <a
                href={desktopInstallUrl}
                target="_blank"
                rel="noreferrer"
                className="w-full min-h-[44px] px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold flex items-center justify-center gap-2"
              >
                <ExternalLink className="w-4 h-4" />
                Open in Safari to Install
              </a>
            )}
            <ol className="list-decimal list-inside space-y-1 text-slate-600 dark:text-slate-300 leading-relaxed">
              <li>
                Tap <strong>Share</strong> at the bottom of Safari.
              </li>
              <li>
                Tap <strong>Add to Home Screen</strong>.
              </li>
            </ol>
          </div>
        ) : (
          <div className="space-y-2.5">
            {isInIframe ? (
              <>
                <a
                  href={desktopInstallUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="w-full min-h-[48px] px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-sm font-semibold flex items-center justify-center gap-2"
                >
                  <Download className="w-4 h-4" />
                  One-Tap Install LocalDesk
                </a>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 text-center">
                  Opens a clean browser tab and launches the {deviceLabel} installer automatically.
                </p>
              </>
            ) : (
              <button
                type="button"
                disabled={installing}
                onClick={handleInstallClick}
                className="w-full min-h-[48px] px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 disabled:opacity-70 text-white text-sm font-semibold flex items-center justify-center gap-2"
              >
                <Download className="w-4 h-4" />
                {installing
                  ? 'Opening Installer...'
                  : isInstallable
                  ? `Install on ${deviceLabel}`
                  : `Add LocalDesk to ${deviceLabel}`}
              </button>
            )}

            {showManualHint && !isInIframe && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 p-3 text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                {os === 'android' ? (
                  <p>
                    Tap the browser <strong>⋮ Menu</strong> (top right) →{' '}
                    <strong>Install app</strong> or <strong>Add to Home screen</strong>.
                  </p>
                ) : os === 'macos' ? (
                  <p>
                    Click the <strong>Install</strong> icon in Chrome/Edge address bar, or in Safari choose{' '}
                    <strong>File → Add to Dock</strong>.
                  </p>
                ) : (
                  <p>
                    Click the <strong>Install</strong> icon on the right side of your address bar, or open{' '}
                    <strong>Menu → Install LocalDesk</strong>.
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        {/* Instant Install on Another Device via QR */}
        <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-semibold flex items-center gap-1.5 text-slate-800 dark:text-slate-200">
              <Smartphone className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
              Scan with Phone to Install
            </span>
            <button
              type="button"
              onClick={handleCopy}
              className="text-teal-600 dark:text-teal-400 hover:underline font-medium flex items-center gap-1"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  Copy Link
                </>
              )}
            </button>
          </div>

          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-white border border-slate-200 shrink-0">
              <QRCodeSVG value={mobileQrUrl} size={76} level="M" />
            </div>
            <div className="min-w-0 flex-1 space-y-1">
              <div className="px-2.5 py-2 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 font-mono text-[11px] text-slate-700 dark:text-slate-300 break-all select-all">
                {mobileQrUrl}
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Scan with your phone camera—works on Android, iPhone, Windows, and Mac with no extra files.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
