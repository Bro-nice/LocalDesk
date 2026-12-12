import React, { useEffect, useState } from 'react';
import { ExternalLink, MonitorSmartphone, Settings, ShieldAlert } from 'lucide-react';
import {
  DeviceOsKind,
  getDeviceScreenShareSettings,
  launchDeviceSettingsUri,
  queryDisplayCapturePermission,
} from '../lib/deviceSettings';

interface ShareScreenSettingProps {
  os: DeviceOsKind;
  isSharingActive: boolean;
  onToggleShare: (nextEnabled: boolean) => void | Promise<void>;
  adbConnected?: boolean;
  onOpenAdbSettings?: (target: 'cast' | 'display' | 'dev_options' | 'privacy' | 'apps') => Promise<boolean>;
  compact?: boolean;
}

export const ShareScreenSetting: React.FC<ShareScreenSettingProps> = ({
  os,
  isSharingActive,
  onToggleShare,
  adbConnected = false,
  onOpenAdbSettings,
  compact = false,
}) => {
  const [permState, setPermState] = useState<'granted' | 'denied' | 'prompt' | 'unsupported'>('prompt');
  const [showSettingsGuide, setShowSettingsGuide] = useState(false);
  const [launchNotice, setLaunchNotice] = useState<string | null>(null);

  const info = getDeviceScreenShareSettings(os);

  useEffect(() => {
    void queryDisplayCapturePermission().then(setPermState);
  }, [os, isSharingActive]);

  const handleOpenDeviceSettings = (uri: string | null) => {
    const launched = launchDeviceSettingsUri(uri);
    setShowSettingsGuide(true);
    if (launched) {
      setLaunchNotice(
        `Opened ${info.osLabel} Settings prompt. If your browser blocked the shortcut, follow the path below.`
      );
    } else {
      setLaunchNotice(`Follow the ${info.osLabel} Settings path below to enable Share Screen.`);
    }
  };

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
            <MonitorSmartphone className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400 shrink-0" />
            <span>Share Screen Toggle</span>
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            {permState === 'denied' ? (
              <span className="text-amber-600 dark:text-amber-400 font-medium">
                Blocked in {info.osLabel} settings · Tap below to enable
              </span>
            ) : isSharingActive ? (
              <span className="text-teal-600 dark:text-teal-400 font-medium">
                On · Sharing live screen
              </span>
            ) : (
              <span>Turn ON to share screen, or open {info.osLabel} settings</span>
            )}
          </div>
        </div>

        {/* Accessible ON / OFF Switch (always interactive) */}
        <button
          type="button"
          role="switch"
          aria-checked={isSharingActive}
          aria-label="Toggle Share Screen"
          onClick={() => {
            if (permState === 'denied' && !isSharingActive) {
              handleOpenDeviceSettings(info.primaryUrl);
              return;
            }
            void onToggleShare(!isSharingActive);
          }}
          className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 ${
            isSharingActive
              ? 'bg-teal-600'
              : permState === 'denied'
              ? 'bg-amber-500/80'
              : 'bg-slate-300 dark:bg-slate-700'
          }`}
        >
          <span
            className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-xs transition-transform ${
              isSharingActive ? 'translate-x-6' : 'translate-x-1'
            }`}
          />
        </button>
      </div>

      {/* Direct Open Device Settings Actions */}
      <div className={`flex flex-wrap items-center gap-2 ${compact ? '' : 'pt-0.5'}`}>
        <button
          type="button"
          onClick={() => handleOpenDeviceSettings(info.primaryUrl)}
          className="min-h-[38px] px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-teal-500 text-xs font-medium text-slate-700 dark:text-slate-200 flex items-center gap-1.5 whitespace-nowrap"
        >
          <Settings className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
          Open {info.osLabel} Settings
          <ExternalLink className="w-3 h-3 opacity-70" />
        </button>

        {info.secondaryUrl && (
          <button
            type="button"
            onClick={() => handleOpenDeviceSettings(info.secondaryUrl ?? null)}
            className="min-h-[38px] px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-teal-500 text-[11px] font-medium text-slate-600 dark:text-slate-300 whitespace-nowrap"
          >
            {info.secondaryButtonLabel}
          </button>
        )}

        {adbConnected && onOpenAdbSettings && (
          <>
            <button
              type="button"
              onClick={() => void onOpenAdbSettings('cast')}
              className="min-h-[38px] px-2.5 py-1.5 rounded-xl bg-teal-600/10 border border-teal-500/30 text-teal-700 dark:text-teal-300 text-[11px] font-medium whitespace-nowrap"
            >
              Open Phone Cast Settings
            </button>
            <button
              type="button"
              onClick={() => void onOpenAdbSettings('dev_options')}
              className="min-h-[38px] px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-[11px] font-medium whitespace-nowrap"
            >
              Phone Dev Options
            </button>
          </>
        )}
      </div>

      {(showSettingsGuide || permState === 'denied') && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 p-3 space-y-1.5 text-[11px]">
          <div className="flex items-start justify-between gap-2">
            <div className="font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
              <ShieldAlert className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400 shrink-0" />
              <span>{info.settingPath}</span>
            </div>
            <button
              type="button"
              onClick={() => setShowSettingsGuide(false)}
              className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
            >
              Hide
            </button>
          </div>
          {launchNotice && (
            <p className="text-teal-700 dark:text-teal-300">{launchNotice}</p>
          )}
          <ol className="list-decimal list-inside space-y-0.5 text-slate-600 dark:text-slate-300 leading-relaxed">
            {info.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
};
