import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { answerQuestion, REFUSAL } from '../src/ai/ask.js';
import { CommentaryWorker, generateCommentary, templateCommentary, validateCommentary } from '../src/ai/commentary.js';
import { buildFacts } from '../src/ai/facts.js';
import { numbersInFacts, ungroundedNumbers } from '../src/ai/grounding.js';
import type { LlmClient } from '../src/ai/llm.js';
import type { Ball, MatchInfo } from '../src/cricket/types.js';
import { MatchEvents, type MatchEvent } from '../src/events.js';
import { advance, nextDelivery, replayState } from '../src/sim/engine.js';
import { seededRng } from '../src/sim/rng.js';

const match: MatchInfo = {
  id: 'demo',
  title: 'Mumbai Mavericks vs Chennai Chargers',
  teamA: 'Mumbai Mavericks',
  teamB: 'Chennai Chargers',
  status: 'live',
  oversPerInnings: 5,
};

let seq = 0;
const ball = (p: Partial<Ball>): Ball => ({
  seq: ++seq,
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
  commentary: null,
  createdAt: '',
  ...p,
});

const fakeLlm = (reply: string | (() => Promise<string>)): LlmClient & { calls: number } => {
  const llm = {
    name: 'fake',
    calls: 0,
    async complete() {
      llm.calls++;
      return typeof reply === 'string' ? reply : reply();
    },
  };
  return llm;
};

// 14/1 after 0.5 overs: Arjun 11* (6, 4, 1), Kabir out caught for 0, Vihaan 2*, one wide.
const scenario = [
  ball({ ballInOver: 1, runsBat: 6 }),
  ball({ ballInOver: 2, runsBat: 4 }),
  ball({ ballInOver: 3, runsBat: 1 }),
  ball({ ballInOver: 4, batter: 'Kabir Rao', isWicket: true, wicketKind: 'caught' }),
  ball({ ballInOver: 5, batter: 'Vihaan Desai', runsBat: 2 }),
  ball({ ballInOver: 5, batter: 'Vihaan Desai', extraType: 'wide', extras: 1 }),
];
const facts = buildFacts(match, scenario);

