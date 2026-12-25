import { resetDb } from './helpers.js';
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { matchEvents, type MatchEvent } from '../src/events.js';
import { updateSimSettings } from '../src/matches/repo.js';
import { bucketFor, pointsFor } from '../src/predictions/scoring.js';
import { bowlNextBall } from '../src/sim/simulator.js';

const app = createApp();

async function fan(email: string) {
  const res = await request(app)
    .post('/api/auth/signup')
    .send({ email, password: 'password123', name: email.split('@')[0] });
  return { token: res.body.token as string, id: res.body.user.id as number };
}

const predict = (token: string, body: object) =>
  request(app).post('/api/matches/demo/predictions').set('Authorization', `Bearer ${token}`).send(body);

describe('prediction scoring rules', () => {
  it('buckets over runs', () => {
    assert.equal(bucketFor(0), '0-5');
    assert.equal(bucketFor(5), '0-5');
    assert.equal(bucketFor(6), '6-10');
    assert.equal(bucketFor(10), '6-10');
    assert.equal(bucketFor(11), '11+');
    assert.equal(bucketFor(36), '11+');
  });

  it('gives 10 for the right bucket, 3 for the neighbouring one, 0 otherwise', () => {
    assert.equal(pointsFor('0-5', 3), 10);
    assert.equal(pointsFor('6-10', 3), 3);
    assert.equal(pointsFor('11+', 3), 0);
    assert.equal(pointsFor('6-10', 8), 10);
    assert.equal(pointsFor('0-5', 8), 3);
    assert.equal(pointsFor('11+', 8), 3);
    assert.equal(pointsFor('0-5', 14), 0);
    assert.equal(pointsFor('6-10', 14), 3);
  });
});

describe('predictions API', () => {
  let alice: { token: string; id: number };

  before(async () => {
    await resetDb();
    await updateSimSettings('demo', { running: false });
    alice = await fan('alice@test.dev');
  });

  it('requires auth and validates the body', async () => {
    const anon = await request(app).post('/api/matches/demo/predictions').send({ innings: 1, over: 0, bucket: '0-5' });
    assert.equal(anon.status, 401);
    for (const body of [
      { innings: 1, over: 0, bucket: '7' },
      { innings: 1, over: -1, bucket: '0-5' },
      { innings: 3, over: 0, bucket: '0-5' },
      { innings: 1, over: 5, bucket: '0-5' }, // demo has 5 overs: 0..4
      { innings: 1, bucket: '0-5' },
    ]) {
      assert.equal((await predict(alice.token, body)).status, 400, JSON.stringify(body));
    }
    const missing = await request(app)
      .post('/api/matches/nope/predictions')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ innings: 1, over: 0, bucket: '0-5' });
    assert.equal(missing.status, 404);
  });

  it('opens the next over and accepts one prediction per fan per over', async () => {
    const open = await request(app).get('/api/matches/demo/predictions').set('Authorization', `Bearer ${alice.token}`);
    assert.deepEqual(open.body.open, { game: 1, innings: 1, over: 0 });

    const ok = await predict(alice.token, { innings: 1, over: 0, bucket: '6-10' });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.prediction.bucket, '6-10');
    assert.equal(ok.body.prediction.points, null);

    const again = await predict(alice.token, { innings: 1, over: 0, bucket: '0-5' });
    assert.equal(again.status, 409);
    assert.equal(again.body.code, 'duplicate');
  });

  it('allows exactly one of many simultaneous predictions for the same over', async () => {
    const bob = await fan('bob@test.dev');
    const results = await Promise.all(
      ['0-5', '6-10', '11+', '0-5', '6-10'].map((bucket) => predict(bob.token, { innings: 1, over: 2, bucket })),
    );
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 409, 409, 409, 409]);
  });

  it('locks an over as soon as its first ball is bowled', async () => {
    const carol = await fan('carol@test.dev');
    await bowlNextBall('demo'); // over 0 starts
    const late = await predict(carol.token, { innings: 1, over: 0, bucket: '0-5' });
    assert.equal(late.status, 409);
    assert.equal(late.body.code, 'locked');

    const open = await request(app).get('/api/matches/demo/predictions').set('Authorization', `Bearer ${carol.token}`);
    assert.deepEqual(open.body.open, { game: 1, innings: 1, over: 1 });
    // Fans can still get in early for later overs and the next innings.
    assert.equal((await predict(carol.token, { innings: 1, over: 1, bucket: '0-5' })).status, 201);
    assert.equal((await predict(carol.token, { innings: 2, over: 0, bucket: '6-10' })).status, 201);
  });

  it('scores an over once it ends and updates the leaderboard live', async () => {
    const fans = await Promise.all(['f0@test.dev', 'f1@test.dev', 'f2@test.dev'].map(fan));
    const buckets = ['0-5', '6-10', '11+'] as const;
    for (const [i, f] of fans.entries()) {
      assert.equal((await predict(f.token, { innings: 1, over: 1, bucket: buckets[i] })).status, 201);
    }

    const events: MatchEvent[] = [];
    const off = matchEvents.subscribe((e) => events.push(e));
    // Bowl until over 1 has finished (6 legal balls, or the innings ending inside it).
    for (let guard = 0; guard < 40; guard++) {
      await bowlNextBall('demo');
      if (events.some((e) => e.kind === 'message' && e.message.type === 'over_result' && e.message.over === 1)) break;
    }
    await new Promise((r) => setTimeout(r, 100)); // leaderboard is broadcast just after commit
    off();

    const balls = (await request(app).get('/api/matches/demo/balls?since=0')).body.balls as {
      innings: number;
      over: number;
      runsBat: number;
      extras: number;
    }[];
    const overRuns = (over: number) =>
      balls.filter((b) => b.innings === 1 && b.over === over).reduce((s, b) => s + b.runsBat + b.extras, 0);

    const result = events.find((e) => e.kind === 'message' && e.message.type === 'over_result' && e.message.over === 1);
    assert.ok(result && result.kind === 'message');
    assert.equal(result.message.runs, overRuns(1));
    assert.equal(result.message.bucket, bucketFor(overRuns(1)));
    assert.ok(events.some((e) => e.kind === 'message' && e.message.type === 'leaderboard'));

    for (const [i, f] of fans.entries()) {
      const mine = await request(app).get('/api/matches/demo/predictions').set('Authorization', `Bearer ${f.token}`);
      const p = mine.body.predictions.find((x: { over: number }) => x.over === 1);
      assert.equal(p.points, pointsFor(buckets[i], overRuns(1)));
      assert.equal(p.overRuns, overRuns(1));
    }

    const board = await request(app).get('/api/matches/demo/leaderboard').set('Authorization', `Bearer ${alice.token}`);
    assert.equal(board.status, 200);
    const entries = board.body.leaderboard as { rank: number; name: string; points: number }[];
    assert.ok(entries.length >= 4);
    for (let i = 1; i < entries.length; i++) {
      assert.ok(entries[i - 1].points >= entries[i].points, 'sorted by points');
      assert.ok(entries[i - 1].rank <= entries[i].rank, 'ranks ascend');
    }
    const top = entries[0];
    assert.equal(top.points, 10, 'someone predicted the exact bucket');
    assert.equal(board.body.me.points, pointsFor('6-10', overRuns(0)));

    const anon = await request(app).get('/api/matches/demo/leaderboard');
    assert.equal(anon.status, 200);
    assert.equal('me' in anon.body, false);
  });
});
