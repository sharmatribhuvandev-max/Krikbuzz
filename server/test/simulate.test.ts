import { resetDb } from './helpers.js';
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { matchEvents } from '../src/events.js';
import { updateSimSettings } from '../src/matches/repo.js';
import { SimulationRunner, bowlNextBall } from '../src/sim/simulator.js';

const app = createApp();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function tokenFor(email: string) {
  const res = await request(app)
    .post('/api/auth/signup')
    .send({ email, password: 'password123', name: email.split('@')[0] });
  return res.body.token as string;
}

describe('simulation', () => {
  let adminToken: string;
  let fanToken: string;

  before(async () => {
    await resetDb();
    await updateSimSettings('demo', { running: false });
    adminToken = await tokenFor('admin@test.dev');
    fanToken = await tokenFor('fan@test.dev');
  });

  it('POST /simulate is admin only', async () => {
    const anon = await request(app).post('/api/matches/demo/simulate').send({});
    assert.equal(anon.status, 401);
    const fan = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({});
    assert.equal(fan.status, 403);
  });

  it('step bowls one stored ball and publishes it', async () => {
    const published: number[] = [];
    const off = matchEvents.onBall((id, b) => id === 'demo' && published.push(b.seq));
    const res = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'step' });
    off();
    assert.equal(res.status, 200);
    assert.equal(res.body.ball.seq, 1);
    assert.equal(res.body.ball.batter, 'Arjun Mehta');
    assert.deepEqual(published, [1]);

    const feed = await request(app).get('/api/matches/demo/balls?since=0');
    assert.equal(feed.body.balls.length, 1);
  });

  it('validates the action and 404s an unknown match', async () => {
    const bad = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'explode' });
    assert.equal(bad.status, 400);
    const missing = await request(app)
      .post('/api/matches/nope/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    assert.equal(missing.status, 404);
  });

  it('concurrent steps stay consistent: one ball each, a valid over sequence', async () => {
    await Promise.all(Array.from({ length: 12 }, () => bowlNextBall('demo')));
    const { body } = await request(app).get('/api/matches/demo/balls?since=0');
    assert.equal(body.balls.length, 13);
    body.balls.forEach((b: { seq: number }, i: number) => assert.equal(b.seq, i + 1));
    const scoreboard = (await request(app).get('/api/matches/demo')).body.scoreboard;
    assert.equal(scoreboard.lastSeq, 13);
  });

  it('start/pause toggle the stored settings', async () => {
    const start = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'start', intervalMs: 300 });
    assert.deepEqual(start.body.simulation, { running: true, intervalMs: 300 });
    const pause = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'pause' });
    assert.equal(pause.body.simulation.running, false);
  });

  it('the runner bowls a running match at its interval, and only one leader bowls', async () => {
    await updateSimSettings('demo', { running: true, intervalMs: 300 });
    const times: number[] = [];
    const off = matchEvents.onBall(() => times.push(Date.now()));
    const a = new SimulationRunner(50);
    const b = new SimulationRunner(50);
    a.start();
    b.start();
    await sleep(2000);
    await Promise.all([a.stop(), b.stop()]);
    await updateSimSettings('demo', { running: false });
    off();

    assert.ok([a.isLeader, b.isLeader].filter(Boolean).length <= 1);
    assert.ok(times.length >= 4 && times.length <= 8, `bowled ${times.length} balls in 2s at 300ms`);
    for (let i = 1; i < times.length; i++) {
      assert.ok(times[i] - times[i - 1] < 3000, 'never more than 3s between balls');
    }
  });
});