describe('Ask the match: answers from data', () => {
  const cases: [string, RegExp][] = [
    ['Who is the top scorer?', /Arjun Mehta \(Mumbai Mavericks\) is the top scorer with 11\* off 3 balls/],
    ["What's the score?", /Mumbai Mavericks 14\/1 \(0\.5 overs\)/],
    ['who is the best bowler', /Gautham Rajan \(1\/14 in 0\.5 overs\)/],
    ['How did Kabir do?', /Kabir Rao scored 0 off 1 ball, dismissed caught/],
    ['how many runs has arjun mehta scored', /Arjun Mehta scored 11\* off 3 balls with 1 four and 1 six, not out/],
    ['who has hit the most sixes?', /Arjun Mehta has hit the most sixes: 1 six/],
    ['what is the run rate', /scoring at 16\.8 an over/],
    ['how many extras', /1 extras \(1 wides/],
    ['what is the target?', /no target yet/],
    ['who won?', /No result yet/],
    ["who's batting?", /Vihaan Desai 2\* off 1 ball is on strike, with Arjun Mehta 11\* off 3 balls at the other end/],
  ];
  for (const [question, expected] of cases) {
    it(question, async () => {
      const llm = fakeLlm('should not be called');
      const res = await answerQuestion(facts, question, llm);
      assert.equal(res.source, 'data');
      assert.match(res.answer, expected);
      assert.equal(llm.calls, 0, 'data answers never touch the LLM');
      assert.deepEqual(ungroundedNumbers(res.answer, numbersInFacts(facts)), [], 'every number comes from the data');
    });
  }

  it('names a batter who has not faced a ball yet', async () => {
    const res = await answerQuestion(buildFacts(match, [ball({ seq: 1000, ballInOver: 1, runsBat: 0 })]), 'who is batting', null);
    assert.match(res.answer, /Arjun Mehta 0\* off 1 ball is on strike, with Kabir Rao 0\* off 0 balls at the other end/);
  });

  it('says when the match has not started', async () => {
    const res = await answerQuestion(buildFacts(match, []), 'who is the top scorer?', null);
    assert.match(res.answer, /hasn't started/);
  });
});

describe('Ask the match: guardrails', () => {
  it('refuses what the data cannot answer when no LLM is configured', async () => {
    for (const q of ["What is Arjun Mehta's career average?", 'Who won the 2011 World Cup?', 'tell me a joke']) {
      assert.deepEqual(await answerQuestion(facts, q, null), { answer: REFUSAL, source: 'refusal' });
    }
  });

  it('refuses forecasts without asking the LLM', async () => {
    const llm = fakeLlm('Mumbai will surely win');
    assert.equal((await answerQuestion(facts, 'Will Mumbai win this?', llm)).source, 'refusal');
    assert.equal(llm.calls, 0);
  });

  it('rejects an LLM answer containing a number that is not in the data', async () => {
    const llm = fakeLlm('Arjun Mehta has 99 international fifties.');
    const res = await answerQuestion(facts, 'tell me about the openers', llm);
    assert.equal(res.source, 'refusal');
    assert.equal(llm.calls, 1);
  });

  it('passes through a grounded LLM answer and honours CANNOT_ANSWER', async () => {
    const ok = await answerQuestion(facts, 'tell me about the openers', fakeLlm('Arjun Mehta has 11 from 3 balls, while Kabir Rao fell for 0.'));
    assert.equal(ok.source, 'llm');
    const no = await answerQuestion(facts, 'what did the captain have for breakfast', fakeLlm('CANNOT_ANSWER'));
    assert.equal(no.source, 'refusal');
  });

  it('refuses (rather than erroring) when the LLM fails', async () => {
    const res = await answerQuestion(facts, 'describe the mood', fakeLlm(() => Promise.reject(new Error('503'))));
    assert.equal(res.source, 'refusal');
  });
});

describe('ball commentary', () => {
  it('templates are factual for every kind of delivery the simulator produces', () => {
    const rng = seededRng(3);
    let state = replayState(match, []);
    for (let i = 0; i < 500; i++) {
      const next = nextDelivery(match, state, rng);
      const b = { ...next, seq: i + 1, commentary: null, createdAt: '' };
      const line = templateCommentary(b);
      assert.ok(validateCommentary(line, b), `template failed validation: "${line}" for ${JSON.stringify(b)}`);
      state = advance(match, state, next);
    }
  });

  it('rejects LLM lines that invent numbers or contradict the ball', () => {
    const six = ball({ over: 1, ballInOver: 2, runsBat: 6 });
    assert.ok(validateCommentary('Arjun Mehta launches Gautham Rajan for a massive SIX!', six));
    assert.ok(!validateCommentary('Arjun Mehta hits his 3rd six of the day!', six), 'invented count');
    assert.ok(!validateCommentary('Arjun Mehta races to 50 with a six!', six), 'invented milestone');
    assert.ok(!validateCommentary('FOUR! Arjun Mehta pierces the gap.', six), 'wrong outcome');
    assert.ok(!validateCommentary('Arjun Mehta is OUT! What a catch.', six), 'invented wicket');
    assert.ok(!validateCommentary('SIX!\nWhat a shot', six), 'more than one line');

    const out = ball({ over: 1, ballInOver: 3, isWicket: true, wicketKind: 'bowled' });
    assert.ok(validateCommentary('Gautham Rajan knocks back the stumps, Arjun Mehta is bowled!', out));
    assert.ok(!validateCommentary('Arjun Mehta defends solidly outside off.', out), 'missed the wicket');
  });

  it('uses the LLM line when valid and falls back to the template otherwise', async () => {
    const four = ball({ over: 2, ballInOver: 1, runsBat: 4 });
    assert.deepEqual(await generateCommentary(four, fakeLlm('FOUR! Arjun Mehta finds the fence off Gautham Rajan.')), {
      text: 'FOUR! Arjun Mehta finds the fence off Gautham Rajan.',
      source: 'llm',
    });
    assert.equal((await generateCommentary(four, fakeLlm('FOUR! That takes him to 37.'))).source, 'template');
    assert.equal((await generateCommentary(four, null)).source, 'template');
    const hung = fakeLlm(() => new Promise(() => {}));
    const started = Date.now();
    assert.equal((await generateCommentary(four, hung, 200)).source, 'template');
    assert.ok(Date.now() - started < 1000, 'a hung model call is cut off');
  });

  it('the worker comments after the ball is published, stores it and broadcasts it', async () => {
    const events = new MatchEvents();
    const stored = new Map<number, string>();
    const seen: MatchEvent[] = [];
    events.subscribe((e) => seen.push(e));
    const worker = new CommentaryWorker(events, {
      llm: () => fakeLlm(async () => {
        await new Promise((r) => setTimeout(r, 100)); // slow model
        return 'Arjun Mehta takes a quick single.';
      }),
      store: async (_m, s, text) => (stored.set(s, text), true),
    }).start();

    const b = ball({ over: 3, ballInOver: 1, runsBat: 1 });
    const t0 = Date.now();
    events.emitBall('demo', b);
    const publishTook = Date.now() - t0;
    while (!seen.some((e) => e.kind === 'message' && e.message.type === 'commentary')) {
      await new Promise((r) => setTimeout(r, 10));
    }
    worker.stop();

    assert.ok(publishTook < 20, 'publishing the ball does not wait for commentary');
    assert.equal(seen[0].kind, 'ball', 'ball first, commentary after');
    const c = seen.find((e) => e.kind === 'message' && e.message.type === 'commentary');
    assert.ok(c && c.kind === 'message');
    assert.equal(c.message.seq, b.seq);
    assert.equal(stored.get(b.seq), 'Arjun Mehta takes a quick single.');
  });

  it('falls back to templates instantly when the queue is full', async () => {
    const events = new MatchEvents();
    const sources: string[] = [];
    const worker = new CommentaryWorker(events, {
      concurrency: 1,
      maxQueue: 1,
      llm: () => fakeLlm(() => new Promise((r) => setTimeout(() => r('A single to Arjun Mehta.'), 200))),
      store: async (_m, _s, text) => (sources.push(text), true),
    }).start();
    for (let i = 0; i < 5; i++) events.emitBall('demo', ball({ over: 4, ballInOver: 1, runsBat: 1 }));
    await new Promise((r) => setTimeout(r, 50));
    worker.stop();
    assert.ok(sources.length >= 3, 'overflow balls got template commentary without waiting');
  });
});
