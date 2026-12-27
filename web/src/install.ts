import { useEffect, useState } from 'react';

/** Chrome's install prompt event (not in the DOM typings yet). */
interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export type InstallState =
  | { kind: 'installed' } // already running as an app
  | { kind: 'prompt'; install: () => Promise<void> } // Android / desktop Chrome / Edge
  | { kind: 'ios' } // Safari: Share → Add to Home Screen
  | { kind: 'none' }; // browser can't install, or it isn't offered yet

export function isStandalone(win: Window = window): boolean {
  return win.matchMedia?.('(display-mode: standalone)').matches || (win.navigator as { standalone?: boolean }).standalone === true;
}

export const isIos = (ua: string) => /iPhone|iPad|iPod/.test(ua);

/** The "Install app" button's state, kept in sync with the browser. */
export function useInstall(): InstallState {
  const [prompt, setPrompt] = useState<InstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(() => isStandalone());

  useEffect(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault(); // show our own button instead of the browser's mini-bar
      setPrompt(e as InstallPromptEvent);
    };
    const onInstalled = () => {
      setInstalled(true);
      setPrompt(null);
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  if (installed) return { kind: 'installed' };
  if (prompt) {
    return {
      kind: 'prompt',
      install: async () => {
        await prompt.prompt();
        const { outcome } = await prompt.userChoice;
        setPrompt(null); // the event can only be used once
        if (outcome === 'accepted') setInstalled(true);
      },
    };
  }
  if (isIos(navigator.userAgent)) return { kind: 'ios' };
  return { kind: 'none' };
}
