import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { renderToString } from 'react-dom/server';
import { buildScoreboard } from '../../server/src/cricket/scoreboard';
import { advance, nextDelivery, replayState } from '../../server/src/sim/engine';
import { seededRng } from '../../server/src/sim/rng';
import { MatchBody } from '../src/components/MatchView';
import type { Ball, MatchInfo } from '../src/types';

const match: MatchInfo = {
  id: 'demo',
  title: 'Mumbai Mavericks vs Chennai Chargers',
  teamA: 'Mumbai Mavericks',
  teamB: 'Chennai Chargers',
  status: 'live',
  oversPerInnings: 5,
};

/** Plays `n` simulated deliveries (the first `withCommentary` of them get a line). */
function play(n: number, withCommentary = 0): Ball[] {
  const rng = seededRng(11);
  const balls: Ball[] = [];
  let s = replayState(match, []);
  for (let i = 0; i < n; i++) {
    const d = nextDelivery(match, s, rng);
    balls.push({ ...d, seq: i + 1, commentary: i < withCommentary ? `Line ${i + 1}` : null, createdAt: '' });
    s = advance(match, s, d);
  }
  return balls;
}

const render = (balls: Ball[]) => {
  const game = balls.at(-1)?.game ?? 1;
  const current = balls.filter((b) => b.game === game);
  return renderToString(
    <MatchBody match={match} balls={current} scoreboard={buildScoreboard(match, current)} status="live" />,
  );
};

describe('match screen rendering', () => {
  it('shows the empty state before the first ball', () => {
    const html = render([]);
    assert.match(html, /The first ball is on its way/);
    assert.match(html, /No deliveries yet this game/);
  });

  it('shows score, crease, this over and the feed mid-innings', () => {
    const balls = play(9, 5);
    const sb = buildScoreboard(match, balls);
    const inn = sb.innings[0];
    const html = render(balls);
    assert.match(html, new RegExp(`${inn.runs}<!-- -->/<!-- -->${inn.wickets}`));
    assert.match(html, /Run rate/);
    assert.match(html, /Batters at the crease/);
    assert.match(html, /Over <!-- -->\d/);
    assert.match(html, /Line 5/, 'stored commentary is shown');
    assert.match(html, /commentary pending/, 'balls awaiting commentary are marked');
    assert.match(html, /aria-live="polite"/);
    assert.doesNotMatch(html, /\b1<!-- --> runs\b/);
  });

  it('shows the chase situation in the second innings and the result at the end', () => {
    let balls = play(400);
    const lastGame = balls.at(-1)!.game;
    // Find a moment in the middle of a chase, and the end of a completed game.
    const chaseIdx = balls.findIndex((b) => b.game === 1 && b.innings === 2 && b.over === 1);
    const chase = render(balls.slice(0, chaseIdx + 1));
    assert.match(chase, /need \d+ from \d+ balls?\./);
    assert.match(chase, /End of innings (<!-- -->)?1/);
    assert.match(chase, /Target/);

    balls = balls.filter((b) => b.game === 1);
    assert.ok(lastGame > 1, 'played past game 1');
    assert.match(render(balls), /🏆.*(won by|tied)/);
  });
});
