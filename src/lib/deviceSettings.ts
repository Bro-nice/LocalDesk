export type DeviceOsKind = 'android' | 'ios' | 'macos' | 'windows' | 'linux';

export interface DeviceSettingsInfo {
  os: DeviceOsKind;
  osLabel: string;
  primaryUrl: string | null;
  secondaryUrl?: string | null;
  primaryButtonLabel: string;
  secondaryButtonLabel?: string;
  settingPath: string;
  steps: string[];
}

export function detectClientOs(): DeviceOsKind {
  if (typeof navigator === 'undefined') return 'windows';
  const ua = navigator.userAgent.toLowerCase();
  if (/iphone|ipad|ipod/.test(ua)) return 'ios';
  if (/android/.test(ua)) return 'android';
  if (ua.includes('mac')) return 'macos';
  if (ua.includes('linux')) return 'linux';
  return 'windows';
}

export function getDeviceScreenShareSettings(os: DeviceOsKind): DeviceSettingsInfo {
  switch (os) {
    case 'macos':
      return {
        os,
        osLabel: 'macOS',
        primaryUrl: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
        secondaryUrl: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
        primaryButtonLabel: 'Open Screen Recording Settings',
        secondaryButtonLabel: 'Open Accessibility Settings',
        settingPath: 'System Settings → Privacy & Security → Screen & System Audio Recording',
        steps: [
          'Open Privacy & Security → Screen & System Audio Recording.',
          'Turn ON the toggle next to your browser or LocalDesk app.',
          'If prompted, quit & reopen once to apply the permission.',
        ],
      };
    case 'windows':
      return {
        os,
        osLabel: 'Windows',
        primaryUrl: 'ms-settings:privacy-graphics-capture-programmatic',
        secondaryUrl: 'ms-settings:privacy',
        primaryButtonLabel: 'Open Windows Capture Settings',
        secondaryButtonLabel: 'Open Privacy Settings',
        settingPath: 'Settings → Privacy & security → Graphics / Screen capture',
        steps: [
          'Open Windows Settings → Privacy & security.',
          'Allow Screen Capture / Borderless Screen Capture for your browser.',
          'Return to LocalDesk and switch Share Screen back ON.',
        ],
      };
    case 'android':
      return {
        os,
        osLabel: 'Android',
        primaryUrl: 'intent:#Intent;action=android.settings.CAST_SETTINGS;end',
        secondaryUrl: 'intent:#Intent;action=android.settings.APPLICATION_DEVELOPMENT_SETTINGS;end',
        primaryButtonLabel: 'Open Android Cast / Screen Settings',
        secondaryButtonLabel: 'Open Developer / Wireless Debugging',
        settingPath: 'Settings → Connected devices → Cast / Display over other apps',
        steps: [
          'Open Settings → Apps → Browser / LocalDesk → Permissions & Display over other apps.',
          'Turn ON Cast / Screen Recording or Wireless Debugging (for full ADB control).',
          'Tap the Share Screen toggle in LocalDesk to start streaming.',
        ],
      };
    case 'ios':
      return {
        os,
        osLabel: 'iPhone / iPad',
        primaryUrl: 'App-Prefs:root=ControlCenter',
        secondaryUrl: 'App-Prefs:root=Privacy',
        primaryButtonLabel: 'Open iOS Settings',
        secondaryButtonLabel: 'Open Privacy Settings',
        settingPath: 'Settings → Control Center → Screen Recording & Safari Camera/Screen',
        steps: [
          'Open iOS Settings → Screen Time → Content & Privacy Restrictions and make sure Screen Recording is Allowed.',
          'Open Control Center and ensure Screen Recording is enabled.',
          'In Safari Settings (aA icon → Website Settings), allow Camera & Microphone.',
        ],
      };
    case 'linux':
      return {
        os,
        osLabel: 'Linux',
        primaryUrl: null,
        primaryButtonLabel: 'View PipeWire / Portal Steps',
        settingPath: 'Desktop Settings → Privacy → Screen Sharing (PipeWire / xdg-desktop-portal)',
        steps: [
          'Ensure xdg-desktop-portal is enabled for your desktop (GNOME / KDE / Wayland).',
          'In your browser site settings (lock icon in address bar), set Screen Share / Camera to Allow.',
          'Toggle Share Screen ON to select the screen or window.',
        ],
      };
  }
}

export async function queryDisplayCapturePermission(): Promise<'granted' | 'denied' | 'prompt' | 'unsupported'> {
  if (typeof navigator === 'undefined') return 'unsupported';
  if (!navigator.mediaDevices?.getDisplayMedia) return 'unsupported';
  try {
    const perms = navigator.permissions as unknown as {
      query: (desc: { name: string }) => Promise<{ state: 'granted' | 'denied' | 'prompt' }>;
    };
    if (!perms?.query) return 'prompt';
    const res = await perms.query({ name: 'display-capture' });
    return res.state;
  } catch {
    return 'prompt';
  }
}

/**
 * Attempts to launch the device's native Settings screen via OS custom URI scheme.
 * Uses a hidden anchor/iframe navigation so it never triggers window.open popups
 * and never navigates the current SPA tab away.
 */
export function launchDeviceSettingsUri(uri: string | null): boolean {
  if (!uri || typeof document === 'undefined') return false;
  try {
    const a = document.createElement('a');
    a.href = uri;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    return true;
  } catch {
    return false;
  }
}

export function launchAndroidSmartView(): void {
  if (typeof window === 'undefined') return;
  launchDeviceSettingsUri('intent:#Intent;action=android.settings.CAST_SETTINGS;end');
  window.setTimeout(() => {
    launchDeviceSettingsUri('intent:#Intent;action=android.settings.WIFI_DISPLAY_SETTINGS;end');
  }, 350);
}

export function getDesktopSmartViewReceiverUri(os: DeviceOsKind): string | null {
  if (os === 'windows') return 'ms-settings:projected-display';
  if (os === 'macos') return 'x-apple.systempreferences:com.apple.AirDrop-Handoff-Settings.extension';
  return null;
}
