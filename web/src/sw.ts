/// <reference lib="webworker" />
// Service worker: the app shell and the last match data stay available offline, and wicket
// push notifications are shown even when the app isn't open.
import { parseAlert, strategyFor } from './sw-routes';

declare const self: ServiceWorkerGlobalScope;
declare const __BUILD__: string;

const SHELL_CACHE = `krikbuzz-shell-${__BUILD__}`;
const DATA_CACHE = 'krikbuzz-data';
const SHELL = [
  '/',
  `/assets/app.js?v=${__BUILD__}`,
  `/assets/app.css?v=${__BUILD__}`,
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon.svg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((c) => c.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith('krikbuzz-shell-') && key !== SHELL_CACHE) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});

async function networkFirst(req: Request, cacheName: string, fallback?: string): Promise<Response> {
  const cache = await caches.open(cacheName);
  try {
    const res = await fetch(req);
    if (res.ok) await cache.put(req, res.clone());
    return res;
  } catch (err) {
    const hit = (await cache.match(req)) ?? (fallback ? await caches.match(fallback) : undefined);
    if (hit) return hit;
    throw err;
  }
}

async function cacheFirst(req: Request): Promise<Response> {
  const hit = await caches.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) (await caches.open(SHELL_CACHE)).put(req, res.clone());
  return res;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  switch (strategyFor(req, self.location.origin)) {
    case 'data':
      event.respondWith(networkFirst(req, DATA_CACHE));
      break;
    case 'page':
      event.respondWith(networkFirst(req, SHELL_CACHE, '/'));
      break;
    case 'asset':
      event.respondWith(cacheFirst(req));
      break;
    default:
      break; // the browser handles it
  }
});

self.addEventListener('push', (event) => {
  const alert = parseAlert(event.data?.text());
  event.waitUntil(
    self.registration.showNotification(alert.title, {
      body: alert.body,
      tag: alert.tag, // one wicket alert at a time per match, replaced by the next
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      data: { url: alert.url },
      ...({ renotify: true } as object), // buzz again for a new wicket even with the same tag
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL((event.notification.data as { url?: string })?.url ?? '/', self.location.origin).href;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const open = windows.find((w) => new URL(w.url).origin === self.location.origin);
      if (open) {
        await open.focus();
        if (open.url !== url) await open.navigate(url).catch(() => undefined);
        return;
      }
      await self.clients.openWindow(url);
    })(),
  );
});
