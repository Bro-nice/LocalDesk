import React, { useEffect } from 'react';
import { ShieldAlert, ShieldCheck, X } from 'lucide-react';

interface ScamWarningModalProps {
  open: boolean;
  peerName?: string;
  fingerprint?: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

export const ScamWarningModal: React.FC<ScamWarningModalProps> = ({
  open,
  peerName,
  fingerprint,
  onCancel,
  onConfirm,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onCancel]);

  if (!open) return null;

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-label="Screen Share Scam Protection Warning"
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
    >
      <div className="w-full max-w-md rounded-2xl border border-amber-500/40 bg-white dark:bg-[#12191C] text-slate-900 dark:text-slate-100 p-6 space-y-4 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
              <ShieldAlert className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-display text-base font-semibold">
                Protect Yourself from Scammers
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Safety check before sharing your screen
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
            aria-label="Cancel Screen Share"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-950 dark:text-amber-100 space-y-2 leading-relaxed">
          <p className="font-semibold">
            Everything on your screen — including passwords, bank apps, messages, and OTP codes — will be visible to the connected device.
          </p>
          <ul className="list-disc list-inside space-y-1 opacity-90">
            <li>
              Never share your screen or pairing code with strangers, phone callers, or &ldquo;tech / bank support&rdquo;.
            </li>
            <li>
              Legitimate banks, police, and customer service will never ask you to install remote control apps or share your screen.
            </li>
          </ul>
        </div>

        {peerName && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 p-3 text-xs flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <ShieldCheck className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
              <span className="truncate">
                Sharing to: <strong className="text-slate-900 dark:text-white">{peerName}</strong>
              </span>
            </div>
            {fingerprint && (
              <span className="font-mono text-[11px] text-teal-700 dark:text-teal-400 tabular-nums shrink-0">
                {fingerprint}
              </span>
            )}
          </div>
        )}

        <div className="grid grid-cols-2 gap-2.5 pt-1">
          <button
            type="button"
            onClick={onCancel}
            className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="min-h-[44px] px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold"
          >
            I Trust This Device
          </button>
        </div>
      </div>
    </div>
  );
};
