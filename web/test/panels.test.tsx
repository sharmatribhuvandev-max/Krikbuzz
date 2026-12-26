import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { renderToString } from 'react-dom/server';
import { AskHistory } from '../src/components/Ask';
import { ChatLog } from '../src/components/Chat';
import { Tabs } from '../src/components/common';
import { LeaderboardTable } from '../src/components/Leaderboard';
import { BucketPicker, PredictionList } from '../src/components/Predict';
import type { ChatMessage, Prediction, User } from '../src/types';

const text = (html: string) => html.replace(/<!-- -->/g, '');

describe('predictions UI', () => {
  const open = { game: 1, innings: 1, over: 2 };

  it('offers three buckets for the open over', () => {
    const html = text(renderToString(<BucketPicker open={open} picked={null} busy={false} onPick={() => {}} />));
    assert.match(html, /Over 3<\/strong>: how many runs/);
    assert.equal(html.match(/aria-pressed="false"/g)?.length, 3);
    assert.doesNotMatch(html, /<fieldset[^>]*disabled/);
    assert.match(html, /10 points for the right range, 3 for the one next to it/);
  });

  it('locks the picker once a bucket is chosen', () => {
    const html = text(renderToString(<BucketPicker open={open} picked="6-10" busy={false} onPick={() => {}} />));
    assert.match(html, /<fieldset[^>]*disabled/);
    assert.match(html, /aria-pressed="true"[^>]*>6–10/);
    assert.match(html, /Locked in: 6–10/);
  });

  it('lists results with points and a pending state', () => {
    const p = (over: number, bucket: Prediction['bucket'], points: number | null, overRuns: number | null): Prediction => ({
      id: over,
      game: 1,
      innings: 1,
      over,
      bucket,
      points,
      overRuns,
      createdAt: '',
    });
    const html = text(renderToString(<PredictionList predictions={[p(0, '0-5', 10, 4), p(1, '11+', 3, 9), p(2, '6-10', null, null)]} />));
    assert.match(html, /13 pts this game/);
    assert.match(html, /4 runs · \+10/);
    assert.match(html, /9 runs · \+3/);
    assert.match(html, /Pending/);
    assert.match(text(renderToString(<PredictionList predictions={[]} />)), /No predictions yet/);
  });
});

describe('leaderboard UI', () => {
  const e = (rank: number, userId: number, points: number) => ({ rank, userId, name: `Fan ${userId}`, points, predictions: 3, exact: 1 });

  it('shows medals, highlights me, and adds my row when I am outside the top list', () => {
    const html = text(renderToString(<LeaderboardTable entries={[e(1, 1, 30), e(2, 2, 20), e(3, 3, 13), e(4, 4, 10)]} me={e(57, 99, 3)} />));
    assert.match(html, /🥇.*🥈.*🥉/s);
    assert.match(html, /<tfoot>.*57.*You.*3/s);

    const inTop = text(renderToString(<LeaderboardTable entries={[e(1, 1, 30), e(2, 2, 20)]} me={e(2, 2, 20)} />));
    assert.match(inTop, /class="me" aria-current="true"/);
    assert.doesNotMatch(inTop, /<tfoot>/);
  });

  it('has an empty state', () => {
    assert.match(renderToString(<LeaderboardTable entries={[]} />), /No scores yet/);
  });
});

describe('chat UI', () => {
  const me: User = { id: 1, email: 'a@b.c', name: 'Asha', role: 'fan' };
  const msgs: ChatMessage[] = [
    { id: 1, matchId: 'demo', userId: 1, name: 'Asha', text: 'Shot!', createdAt: new Date(0).toISOString() },
    { id: 2, matchId: 'demo', userId: 2, name: 'Ravi', text: '<b>not bold</b>', createdAt: new Date(0).toISOString() },
  ];

  it('labels my messages, escapes text, and offers delete only to admins', () => {
    const fan = renderToString(<ChatLog messages={msgs} me={me} />);
    assert.match(fan, /class="mine".*You/s);
    assert.match(fan, /&lt;b&gt;not bold&lt;\/b&gt;/, 'user text is escaped, not rendered as HTML');
    assert.doesNotMatch(fan, /Delete/);
    const admin = renderToString(<ChatLog messages={msgs} me={{ ...me, role: 'admin' }} onDelete={() => {}} />);
    assert.equal(admin.match(/>Delete</g)?.length, 2);
  });

  it('has an empty state', () => {
    assert.match(renderToString(<ChatLog messages={[]} me={null} />), /No messages yet/);
  });
});

describe('ask UI', () => {
  it('labels where each answer came from, newest first', () => {
    const html = text(
      renderToString(
        <AskHistory
          items={[
            { id: 1, question: 'top scorer?', answer: 'Arjun 11*', source: 'data' },
            { id: 2, question: 'career average?', answer: "I can only answer…", source: 'refusal' },
            { id: 3, question: 'mood?', answer: 'Tense.', source: 'llm' },
            { id: 4, question: 'score?' },
          ]}
        />,
      ),
    );
    assert.ok(html.indexOf('score?') < html.indexOf('top scorer?'), 'newest first');
    assert.match(html, /From live match data/);
    assert.match(html, /Can&#x27;t answer from match data/);
    assert.match(html, /AI, checked against match data/);
    assert.match(html, /Thinking…/);
  });
});

describe('tabs', () => {
  it('renders an accessible tablist with only the first panel visible', () => {
    const html = renderToString(
      <Tabs
        label="Match centre"
        tabs={[
          { id: 'a', label: 'Live', content: <p>live</p> },
          { id: 'b', label: 'Chat', badge: 3, content: <p>chat</p> },
        ]}
      />,
    );
    assert.match(html, /role="tablist" aria-label="Match centre"/);
    assert.match(html, /role="tab" id="tab-a" aria-selected="true" aria-controls="panel-a" tabindex="0"/);
    assert.match(html, /role="tab" id="tab-b" aria-selected="false" aria-controls="panel-b" tabindex="-1"/);
    assert.match(html, /id="panel-b" aria-labelledby="tab-b" hidden=""/);
    assert.match(html, /aria-label="3 new"/);
  });
});
