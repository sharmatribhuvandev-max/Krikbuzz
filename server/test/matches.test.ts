import { resetDb } from './helpers.js';
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { insertBall, type NewBall } from '../src/matches/repo.js';

const app = createApp();

const delivery = (p: Partial<NewBall> = {}): NewBall => ({
  game: 1,
  innings: 1,
  over: 0,
  ballInOver: 1,
  batter: 'Rohan',
  bowler: 'Karthik',
  runsBat: 0,
  extras: 0,
  extraType: null,
  isWicket: false,
  wicketKind: null,
  ...p,
});

describe('matches API', () => {
  before(resetDb);

  it('lists the seeded demo match with a scoreboard', async () => {
    const res = await request(app).get('/api/matches');
    assert.equal(res.status, 200);
    const demo = res.body.matches.find((m: { id: string }) => m.id === 'demo');
    assert.ok(demo, 'demo match exists');
    assert.equal(demo.status, 'live');
    assert.equal(demo.scoreboard.status, 'not_started');
  });

  it('assigns increasing, gap-free seqs even to concurrent inserts', async () => {
    const inserted = await Promise.all(
      Array.from({ length: 20 }, (_, i) => insertBall('demo', delivery({ ballInOver: (i % 6) + 1 }))),
    );
    const seqs = inserted.map((b) => b.seq).sort((a, b) => a - b);
    assert.deepEqual(seqs, Array.from({ length: 20 }, (_, i) => i + 1));
  });

  it('GET /balls?since returns every later ball in seq order', async () => {
    const all = await request(app).get('/api/matches/demo/balls');
    assert.equal(all.status, 200);
    assert.equal(all.body.balls.length, 20);

    const res = await request(app).get('/api/matches/demo/balls?since=15');
    assert.deepEqual(
      res.body.balls.map((b: { seq: number }) => b.seq),
      [16, 17, 18, 19, 20],
    );
    const ball = res.body.balls[0];
    for (const key of ['seq', 'innings', 'over', 'ballInOver', 'batter', 'bowler', 'runsBat', 'isWicket']) {
      assert.ok(key in ball, `ball has ${key}`);
    }

    const none = await request(app).get('/api/matches/demo/balls?since=20');
    assert.deepEqual(none.body, { balls: [] });

    const page = await request(app).get('/api/matches/demo/balls?since=0&limit=3');
    assert.equal(page.body.balls.length, 3);
  });

  it('rejects a bad since and an unknown match', async () => {
    assert.equal((await request(app).get('/api/matches/demo/balls?since=-1')).status, 400);
    assert.equal((await request(app).get('/api/matches/demo/balls?since=abc')).status, 400);
    assert.equal((await request(app).get('/api/matches/nope/balls')).status, 404);
    assert.equal((await request(app).get('/api/matches/nope')).status, 404);
  });

  it('GET /api/matches/:id returns the live scoreboard', async () => {
    await insertBall('demo', delivery({ ballInOver: 1, over: 3, runsBat: 6 }));
    const res = await request(app).get('/api/matches/demo');
    assert.equal(res.status, 200);
    const inn = res.body.scoreboard.innings[0];
    assert.equal(inn.runs, 6);
    assert.equal(inn.legalBalls, 21);
    assert.equal(inn.overs, '3.3');
    assert.equal(res.body.scoreboard.lastSeq, 21);
  });
});
