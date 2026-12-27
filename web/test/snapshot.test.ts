import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fresher, readSnapshot, writeSnapshot } from '../src/snapshot';
import type { Ball, MatchInfo } from '../src/types';

const match: MatchInfo = { id: 'demo', title: 'A vs B', teamA: 'A', teamB: 'B', status: 'live', oversPerInnings: 5 };
const ball = (seq: number, game = 1): Ball =>
  ({ type: 'ball', seq, game, innings: 1, over: 0, ballInOver: 1, batter: 'X', bowler: 'Y', runsBat: 1, extras: 0, extraType: null, isWicket: false, wicketKind: null, commentary: null, createdAt: '' }) as Ball;
const balls = (from: number, to: number, game = 1) => Array.from({ length: to - from + 1 }, (_, i) => ball(from + i, game));

class MemoryStorage {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
}

describe('device snapshot (offline scorecard)', () => {
  it('round-trips the last state seen, per match', () => {
    const store = new MemoryStorage();
    writeSnapshot({ match, balls: balls(1, 5) }, store);
    assert.deepEqual(readSnapshot('demo', store)?.balls.map((b) => b.seq), [1, 2, 3, 4, 5]);
    assert.equal(readSnapshot('other', store), null);
  });

  it('ignores corrupt or mismatched data', () => {
    const store = new MemoryStorage();
    store.setItem('krikbuzz.snapshot.demo', '{not json');
    assert.equal(readSnapshot('demo', store), null);
    store.setItem('krikbuzz.snapshot.demo', JSON.stringify({ match: { ...match, id: 'x' }, balls: [] }));
    assert.equal(readSnapshot('demo', store), null);
  });

  it('survives storage that refuses writes', () => {
    assert.doesNotThrow(() =>
      writeSnapshot({ match, balls: [] }, { setItem: () => { throw new Error('QuotaExceededError'); } }),
    );
  });

  it("prefers the device copy when the (cached) network copy is older: the bug where offline showed a stale score", () => {
    // Page loaded at ball 10 (cached by the service worker), the fan then watched live to ball 40.
    const cachedAtLoad = { match, balls: balls(1, 10), lastSeq: 10 };
    const seen = { match, balls: balls(1, 40) };
    const pick = fresher(cachedAtLoad, seen);
    assert.equal(pick.lastSeq, 40);
    assert.equal(pick.balls.length, 40);
  });

  it('prefers the network when it is newer, including a new game of the looping demo', () => {
    const seen = { match, balls: balls(1, 40) };
    assert.equal(fresher({ match, balls: balls(1, 55), lastSeq: 55 }, seen).lastSeq, 55);
    const nextGame = fresher({ match, balls: balls(70, 72, 2), lastSeq: 72 }, seen);
    assert.deepEqual([nextGame.lastSeq, nextGame.balls[0].game], [72, 2]);
    // A brand-new game with no balls yet: the scoreboard's lastSeq still says the network is ahead.
    assert.equal(fresher({ match, balls: [], lastSeq: 69 }, seen).lastSeq, 69);
    assert.equal(fresher({ match, balls: balls(1, 3), lastSeq: 3 }, null).lastSeq, 3);
  });
});
