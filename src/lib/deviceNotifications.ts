export type DeviceNotificationPermission = 'granted' | 'denied' | 'default' | 'unsupported';

export function getDeviceNotificationPermission(): DeviceNotificationPermission {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  return Notification.permission;
}

export async function ensureDeviceNotificationPermission(): Promise<DeviceNotificationPermission> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  if (Notification.permission !== 'default') {
    return Notification.permission;
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

interface DeviceNotifyOptions {
  body: string;
  tag: string;
  requireInteraction?: boolean;
  silent?: boolean;
  renotify?: boolean;
}

export async function showDeviceNotification(
  title: string,
  opts: DeviceNotifyOptions
): Promise<boolean> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return false;
  }
  if (Notification.permission !== 'granted') {
    return false;
  }

  const notifOptions: NotificationOptions = {
    body: opts.body,
    tag: opts.tag,
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    requireInteraction: Boolean(opts.requireInteraction),
    silent: Boolean(opts.silent),
  };

  try {
    if ('serviceWorker' in navigator) {
      const reg = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 800)),
      ]);
      if (reg && 'showNotification' in reg) {
        await reg.showNotification(title, {
          ...notifOptions,
          ...(opts.renotify ? { renotify: true } : {}),
        } as NotificationOptions);
        return true;
      }
    }
  } catch {
    // Fallback to window.Notification on desktop browsers
  }

  try {
    new Notification(title, notifOptions);
    return true;
  } catch {
    return false;
  }
}

export async function clearDeviceNotificationByTag(tag: string): Promise<void> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    const reg = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 500)),
    ]);
    if (!reg || !('getNotifications' in reg)) return;
    const list = await reg.getNotifications({ tag });
    list.forEach((n) => n.close());
  } catch {
    // Ignore
  }
}
