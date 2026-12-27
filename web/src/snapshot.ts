import type { Ball, MatchInfo } from './types';

/**
 * The last state a fan saw, kept on the device. The service worker only caches what the
 * page fetched when it loaded; balls that arrived over the WebSocket afterwards live here,
 * so an offline reopen shows the last score the fan actually saw.
 */
export interface Snapshot {
  match: MatchInfo;
  balls: Ball[]; // current game, in seq order
}

const key = (matchId: string) => `krikbuzz.snapshot.${matchId}`;

export function readSnapshot(matchId: string, storage: Pick<Storage, 'getItem'> = localStorage): Snapshot | null {
  try {
    const s = JSON.parse(storage.getItem(key(matchId)) ?? 'null') as Snapshot | null;
    if (!s || s.match?.id !== matchId || !Array.isArray(s.balls)) return null;
    return s;
  } catch {
    return null;
  }
}

export function writeSnapshot(snapshot: Snapshot, storage: Pick<Storage, 'setItem'> = localStorage) {
  try {
    storage.setItem(key(snapshot.match.id), JSON.stringify(snapshot));
  } catch {
    // storage full or blocked (private mode): the app still works, just without the snapshot
  }
}

const lastSeq = (s: { balls: Ball[] }, fallback = 0) => s.balls.at(-1)?.seq ?? fallback;

/**
 * The fresher of what the network (or the service worker's cache) returned and the
 * device snapshot: offline, the cached response can be older than what the fan last saw.
 */
export function fresher(fetched: Snapshot & { lastSeq: number }, saved: Snapshot | null): Snapshot & { lastSeq: number } {
  const fetchedSeq = lastSeq(fetched, fetched.lastSeq);
  if (saved && lastSeq(saved) > fetchedSeq) return { ...saved, lastSeq: lastSeq(saved) };
  return { ...fetched, lastSeq: fetchedSeq };
}
