import { resetDb } from './helpers.js';
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import request from 'supertest';
import { numbersIn, numbersInFacts } from '../src/ai/grounding.js';
import type { LlmClient } from '../src/ai/llm.js';
import { pickHighlights, summariseInnings, validateRewrite } from '../src/ai/summary.js';
import { createApp } from '../src/app.js';
import { buildScoreboard } from '../src/cricket/scoreboard.js';
import type { Ball, MatchInfo } from '../src/cricket/types.js';
import { pool } from '../src/db/pool.js';
import { matchEvents, type MatchEvent } from '../src/events.js';
import { updateSimSettings } from '../src/matches/repo.js';
import { publishInningsSummary } from '../src/matches/summaries.js';
import { advance, nextDelivery, replayState } from '../src/sim/engine.js';
import { seededRng } from '../src/sim/rng.js';
import { bowlNextBall } from '../src/sim/simulator.js';

const match: MatchInfo = {
  id: 'demo',
  title: 'Mumbai Mavericks vs Chennai Chargers',
  teamA: 'Mumbai Mavericks',
  teamB: 'Chennai Chargers',
  status: 'live',
  oversPerInnings: 5,
};

/** One full game, played in memory. */
function playGame(seed: number): Ball[] {
  const rng = seededRng(seed);
  const balls: Ball[] = [];
  let state = replayState(match, []);
  while (state.game === 1) {
    const next = nextDelivery(match, state, rng);
    balls.push({ ...next, seq: balls.length + 1, commentary: null, createdAt: new Date().toISOString() });
    state = advance(match, state, next);
  }
  return balls;
}

const fakeLlm = (reply: () => Promise<string>): LlmClient => ({ name: 'fake', complete: reply });

describe('innings summary: picking highlights', () => {
  for (const seed of [1, 7, 42, 99, 123]) {
    it(`gives a headline and exactly 3 grounded highlights for both innings (seed ${seed})`, async () => {
      const balls = playGame(seed);
      const sb = buildScoreboard(match, balls);
      for (const n of [1, 2]) {
        const s = (await summariseInnings(match, balls, n, null))!;
        const inn = sb.innings[n - 1];
        assert.equal(s.highlights.length, 3);
        assert.equal(s.source, 'template');
        assert.equal(s.score, `${inn.runs}/${inn.wickets}`);
        assert.ok(s.headline.includes(s.score), s.headline);
        if (n === 2) assert.ok(s.headline.startsWith(sb.result!), s.headline);
        // Every number in the summary comes from the data: the scorecard, an over's number
        // or an over's total.
        const allowed = numbersInFacts(sb);
        for (let o = 1; o <= match.oversPerInnings; o++) allowed.add(String(o));
        const perOver = new Map<number, number>();
        for (const b of balls.filter((b) => b.innings === n)) perOver.set(b.over, (perOver.get(b.over) ?? 0) + b.runsBat + b.extras);
        for (const runs of perOver.values()) allowed.add(String(runs));
        for (const line of [s.headline, ...s.highlights.map((h) => h.text)]) {
          assert.deepEqual(numbersIn(line).filter((x) => !allowed.has(x)), [], line);
        }
      }
    });
  }

  it('names the top scorer, the best bowler and the most expensive over', () => {
    const balls = playGame(42);
    const inn = buildScoreboard(match, balls).innings[0];
    const picks = pickHighlights(inn, balls.filter((b) => b.innings === 1));
    const top = [...inn.batters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0];
    assert.equal(picks[0].kind, 'batter');
    assert.ok(picks[0].text.startsWith(`${top.name} top-scored with ${top.runs}`), picks[0].text);
    assert.equal(picks[1].kind, 'bowler');
    assert.equal(picks[2].kind, 'over');

    const perOver = new Map<number, number>();
    for (const b of balls.filter((b) => b.innings === 1)) perOver.set(b.over, (perOver.get(b.over) ?? 0) + b.runsBat + b.extras);
    const most = Math.max(...perOver.values());
    assert.ok(picks[2].text.includes(`${most} run`), picks[2].text);
  });

  it('writes plurals properly ("2 sixes", "1 four")', async () => {
    for (const seed of [1, 7, 42, 99, 123, 5, 11]) {
      const balls = playGame(seed);
      for (const n of [1, 2]) {
        const s = (await summariseInnings(match, balls, n, null))!;
        for (const h of s.highlights) {
          assert.doesNotMatch(h.text, /\bsixs\b|\b1 (sixes|fours|runs|wickets|balls)\b/, h.text);
        }
      }
    }
  });

  it('returns nothing for an innings that is still in progress', async () => {
    const balls = playGame(3);
    const firstOver = balls.filter((b) => b.innings === 1 && b.over === 0);
    assert.equal(await summariseInnings(match, firstOver, 1, null), null);
  });
});

