/** How the service worker handles a request. Pure, so it can be tested without a browser. */
export type Strategy =
  | 'bypass' // not ours to touch: other origins, non-GET, WebSocket, writes
  | 'network-only' // live or personal data that must never be served stale
  | 'data' // match data: network first, the last copy when offline (offline scorecard)
  | 'page' // navigations: network first, the cached app shell when offline
  | 'asset'; // versioned static files: cache first

const DATA_ROUTES = [
  /^\/api\/matches$/,
  /^\/api\/matches\/[^/]+$/,
  /^\/api\/matches\/[^/]+\/summaries$/,
  /^\/api\/matches\/[^/]+\/balls$/, // only ?game=current, checked below
];

export function strategyFor(req: { method: string; url: string; mode?: string }, origin: string): Strategy {
  if (req.method !== 'GET') return 'bypass';
  const url = new URL(req.url);
  if (url.origin !== origin) return 'bypass';
  if (url.pathname.startsWith('/ws')) return 'bypass';
  if (url.pathname.startsWith('/api/')) {
    const data = DATA_ROUTES.some((re) => re.test(url.pathname));
    if (!data) return 'network-only';
    if (url.pathname.endsWith('/balls') && url.searchParams.get('game') !== 'current') return 'network-only';
    return 'data';
  }
  if (req.mode === 'navigate') return 'page';
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/') || url.pathname === '/manifest.webmanifest') {
    return 'asset';
  }
  return 'network-only';
}

/** What a wicket push carries (built by the server in push.ts). */
export interface PushAlert {
  title: string;
  body: string;
  url: string;
  tag: string;
}

export function parseAlert(data: string | null | undefined): PushAlert {
  try {
    const a = JSON.parse(data ?? '') as Partial<PushAlert>;
    if (typeof a.title === 'string' && typeof a.body === 'string') {
      return { title: a.title, body: a.body, url: typeof a.url === 'string' && a.url.startsWith('/') ? a.url : '/', tag: a.tag ?? 'krikbuzz' };
    }
  } catch {
    // fall through
  }
  return { title: 'Krikbuzz Live', body: 'Something happened in the match.', url: '/', tag: 'krikbuzz' };
}
