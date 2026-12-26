import * as webpush from 'web-push';
import { buildScoreboard } from '../cricket/scoreboard.js';
import type { Ball } from '../cricket/types.js';
import { pool } from '../db/pool.js';
import type { MatchEvents } from '../events.js';
import { gameBalls, getMatch } from '../matches/repo.js';

export interface PushSubscriptionJson {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/**
 * The browsers' push services. Subscriptions must point at one of them: the server POSTs to
 * the endpoint, so an arbitrary URL would let anyone make it send requests anywhere (SSRF).
 */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/, /(^|\.)push\.apple\.com$/];

export function isPushEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:' && !url.port && PUSH_HOSTS.some((re) => re.test(url.hostname));
  } catch {
    return false;
  }
}

let keys: Promise<{ publicKey: string; privateKey: string }> | undefined;

/** VAPID keys: from the environment if set, otherwise generated once and kept in Postgres. */
export function vapidKeys() {
  keys ??= (async () => {
    const { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey } = process.env;
    if (publicKey && privateKey) return { publicKey, privateKey };
    // ON CONFLICT: if two instances start together, both end up with the first one's keys.
    await pool.query(
      `INSERT INTO app_settings (key, value) VALUES ('vapid', $1) ON CONFLICT (key) DO NOTHING`,
      [JSON.stringify(webpush.generateVAPIDKeys())],
    );
    const { rows } = await pool.query<{ value: { publicKey: string; privateKey: string } }>(
      "SELECT value FROM app_settings WHERE key = 'vapid'",
    );
    return rows[0].value;
  })().catch((err) => {
    keys = undefined; // retry on the next call
    throw err;
  });
  return keys;
}

export async function saveSubscription(matchId: string, sub: PushSubscriptionJson, userId: number | null) {
  await pool.query(
    `INSERT INTO push_subscriptions (endpoint, match_id, user_id, p256dh, auth) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (endpoint) DO UPDATE SET match_id = $2, user_id = COALESCE($3, push_subscriptions.user_id),
       p256dh = $4, auth = $5`,
    [sub.endpoint, matchId, userId, sub.keys.p256dh, sub.keys.auth],
  );
}

export async function deleteSubscription(endpoint: string) {
  await pool.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [endpoint]);
}

async function subscriptionsFor(matchId: string): Promise<PushSubscriptionJson[]> {
  const { rows } = await pool.query<{ endpoint: string; p256dh: string; auth: string }>(
    'SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE match_id = $1',
    [matchId],
  );
  return rows.map((r) => ({ endpoint: r.endpoint, keys: { p256dh: r.p256dh, auth: r.auth } }));
}

export interface WicketAlert {
  title: string;
  body: string;
  url: string;
  tag: string;
}

/** "WICKET! Arjun Mehta caught" / "b Yash Thakur · Mumbai Mavericks 47/3 (4.2 ov)". */
export function wicketAlert(matchId: string, ball: Ball, balls: Ball[], match: Parameters<typeof buildScoreboard>[0]): WicketAlert {
  const sb = buildScoreboard(match, balls, ball.game);
  const inn = sb.innings.find((i) => i.innings === ball.innings);
  const how = ball.wicketKind ?? 'out';
  const score = inn ? ` · ${inn.battingTeam} ${inn.runs}/${inn.wickets} (${inn.overs} ov)` : '';
  return {
    title: `WICKET! ${ball.batter} ${how}`,
    body: `${how === 'run out' ? 'Run out' : `b ${ball.bowler}`}${score}`,
    url: `/#/match/${encodeURIComponent(matchId)}`,
    tag: `wicket-${matchId}`,
  };
}

export type PushSender = (sub: PushSubscriptionJson, payload: string) => Promise<void>;

/** Sends with web-push; throws an error carrying statusCode (410 Gone = unsubscribed). */
async function defaultSender(sub: PushSubscriptionJson, payload: string) {
  const { publicKey, privateKey } = await vapidKeys();
  await webpush.sendNotification(sub, payload, {
    TTL: 120, // a wicket alert is stale after a couple of minutes
    urgency: 'high',
    topic: 'wicket', // a newer wicket replaces an undelivered older one
    vapidDetails: { subject: process.env.VAPID_SUBJECT || 'mailto:push@example.com', publicKey, privateKey },
  });
}

/**
 * Sends a push to every subscribed browser when a wicket falls. Listens to local events only,
 * so with several instances just the one that bowled the ball sends. Runs off the live path:
 * the feed never waits for push services.
 */
export class WicketNotifier {
  private off: (() => void) | null = null;
  /** Resolves when the sends for the latest wicket are done (for tests). */
  idle: Promise<void> = Promise.resolve();

  constructor(
    private readonly events: MatchEvents,
    private readonly send: PushSender = defaultSender,
    private readonly concurrency = 10,
  ) {}

  start() {
    this.off = this.events.subscribe((e) => {
      if (e.kind !== 'ball' || !e.ball.isWicket) return;
      this.idle = this.notify(e.matchId, e.ball).catch((err) => console.error('[push]', (err as Error).message));
    });
    return this;
  }

  stop() {
    this.off?.();
    this.off = null;
  }

  private async notify(matchId: string, ball: Ball) {
    const subs = await subscriptionsFor(matchId);
    if (!subs.length) return;
    const match = await getMatch(matchId);
    if (!match) return;
    const payload = JSON.stringify(wicketAlert(matchId, ball, await gameBalls(matchId, ball.game), match));

    const queue = [...subs];
    const worker = async () => {
      for (let sub = queue.shift(); sub; sub = queue.shift()) {
        try {
          await this.send(sub, payload);
        } catch (err) {
          const status = (err as { statusCode?: number }).statusCode;
          // Gone or not found: the browser unsubscribed or the subscription expired.
          if (status === 404 || status === 410) await deleteSubscription(sub.endpoint);
          else console.error('[push] send failed', status ?? (err as Error).message);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.concurrency, subs.length) }, worker));
  }
}
