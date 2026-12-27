import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { FeedStatus } from '../src/live';
import { nextShownStatus } from '../src/shownStatus';

const replay = (seq: FeedStatus[], start: FeedStatus = 'connecting') => {
  let shown = start;
  return seq.map((s) => (shown = nextShownStatus(shown, s)));
};

describe('status shown on screen', () => {
  it('holds "offline" steady while the network flaps, until the feed is live again', () => {
    // Airplane mode on a phone: online/offline events bounce while every retry fails.
    const shown = replay(['live', 'offline', 'reconnecting', 'offline', 'connecting', 'reconnecting', 'offline', 'live']);
    assert.deepEqual(shown, ['live', 'offline', 'offline', 'offline', 'offline', 'offline', 'offline', 'live']);
  });

  it('follows the feed normally when it has not gone offline', () => {
    assert.deepEqual(replay(['connecting', 'live', 'reconnecting', 'live']), ['connecting', 'live', 'reconnecting', 'live']);
  });
});