describe('innings summary: LLM guardrails', () => {
  const balls = playGame(42);

  it('keeps grounded rewrites', async () => {
    const base = (await summariseInnings(match, balls, 1, null))!;
    const llm = fakeLlm(async () =>
      JSON.stringify({ headline: `What a knock! ${base.headline}`, highlights: base.highlights.map((h) => `Brilliant stuff: ${h.text}`) }),
    );
    const s = (await summariseInnings(match, balls, 1, llm))!;
    assert.equal(s.source, 'llm');
    assert.ok(s.headline.startsWith('What a knock!'));
    assert.ok(s.highlights.every((h) => h.text.startsWith('Brilliant stuff:')));
  });

  it('rejects a rewrite that invents a number or drops a name, item by item', async () => {
    const base = (await summariseInnings(match, balls, 1, null))!;
    const llm = fakeLlm(async () =>
      JSON.stringify({
        headline: `${base.headline} Their best total in 987 matches.`, // invented number
        highlights: ['A great innings from the top order.', base.highlights[1].text.replace(/\.$/, '!'), 'x'.repeat(500)],
      }),
    );
    const s = (await summariseInnings(match, balls, 1, llm))!;
    assert.equal(s.headline, base.headline);
    assert.equal(s.highlights[0].text, base.highlights[0].text, 'dropped the player name');
    assert.equal(s.highlights[1].text, base.highlights[1].text.replace(/\.$/, '!'), 'grounded rewrite kept');
    assert.equal(s.highlights[2].text, base.highlights[2].text, 'too long');
  });

  it('falls back to templates when the LLM fails or returns junk', async () => {
    const base = (await summariseInnings(match, balls, 2, null))!;
    for (const reply of [async () => { throw new Error('down'); }, async () => 'not json at all']) {
      const s = (await summariseInnings(match, balls, 2, fakeLlm(reply)))!;
      assert.deepEqual(s, base);
    }
  });

  it('validateRewrite allows fewer numbers but never new ones', () => {
    const original = { text: 'Arjun Mehta top-scored with 23 off 14 balls.', names: ['Arjun Mehta'] };
    assert.ok(validateRewrite('Arjun Mehta lit it up, 23 off 14!', original));
    assert.ok(validateRewrite('Arjun Mehta led the way.', original));
    assert.ok(!validateRewrite('Arjun Mehta made 24 off 14.', original));
    assert.ok(!validateRewrite('The opener made 23 off 14.', original));
    assert.ok(!validateRewrite(42, original));
  });
});

describe('innings summary: storage, broadcast and API', () => {
  const app = createApp();

  before(async () => {
    await resetDb();
    await updateSimSettings('demo', { running: false });
  });

  it('is published once when the simulator ends an innings, and served over REST', async () => {
    const events: MatchEvent[] = [];
    const off = matchEvents.subscribe((e) => events.push(e));
    const summaryEvent = () =>
      events.find((e) => e.kind === 'message' && e.message.type === 'innings_summary') as
        | Extract<MatchEvent, { kind: 'message' }>
        | undefined;
    try {
      let ball: Ball;
      do ball = await bowlNextBall('demo', seededRng(5));
      while (ball.innings === 1 && !summaryEvent() && events.filter((e) => e.kind === 'ball').length < 200);
      for (let i = 0; i < 50 && !summaryEvent(); i++) await new Promise((r) => setTimeout(r, 20));
    } finally {
      off();
    }
    const msg = summaryEvent();
    assert.ok(msg, 'innings_summary broadcast');
    const summary = msg.message.summary as { innings: number; highlights: unknown[]; game: number };
    assert.equal(summary.innings, 1);
    assert.equal(summary.highlights.length, 3);

    // A second attempt (another instance, a retry) writes and broadcasts nothing.
    assert.equal(await publishInningsSummary('demo', 1, 1, null), null);

    const res = await request(app).get('/api/matches/demo/summaries');
    assert.equal(res.status, 200);
    assert.equal(res.body.game, 1);
    assert.equal(res.body.summaries.length, 1);
    assert.deepEqual(res.body.summaries[0], msg.message.summary);
  });

  it('rebuilds a missing summary from the balls once the innings is 20 s old', async () => {
    await pool.query('DELETE FROM innings_summaries');
    const fresh = await request(app).get('/api/matches/demo/summaries?game=1');
    assert.equal(fresh.body.summaries.length, 0, 'leaves a just-finished innings to its publisher');

    await pool.query("UPDATE balls SET created_at = created_at - interval '1 minute'");
    const res = await request(app).get('/api/matches/demo/summaries?game=1');
    assert.equal(res.body.summaries.length, 1);
    assert.equal(res.body.summaries[0].source, 'template');
  });

  it('validates the game and the match', async () => {
    assert.equal((await request(app).get('/api/matches/demo/summaries?game=0')).status, 400);
    assert.equal((await request(app).get('/api/matches/nope/summaries')).status, 404);
    const none = await request(app).get('/api/matches/demo/summaries?game=99');
    assert.deepEqual(none.body, { game: 99, summaries: [] });
  });
});
