import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { renderToString } from 'react-dom/server';
import { InningsSummaries, visibleSummaries } from '../src/components/Summaries';
import type { InningsSummary } from '../src/types';

const text = (html: string) => html.replace(/<!-- -->/g, '');

const summary = (game: number, innings: number, over: Partial<InningsSummary> = {}): InningsSummary => ({
  matchId: 'demo',
  game,
  innings,
  battingTeam: innings === 1 ? 'Mumbai Mavericks' : 'Chennai Chargers',
  score: '47/3',
  overs: '5.0',
  runRate: 9.4,
  headline: `Headline ${game}.${innings}`,
  highlights: [
    { kind: 'batter', text: 'Arjun Mehta top-scored with 23 off 14 balls.' },
    { kind: 'bowler', text: 'Yash Thakur took 2 for 9 in 2.0 overs.' },
    { kind: 'over', text: 'The 4th over, bowled by Dev Iyer, was the most expensive: 14 runs.' },
  ],
  source: 'template',
  ...over,
});

describe('innings summaries', () => {
  it("shows this game's summaries, newest first", () => {
    const all = [summary(3, 1), summary(2, 2), summary(3, 2), summary(2, 1)];
    assert.deepEqual(visibleSummaries(all, 3).map((s) => `${s.game}.${s.innings}`), ['3.2', '3.1']);
  });

  it("keeps the last game's result up until the new game has a summary", () => {
    const all = [summary(2, 1), summary(2, 2)];
    assert.deepEqual(visibleSummaries(all, 3).map((s) => `${s.game}.${s.innings}`), ['2.2']);
    assert.deepEqual(visibleSummaries(all, 4), [], 'older games are not shown');
    assert.deepEqual(visibleSummaries([], 1), []);
  });

  it('renders the headline, score and exactly the 3 highlights in order', () => {
    const html = text(renderToString(<InningsSummaries summaries={[summary(1, 1)]} game={1} />));
    assert.match(html, /Innings break/);
    assert.match(html, /Mumbai Mavericks 47\/3 \(5\.0 ov\)/);
    assert.match(html, /Headline 1\.1/);
    const items = [...html.matchAll(/<li data-kind="(\w+)">/g)].map((m) => m[1]);
    assert.deepEqual(items, ['batter', 'bowler', 'over']);
  });

  it('labels the end of the match and a previous game', () => {
    assert.match(text(renderToString(<InningsSummaries summaries={[summary(1, 2)]} game={1} />)), /Match summary/);
    assert.match(text(renderToString(<InningsSummaries summaries={[summary(1, 2)]} game={2} />)), /Last game/);
  });

  it('renders nothing without summaries', () => {
    assert.equal(renderToString(<InningsSummaries summaries={[]} game={1} />), '');
  });
});
