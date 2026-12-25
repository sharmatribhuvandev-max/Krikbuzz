import { resetDb } from './helpers.js';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import request from 'supertest';
import { CommentaryWorker } from '../src/ai/commentary.js';
import { setLlm } from '../src/ai/llm.js';
import { createApp } from '../src/app.js';
import { MemoryRateLimiter } from '../src/chat/rateLimit.js';
import { matchEvents, type MatchEvent } from '../src/events.js';
import { insertBall, updateSimSettings, type NewBall } from '../src/matches/repo.js';
import { bowlNextBall } from '../src/sim/simulator.js';

const app = createApp({ askLimiter: new MemoryRateLimiter(20, 60_000) });

const delivery = (p: Partial<NewBall>): NewBall => ({
  game: 1,
  innings: 1,
  over: 0,
  ballInOver: 1,
  batter: 'Arjun Mehta',
  bowler: 'Gautham Rajan',
  runsBat: 0,
  extras: 0,
  extraType: null,
  isWicket: false,
  wicketKind: null,
  ...p,
});

describe('POST /api/matches/:id/ask', () => {
  before(async () => {
    await resetDb();
    setLlm(null);
    await updateSimSettings('demo', { running: false });
    await insertBall('demo', delivery({ ballInOver: 1, runsBat: 4 }));
    await insertBall('demo', delivery({ ballInOver: 2, runsBat: 6 }));
    await insertBall('demo', delivery({ ballInOver: 3, batter: 'Kabir Rao', runsBat: 2 }));
  });
  after(() => setLlm(null));

  it('answers "who is the top scorer?" from stored balls', async () => {
    const res = await request(app).post('/api/matches/demo/ask').send({ question: 'who is the top scorer?' });
    assert.equal(res.status, 200);
    assert.match(res.body.answer, /Arjun Mehta .* top scorer with 10\* off 2 balls/);
    assert.equal(res.body.source, 'data');
  });

  it('refuses what the data cannot answer', async () => {
    const res = await request(app).post('/api/matches/demo/ask').send({ question: 'What is the weather in Mumbai?' });
    assert.equal(res.status, 200);
    assert.equal(res.body.source, 'refusal');
    assert.match(res.body.answer, /only answer from this match's live data/);
  });

  it('validates input and the match', async () => {
    assert.equal((await request(app).post('/api/matches/demo/ask').send({ question: '  ' })).status, 400);
    assert.equal((await request(app).post('/api/matches/demo/ask').send({})).status, 400);
    assert.equal((await request(app).post('/api/matches/nope/ask').send({ question: 'score?' })).status, 404);
  });

  it('rate limits questions', async () => {
    const limited = createApp({ askLimiter: new MemoryRateLimiter(2, 60_000) });
    const statuses = [];
    for (let i = 0; i < 3; i++) {
      statuses.push((await request(limited).post('/api/matches/demo/ask').send({ question: 'score?' })).status);
    }
    assert.deepEqual(statuses, [200, 200, 429]);
  });
});

describe('live commentary never blocks the feed', () => {
  it('bowls and publishes immediately, then adds commentary to the stored ball', async () => {
    setLlm({
      name: 'slow',
      complete: () => new Promise((r) => setTimeout(() => r('Arjun Mehta and co keep the scoreboard ticking.'), 400)),
    });
    const worker = new CommentaryWorker(matchEvents).start();
    const seen: MatchEvent[] = [];
    const off = matchEvents.subscribe((e) => seen.push(e));

    const t0 = Date.now();
    const ball = await bowlNextBall('demo');
    const bowlTook = Date.now() - t0;
    while (!seen.some((e) => e.kind === 'message' && e.message.type === 'commentary' && e.message.seq === ball.seq)) {
      await new Promise((r) => setTimeout(r, 20));
    }
    off();
    worker.stop();
    setLlm(null);

    assert.ok(bowlTook < 300, `bowling took ${bowlTook}ms despite a 400ms model`);
    const stored = (await request(app).get(`/api/matches/demo/balls?since=${ball.seq - 1}`)).body.balls[0];
    assert.equal(typeof stored.commentary, 'string');
    assert.ok(stored.commentary.length > 0);
  });
});
