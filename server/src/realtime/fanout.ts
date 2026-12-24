import { Redis } from 'ioredis';
import type { MatchEvent, MatchEvents } from '../events.js';
import type { Hub } from './hub.js';

export const REDIS_CHANNEL = 'krikbuzz:match-events';

export interface Fanout {
  mode: 'local' | 'redis';
  close(): Promise<void>;
}

/**
 * Connects producers to the WebSocket hub.
 *
 * - Single instance: local events go straight to the hub.
 * - Several instances (REDIS_URL set): each instance publishes its local events to one
 *   Redis channel and every instance, including the publisher, feeds the hub from that
 *   channel, so a fan sees the same stream whichever instance it is connected to.
 *   If a Redis message is lost, the hub notices the seq gap on the next ball and fills
 *   it from Postgres, which stays the source of truth.
 */
export async function startFanout(opts: { hub: Hub; events: MatchEvents; redisUrl?: string }): Promise<Fanout> {
  const { hub, events, redisUrl } = opts;
  if (!redisUrl) {
    const off = events.subscribe((e) => hub.receive(e));
    return {
      mode: 'local',
      async close() {
        off();
      },
    };
  }

  const pub = new Redis(redisUrl, { maxRetriesPerRequest: 2 });
  const sub = new Redis(redisUrl);
  for (const [name, conn] of [['pub', pub], ['sub', sub]] as const) {
    conn.on('error', (err) => console.error(`[fanout] redis ${name}:`, err.message));
  }

  sub.on('message', (_channel, raw) => {
    try {
      hub.receive(JSON.parse(raw) as MatchEvent);
    } catch (err) {
      console.error('[fanout] bad message', err);
    }
  });
  await sub.subscribe(REDIS_CHANNEL);

  const off = events.subscribe((e) => {
    pub.publish(REDIS_CHANNEL, JSON.stringify(e)).catch((err) => {
      // Not fatal: other instances recover the ball by gap-filling from Postgres.
      console.error('[fanout] publish failed', err.message);
    });
  });

  return {
    mode: 'redis',
    async close() {
      off();
      await Promise.allSettled([sub.quit(), pub.quit()]);
    },
  };
}
