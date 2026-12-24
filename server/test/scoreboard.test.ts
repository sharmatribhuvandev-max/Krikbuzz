import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildScoreboard, formatOvers, runRate } from '../src/cricket/scoreboard.js';
import type { Ball, MatchInfo } from '../src/cricket/types.js';

const match: MatchInfo = {
  id: 'm1',
  title: 'A vs B',
  teamA: 'A',
  teamB: 'B',
  status: 'live',
  oversPerInnings: 2,
};

let seq = 0;
function ball(p: Partial<Ball> = {}): Ball {
  seq++;
  return {
    seq,
    game: 1,
    innings: 1,
    over: 0,
    ballInOver: 1,
    batter: 'Bat1',
    bowler: 'Bowl1',
    runsBat: 0,
    extras: 0,
    extraType: null,
    isWicket: false,
    wicketKind: null,
    commentary: null,
    createdAt: new Date(0).toISOString(),
    ...p,
  };
}
const legal = (n: number, p: Partial<Ball> = {}) => Array.from({ length: n }, () => ball(p));

describe('formatOvers / runRate', () => {
  it('formats legal balls as overs', () => {
    assert.equal(formatOvers(0), '0.0');
    assert.equal(formatOvers(5), '0.5');
    assert.equal(formatOvers(6), '1.0');
    assert.equal(formatOvers(27), '4.3');
  });

  it('computes run rate per six legal balls', () => {
    assert.equal(runRate(0, 0), 0);
    assert.equal(runRate(10, 6), 10);
    assert.equal(runRate(7, 9), 4.67);
  });
});

describe('buildScoreboard', () => {
  it('reports not_started with no balls', () => {
    const s = buildScoreboard(match, []);
    assert.equal(s.status, 'not_started');
    assert.deepEqual(s.innings, []);
    assert.equal(s.lastSeq, 0);
  });

  it('counts only legal balls towards overs, but every run towards the total', () => {
    const balls = [
      ball({ runsBat: 4 }),
      ball({ extraType: 'wide', extras: 1 }),
      ball({ extraType: 'noball', extras: 1, runsBat: 6 }),
      ball({ runsBat: 1 }),
    ];
    const inn = buildScoreboard(match, balls).innings[0];
    assert.equal(inn.runs, 4 + 1 + 7 + 1);
    assert.equal(inn.legalBalls, 2);
    assert.equal(inn.overs, '0.2');
    assert.equal(inn.runRate, 39);
    assert.deepEqual(inn.extras, { wides: 1, noballs: 1, byes: 0, legbyes: 0, total: 2 });
  });

  it('credits batters and bowlers by cricket rules', () => {
    const balls = [
      ball({ runsBat: 4 }),
      ball({ extraType: 'wide', extras: 2 }), // wide: not faced, charged to bowler
      ball({ extraType: 'noball', extras: 1, runsBat: 6 }), // no-ball: faced, all charged
      ball({ extraType: 'legbye', extras: 2 }), // leg bye: faced, not charged
      ball({ isWicket: true, wicketKind: 'run out' }), // run out: no bowler wicket
      ball({ batter: 'Bat2', isWicket: true, wicketKind: 'bowled' }),
    ];
    const inn = buildScoreboard(match, balls).innings[0];
    const bat1 = inn.batters.find((b) => b.name === 'Bat1')!;
    assert.equal(bat1.runs, 10);
    assert.equal(bat1.balls, 4);
    assert.equal(bat1.fours, 1);
    assert.equal(bat1.sixes, 1);
    assert.equal(bat1.strikeRate, 250);
    assert.equal(bat1.howOut, 'run out');

    const bowl = inn.bowlers[0];
    assert.equal(bowl.runs, 4 + 2 + 7);
    assert.equal(bowl.legalBalls, 4);
    assert.equal(bowl.overs, '0.4');
    assert.equal(bowl.wickets, 1);
    assert.equal(inn.wickets, 2);
  });

  it('completes an innings at the over limit, sets a target, and a chase wins by wickets', () => {
    const first = legal(12, { runsBat: 1 }); // 12 off 2 overs
    const s1 = buildScoreboard(match, first);
    assert.equal(s1.innings[0].complete, true);
    assert.equal(s1.target, 13);
    assert.equal(s1.status, 'live');

    const chase = [...legal(6, { innings: 2, runsBat: 2 }), ball({ innings: 2, runsBat: 1, batter: 'X' })];
    const s2 = buildScoreboard(match, [...first, ...chase]);
    assert.equal(s2.innings[1].runs, 13);
    assert.equal(s2.innings[1].battingTeam, 'B');
    assert.equal(s2.innings[1].complete, true);
    assert.equal(s2.status, 'completed');
    assert.equal(s2.result, 'B won by 10 wickets');
  });

  it('gives a defended total as a win by runs and reports required run rate mid-chase', () => {
    const first = legal(12, { runsBat: 2 }); // 24
    const mid = legal(6, { innings: 2, runsBat: 1 }); // 6 off 1 over, 19 needed off 6
    const live = buildScoreboard(match, [...first, ...mid]);
    assert.equal(live.requiredRunRate, 19);
    assert.equal(live.currentInnings, 2);

    const done = buildScoreboard(match, [...first, ...mid, ...legal(6, { innings: 2 })]);
    assert.equal(done.result, 'A won by 18 runs');
  });

  it('ends an innings at 10 wickets and handles a tie', () => {
    const allOut = legal(10, { isWicket: true, wicketKind: 'bowled' });
    assert.equal(buildScoreboard(match, allOut).innings[0].complete, true);

    const first = legal(12, { runsBat: 1 });
    const second = legal(12, { innings: 2, runsBat: 1 });
    assert.equal(buildScoreboard(match, [...first, ...second]).result, 'Match tied');
  });

  it('scores only the latest game of a looping match', () => {
    const old = legal(3, { game: 1, runsBat: 6 });
    const now = legal(2, { game: 2, runsBat: 1 });
    const s = buildScoreboard(match, [...old, ...now]);
    assert.equal(s.game, 2);
    assert.equal(s.innings[0].runs, 2);
  });
});
