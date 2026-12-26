import { resetDb } from './helpers.js';
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import request from 'supertest';
import { createApp } from '../src/app.js';
import type { Ball } from '../src/cricket/types.js';
import { pool } from '../src/db/pool.js';
import { MatchEvents } from '../src/events.js';
import { insertBall, updateSimSettings } from '../src/matches/repo.js';
import { isPushEndpoint, WicketNotifier, type PushSubscriptionJson } from '../src/push/push.js';

const app = createApp();
const sub = (n: number, host = 'fcm.googleapis.com') => ({
  endpoint: `https://${host}/fcm/send/device-${n}`,
  keys: { p256dh: `p256dh-${n}`, auth: `auth-${n}` },
});
const subscribe = (s: PushSubscriptionJson, matchId = 'demo') =>
  request(app).post(`/api/matches/${matchId}/push`).send({ subscription: s });

const delivery = (over: Partial<Ball>) => ({
  game: 1, innings: 1, over: 0, ballInOver: 1, batter: 'Arjun Mehta', bowler: 'Yash Thakur',
  runsBat: 0, extras: 0, extraType: null, isWicket: false, wicketKind: null, ...over,
});

describe('wicket push notifications', () => {
  before(async () => {
    await resetDb();
    await updateSimSettings('demo', { running: false });
  });

  it('serves a stable public VAPID key', async () => {
    const a = await request(app).get('/api/push/key');
    const b = await request(app).get('/api/push/key');
    assert.equal(a.status, 200);
    assert.match(a.body.publicKey, /^[A-Za-z0-9_-]{80,}$/);
    assert.equal(a.body.publicKey, b.body.publicKey);
  });

  it('only accepts endpoints of real browser push services (no SSRF)', () => {
    for (const ok of [
      'https://fcm.googleapis.com/fcm/send/abc',
      'https://updates.push.services.mozilla.com/wpush/v2/abc',
      'https://wns2-par02p.notify.windows.com/w/?token=abc',
      'https://web.push.apple.com/abc',
    ]) assert.ok(isPushEndpoint(ok), ok);
    for (const bad of [
      'http://fcm.googleapis.com/fcm/send/abc', // not https
      'https://fcm.googleapis.com:8443/x', // odd port
      'https://evil.example.com/fcm.googleapis.com',
      'https://fcm.googleapis.com.evil.com/x',
      'https://localhost/x',
      'https://169.254.169.254/latest/meta-data',
      'not a url',
    ]) assert.ok(!isPushEndpoint(bad), bad);
  });

  it('subscribes and unsubscribes, validating the body and the match', async () => {
    assert.equal((await subscribe(sub(1))).status, 201);
    assert.equal((await subscribe(sub(1))).status, 201, 'resubscribing is idempotent');
    assert.equal((await subscribe(sub(9, '127.0.0.1'))).status, 400);
    assert.equal((await request(app).post('/api/matches/demo/push').send({})).status, 400);
    assert.equal((await subscribe(sub(2), 'nope')).status, 404);

    const del = await request(app).delete('/api/matches/demo/push').send({ endpoint: sub(1).endpoint });
    assert.equal(del.status, 204);
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM push_subscriptions');
    assert.equal(rows[0].n, 0);
  });

  it('pushes each wicket to every subscriber, off the live path, and drops expired subscriptions', async () => {
    for (const n of [1, 2, 3]) await subscribe(sub(n));
    const sent: { endpoint: string; payload: string }[] = [];
    const events = new MatchEvents();
    const notifier = new WicketNotifier(events, async (s, payload) => {
      sent.push({ endpoint: s.endpoint, payload });
      if (s.endpoint.endsWith('device-2')) throw Object.assign(new Error('gone'), { statusCode: 410 });
    }).start();

    await insertBall('demo', delivery({ runsBat: 4 }));
    const dot = await insertBall('demo', delivery({ ballInOver: 2 }));
    events.emitBall('demo', dot);
    await notifier.idle;
    assert.equal(sent.length, 0, 'no push for a non-wicket');

    const wicket = await insertBall('demo', delivery({ ballInOver: 3, isWicket: true, wicketKind: 'caught' }));
    events.emitBall('demo', wicket);
    await notifier.idle;
    notifier.stop();

    assert.deepEqual(sent.map((s) => s.endpoint.split('/').pop()).sort(), ['device-1', 'device-2', 'device-3']);
    const alert = JSON.parse(sent[0].payload);
    assert.equal(alert.title, 'WICKET! Arjun Mehta caught');
    assert.equal(alert.body, 'b Yash Thakur · Mumbai Mavericks 4/1 (0.3 ov)');
    assert.equal(alert.url, '/#/match/demo');

    const { rows } = await pool.query('SELECT endpoint FROM push_subscriptions ORDER BY endpoint');
    assert.deepEqual(rows.map((r) => r.endpoint.split('/').pop()), ['device-1', 'device-3'], '410 Gone removed');
  });
});
