import { useCallback, useEffect, useRef, useState } from 'react';
import { detectClientOs, DeviceOsKind } from './deviceSettings';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

// Capture beforeinstallprompt globally before React mounts so it is never missed
let globalDeferredPrompt: BeforeInstallPromptEvent | null = null;
const promptListeners = new Set<(ev: BeforeInstallPromptEvent | null) => void>();

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e: Event) => {
    e.preventDefault();
    globalDeferredPrompt = e as BeforeInstallPromptEvent;
    promptListeners.forEach((cb) => cb(globalDeferredPrompt));
  });
  window.addEventListener('appinstalled', () => {
    globalDeferredPrompt = null;
    promptListeners.forEach((cb) => cb(null));
  });
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(
    () => globalDeferredPrompt
  );
  const [isInstalled, setIsInstalled] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [os] = useState<DeviceOsKind>(() => detectClientOs());
  const autoInstallTriggeredRef = useRef(false);

  useEffect(() => {
    const checkStandalone = () =>
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;

    setIsInstalled(checkStandalone());
    setDeferredPrompt(globalDeferredPrompt);

    const listener = (ev: BeforeInstallPromptEvent | null) => {
      setDeferredPrompt(ev);
    };
    promptListeners.add(listener);

    const handleAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };
    window.addEventListener('appinstalled', handleAppInstalled);

    return () => {
      promptListeners.delete(listener);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, []);

  const install = useCallback(async (): Promise<'accepted' | 'dismissed' | 'manual'> => {
    setInstalling(true);
    try {
      let promptEv = deferredPrompt || globalDeferredPrompt;

      // On first visit, SW activation + Chromium installability check can take ~1-2s
      if (!promptEv) {
        const deadline = Date.now() + 2400;
        while (!globalDeferredPrompt && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 150));
        }
        promptEv = globalDeferredPrompt;
      }

      if (!promptEv) return 'manual';

      await promptEv.prompt();
      const { outcome } = await promptEv.userChoice;
      if (outcome === 'accepted') {
        globalDeferredPrompt = null;
        setIsInstalled(true);
        setDeferredPrompt(null);
        return 'accepted';
      }
      return 'dismissed';
    } finally {
      setInstalling(false);
    }
  }, [deferredPrompt]);

  // Automatically trigger native install prompt when opened in a top-level tab via ?autoinstall=1 or #autoinstall=1
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (window.self !== window.top) return;
    if (isInstalled || autoInstallTriggeredRef.current) return;

    const searchParams = new URLSearchParams(window.location.search);
    const rawHash = window.location.hash ? window.location.hash.replace(/^#/, '') : '';
    const hashParams = new URLSearchParams(rawHash.startsWith('/') ? rawHash.slice(1) : rawHash);
    if (searchParams.get('autoinstall') !== '1' && hashParams.get('autoinstall') !== '1') return;

    if (deferredPrompt || globalDeferredPrompt) {
      autoInstallTriggeredRef.current = true;
      void install();
    }
  }, [deferredPrompt, install, isInstalled]);

  return {
    os,
    isIOS: os === 'ios',
    isInstallable: Boolean(deferredPrompt),
    isInstalled,
    installing,
    install,
  };
}
