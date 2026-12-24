import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildScoreboard } from '../src/cricket/scoreboard.js';
import { isLegal, type Ball, type MatchInfo } from '../src/cricket/types.js';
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

/** Plays deliveries in memory until `games` games have finished. */
function play(games: number, seed: number): Ball[] {
  const rng = seededRng(seed);
  const balls: Ball[] = [];
  let state = replayState(match, []);
  while (state.game <= games) {
    const next = nextDelivery(match, state, rng);
    balls.push({ ...next, seq: balls.length + 1, commentary: null, createdAt: '' });
    state = advance(match, state, next);
  }
  return balls;
}

describe('ball simulator engine', () => {
  const balls = play(20, 42);

  it('starts game 1, innings 1, with the openers', () => {
    const s = replayState(match, []);
    assert.equal(s.game, 1);
    assert.equal(s.innings, 1);
    assert.equal(s.striker, 'Arjun Mehta');
    assert.equal(s.nonStriker, 'Kabir Rao');
  });

  it('numbers overs and balls by legal deliveries only', () => {
    let key = '';
    let legal = 0;
    for (const b of balls) {
      const k = `${b.game}/${b.innings}`;
      if (k !== key) [key, legal] = [k, 0];
      assert.equal(b.over, Math.floor(legal / 6), `seq ${b.seq} over`);
      if (isLegal(b)) legal++;
      assert.equal(b.ballInOver, legal - b.over * 6, `seq ${b.seq} ballInOver`);
      assert.ok(b.ballInOver >= 0 && b.ballInOver <= 6);
    }
  });

  it('never lets a bowler bowl consecutive overs', () => {
    const bowlerOf = new Map<string, string>();
    for (const b of balls) bowlerOf.set(`${b.game}/${b.innings}/${b.over}`, b.bowler);
    for (const [k, bowler] of bowlerOf) {
      const [g, i, o] = k.split('/').map(Number);
      if (o > 0) assert.notEqual(bowlerOf.get(`${g}/${i}/${o - 1}`), bowler);
    }
  });

  it('produces complete, correctly-ended games that loop forever', () => {
    for (let game = 1; game <= 20; game++) {
      const s = buildScoreboard(match, balls, game);
      assert.equal(s.status, 'completed', `game ${game} completed`);
      assert.equal(s.innings.length, 2);
      const [first, second] = s.innings;
      assert.ok(first.wickets === 10 || first.legalBalls === 30, 'first innings ends properly');
      // The chase stops the moment the target is reached.
      if (second.runs >= first.runs + 1) {
        const last = balls.filter((b) => b.game === game).at(-1)!;
        const before = second.runs - last.runsBat - last.extras;
        assert.ok(before < first.runs + 1, 'no ball after the winning run');
      }
      assert.ok(s.result);
    }
  });

  it('never sends out a dismissed batter again within an innings', () => {
    const out = new Set<string>();
    let key = '';
    for (const b of balls) {
      const k = `${b.game}/${b.innings}`;
      if (k !== key) [key] = [k, out.clear()];
      assert.ok(!out.has(b.batter), `${b.batter} batting after dismissal (seq ${b.seq})`);
      if (b.isWicket) out.add(b.batter);
    }
  });

  it('replaying stored balls reproduces the live state exactly', () => {
    const rng = seededRng(7);
    const stored: Ball[] = [];
    let live = replayState(match, []);
    for (let i = 0; i < 150; i++) {
      const next = nextDelivery(match, live, rng);
      stored.push({ ...next, seq: i + 1, commentary: null, createdAt: '' });
      live = advance(match, live, next);
      const game = stored.filter((b) => b.game === live.game);
      assert.deepEqual(replayState(match, game.length ? game : stored.filter((b) => b.game === live.game - 1)), live);
    }
  });
});
