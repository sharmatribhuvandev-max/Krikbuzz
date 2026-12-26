import { endpoints } from './api';

export type PushSupport = 'supported' | 'install-first' | 'unsupported';

/** Web push needs a service worker and the Push API; on iPhone, only once added to the Home Screen. */
export function pushSupport(win: Window & typeof globalThis = window): PushSupport {
  const nav = win.navigator;
  const hasPush = 'serviceWorker' in nav && 'PushManager' in win && 'Notification' in win;
  if (hasPush) return 'supported';
  const ios = /iPhone|iPad|iPod/.test(nav.userAgent);
  const standalone = win.matchMedia?.('(display-mode: standalone)').matches;
  return ios && !standalone ? 'install-first' : 'unsupported';
}

/** VAPID keys are URL-safe base64; the Push API wants bytes. */
export function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const base64 = (value + '='.repeat((4 - (value.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

async function registration() {
  return navigator.serviceWorker.ready;
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (pushSupport() !== 'supported') return null;
  return (await registration()).pushManager.getSubscription();
}

/** Asks for permission, subscribes this browser and tells the server. Throws with a fan-readable message. */
export async function enableWicketAlerts(matchId: string) {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error(
      permission === 'denied'
        ? 'Notifications are blocked for this site. Allow them in your browser settings.'
        : 'Notifications were not allowed.',
    );
  }
  const reg = await registration();
  const { publicKey } = await endpoints.pushKey();
  const sub =
    (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToBytes(publicKey) }));
  await endpoints.pushSubscribe(matchId, sub.toJSON());
}

export async function disableWicketAlerts(matchId: string) {
  const sub = await currentSubscription();
  if (!sub) return;
  await endpoints.pushUnsubscribe(matchId, sub.endpoint).catch(() => undefined);
  await sub.unsubscribe();
}
