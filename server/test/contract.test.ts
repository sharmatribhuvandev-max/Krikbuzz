// The assignment's API contract, end to end, in one place: every endpoint and message
// shape a grader's script relies on. Feature behaviour is covered by the other test files.
import { resetDb } from './helpers.js';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { WebSocket } from 'ws';
import { createApp } from '../src/app.js';
import { matchEvents } from '../src/events.js';
import { updateSimSettings } from '../src/matches/repo.js';
import { startFanout, type Fanout } from '../src/realtime/fanout.js';
import { Hub } from '../src/realtime/hub.js';
import { bowlNextBall } from '../src/sim/simulator.js';

let server: Server;
let hub: Hub;
let fanout: Fanout;
let base: string;
let wsBase: string;

async function call(method: string, path: string, body?: unknown, token?: string) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const isIncreasingInts = (seqs: number[]) => seqs.every((s, i) => Number.isInteger(s) && (i === 0 || s > seqs[i - 1]));

describe('API contract', () => {
  let fan: string;
  let admin: string;

  before(async () => {
    await resetDb();
    await updateSimSettings('demo', { running: false });
    server = createServer(createApp());
    hub = new Hub().attach(server, '/ws');
    fanout = await startFanout({ hub, events: matchEvents });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    base = `http://127.0.0.1:${port}`;
    wsBase = `ws://127.0.0.1:${port}`;
    for (let i = 0; i < 3; i++) await bowlNextBall('demo');
  });

  after(async () => {
    hub.close();
    await fanout.close();
    await new Promise((r) => server.close(r));
  });

  it('GET /api/health → {status:"ok"}', async () => {
    const res = await call('GET', '/api/health');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { status: 'ok' });
  });

  it('POST /api/auth/signup {email,password,name} → {token,user}', async () => {
    const res = await call('POST', '/api/auth/signup', { email: 'fan@contract.dev', password: 'password123', name: 'Fan' });
    assert.equal(res.status, 201);
    assert.equal(typeof res.body.token, 'string');
    assert.equal(res.body.user.email, 'fan@contract.dev');
    assert.equal(res.body.user.name, 'Fan');
    assert.equal(res.body.user.role, 'fan');
    assert.ok(!JSON.stringify(res.body.user).includes('password'), 'no password or hash in the user');
    fan = res.body.token;

    const adm = await call('POST', '/api/auth/signup', { email: 'admin@test.dev', password: 'password123', name: 'Admin' });
    assert.equal(adm.body.user.role, 'admin');
    admin = adm.body.token;
  });

  it('POST /api/auth/login → {token,user}; the token works as a Bearer token', async () => {
    const res = await call('POST', '/api/auth/login', { email: 'fan@contract.dev', password: 'password123' });
    assert.equal(res.status, 200);
    assert.equal(typeof res.body.token, 'string');
    assert.equal(res.body.user.email, 'fan@contract.dev');
    const me = await call('GET', '/api/auth/me', undefined, res.body.token);
    assert.equal(me.status, 200);
    assert.equal((await call('POST', '/api/auth/login', { email: 'fan@contract.dev', password: 'wrong-pass' })).status, 401);
  });

  it('GET /api/matches lists the always-live demo match', async () => {
    const res = await call('GET', '/api/matches');
    assert.equal(res.status, 200);
    assert.ok(res.body.matches.some((m: { id: string }) => m.id === 'demo'));
  });

  it('GET /api/matches/:id/balls?since= → {balls} after since, in seq order', async () => {
    const all = await call('GET', '/api/matches/demo/balls?since=0');
    assert.equal(all.status, 200);
    const seqs = all.body.balls.map((b: { seq: number }) => b.seq);
    assert.ok(seqs.length >= 3);
    assert.ok(isIncreasingInts(seqs));
    const later = await call('GET', `/api/matches/demo/balls?since=${seqs[0]}`);
    assert.deepEqual(later.body.balls.map((b: { seq: number }) => b.seq), seqs.slice(1));
  });

  it('WS /ws?matchId=&since= replays missed balls, then streams live {type:"ball", seq}', async () => {
    const ws = new WebSocket(`${wsBase}/ws?matchId=demo&since=0`);
    const got: { type: string; seq?: number }[] = [];
    ws.on('message', (raw) => got.push(JSON.parse(raw.toString())));
    await new Promise((r) => ws.once('open', r));
    const until = async (pred: () => boolean) => {
      for (let i = 0; i < 200 && !pred(); i++) await new Promise((r) => setTimeout(r, 10));
      assert.ok(pred(), `timed out; got ${JSON.stringify(got.map((m) => m.type))}`);
    };
    await until(() => got.some((m) => m.type === 'synced'));
    const replayed = got.filter((m) => m.type === 'ball').length;
    assert.ok(replayed >= 3);

    const t0 = Date.now();
    const live = await bowlNextBall('demo');
    await until(() => got.some((m) => m.type === 'ball' && m.seq === live.seq));
    assert.ok(Date.now() - t0 < 1000, 'live ball within 1 s');

    const seqs = got.filter((m) => m.type === 'ball').map((m) => m.seq!);
    assert.ok(isIncreasingInts(seqs));
    ws.close();
  });

  it('POST /api/matches/:id/predictions {innings,over,bucket}, buckets 0-5 / 6-10 / 11+', async () => {
    const { body } = await call('GET', '/api/matches/demo/predictions', undefined, fan);
    const { innings, over } = body.open;
    assert.equal((await call('POST', '/api/matches/demo/predictions', { innings, over, bucket: '6-10' })).status, 401);
    assert.equal((await call('POST', '/api/matches/demo/predictions', { innings, over, bucket: '7-12' }, fan)).status, 400);
    const ok = await call('POST', '/api/matches/demo/predictions', { innings, over, bucket: '6-10' }, fan);
    assert.equal(ok.status, 201);
    assert.equal(ok.body.prediction.bucket, '6-10');
    // The other two buckets are valid too (the second is a 409: one prediction per over).
    for (const bucket of ['0-5', '11+']) {
      assert.notEqual((await call('POST', '/api/matches/demo/predictions', { innings, over, bucket }, admin)).status, 400);
    }
    assert.equal((await call('POST', '/api/matches/demo/predictions', { innings, over, bucket: '0-5' }, fan)).status, 409);
  });

  it('GET /api/matches/:id/leaderboard', async () => {
    const res = await call('GET', '/api/matches/demo/leaderboard');
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body.leaderboard));
  });

  it('POST /api/matches/:id/chat {text} (signed in only)', async () => {
    assert.equal((await call('POST', '/api/matches/demo/chat', { text: 'hello' })).status, 401);
    const res = await call('POST', '/api/matches/demo/chat', { text: 'What a match this is!' }, fan);
    assert.equal(res.status, 201);
    assert.equal(res.body.message.text, 'What a match this is!');
  });

  it('POST /api/matches/:id/ask {question} → {answer}', async () => {
    const res = await call('POST', '/api/matches/demo/ask', { question: 'What is the score?' });
    assert.equal(res.status, 200);
    assert.equal(typeof res.body.answer, 'string');
    assert.ok(res.body.answer.length > 0);
  });

  it('POST /api/matches/:id/simulate is admin only', async () => {
    assert.equal((await call('POST', '/api/matches/demo/simulate', {})).status, 401);
    assert.equal((await call('POST', '/api/matches/demo/simulate', {}, fan)).status, 403);
    const res = await call('POST', '/api/matches/demo/simulate', { action: 'step' }, admin);
    assert.equal(res.status, 200);
    assert.equal(typeof res.body.ball.seq, 'number');
  });

  it('GET /api/matches/:id/summaries → {game, summaries}', async () => {
    const res = await call('GET', '/api/matches/demo/summaries');
    assert.equal(res.status, 200);
    assert.equal(res.body.game, 1);
    assert.ok(Array.isArray(res.body.summaries));
  });

  it('unknown API routes and matches answer JSON 404s', async () => {
    assert.equal((await call('GET', '/api/nope')).status, 404);
    assert.equal((await call('GET', '/api/matches/nope/balls?since=0')).status, 404);
  });
});
