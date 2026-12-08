import React, { useState } from 'react';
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

  if (!open) return null;

  const isInIframe =
    typeof window !== 'undefined' && window.self !== window.top;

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
      await navigator.clipboard.writeText(downloadUrl);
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
      aria-label="Download LocalDesk App"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] text-slate-900 dark:text-slate-100 p-6 space-y-5 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3.5">
            <img
              src="/pwa-192x192.png"
              alt="LocalDesk App Icon"
              className="w-14 h-14 rounded-2xl border border-slate-200/70 dark:border-slate-700 shrink-0"
            />
            <div>
              <h2 className="font-display text-lg font-semibold leading-tight">
                Install LocalDesk App
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Adds LocalDesk to your apps with its own icon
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

        {/* Primary 1-click install */}
        {isInstalled || installDone ? (
          <div className="rounded-xl border border-teal-500/40 bg-teal-500/10 p-3.5 text-xs text-teal-800 dark:text-teal-200 flex items-center gap-2.5">
            <Check className="w-4 h-4 shrink-0 text-teal-600 dark:text-teal-400" />
            <span>
              LocalDesk is installed on this device with its own app icon.
            </span>
          </div>
        ) : os === 'ios' ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 p-4 space-y-2 text-xs">
            <div className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
              <Share className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
              Install on iPhone / iPad
            </div>
            <ol className="list-decimal list-inside space-y-1 text-slate-600 dark:text-slate-300 leading-relaxed">
              <li>
                Open this link in <strong>Safari</strong>.
              </li>
              <li>
                Tap <strong>Share</strong>, then tap <strong>Add to Home Screen</strong>.
              </li>
            </ol>
          </div>
        ) : (
          <div className="space-y-2.5">
            {isInIframe ? (
              <a
                href={downloadUrl}
                target="_blank"
                rel="noreferrer"
                className="w-full min-h-[48px] px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-sm font-semibold flex items-center justify-center gap-2"
              >
                <ExternalLink className="w-4 h-4" />
                Open Installer in New Tab
              </a>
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
                  ? 'Install LocalDesk Now'
                  : 'Install LocalDesk App'}
              </button>
            )}

            {(showManualHint || isInIframe) && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 p-3 text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                {isInIframe && (
                  <p className="mb-1 text-slate-500 dark:text-slate-400">
                    Apps cannot install from inside a preview frame—tap above to open in a normal browser tab.
                  </p>
                )}
                {os === 'android' && (
                  <p>
                    In <strong>Chrome / Edge</strong>: tap the <strong>⋮ Menu</strong> (top right) →{' '}
                    <strong>Install app</strong> (or <strong>Add to Home screen</strong>).
                  </p>
                )}
                {(os === 'windows' || os === 'linux') && (
                  <p>
                    In <strong>Chrome / Edge</strong>: click the <strong>Install</strong> icon in the
                    address bar (or <strong>Menu → Apps → Install LocalDesk</strong>).
                  </p>
                )}
                {os === 'macos' && (
                  <p>
                    In <strong>Chrome / Edge</strong> click Install in the address bar, or in{' '}
                    <strong>Safari</strong> click <strong>File → Add to Dock</strong>.
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        {/* Direct Install Link + QR */}
        <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-semibold flex items-center gap-1.5 text-slate-800 dark:text-slate-200">
              <Smartphone className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
              Direct Install Link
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
              <QRCodeSVG value={downloadUrl} size={72} level="M" />
            </div>
            <div className="min-w-0 flex-1 space-y-1">
              <div className="px-2.5 py-2 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 font-mono text-[11px] text-slate-700 dark:text-slate-300 break-all select-all">
                {downloadUrl}
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Open or scan on any phone or laptop to install LocalDesk.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
