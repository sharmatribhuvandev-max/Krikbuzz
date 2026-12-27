import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { LiveFeed, type FeedStatus, type ServerMessage, type SocketLike } from '../src/live';
import type { Ball } from '../src/types';

class FakeSocket implements SocketLike {
  onopen: SocketLike['onopen'] = null;
  onmessage: SocketLike['onmessage'] = null;
  onclose: SocketLike['onclose'] = null;
  onerror: SocketLike['onerror'] = null;
  readyState = 1;
  sent: string[] = [];
  constructor(readonly url: string) {}
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({});
  }
  emit(msg: object) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

const ball = (seq: number): Ball =>
  ({ type: 'ball', seq, game: 1, innings: 1, over: 0, ballInOver: 1, batter: 'A', bowler: 'B', runsBat: 1, extras: 0, extraType: null, isWicket: false, wicketKind: null, commentary: null, createdAt: '' }) as Ball;

const flush = () => new Promise((r) => setImmediate(r));

function setup(lastSeq = 10, opts: { online?: boolean; stored?: Ball[] } = {}) {
  const sockets: FakeSocket[] = [];
  const fetched: number[] = [];
  const feed = new LiveFeed('ws://x', 'demo', lastSeq, {
    createSocket: (url) => {
      const s = new FakeSocket(url);
      sockets.push(s);
      return s;
    },
    fetchBalls: async (since) => {
      fetched.push(since);
      return (opts.stored ?? []).filter((b) => b.seq > since);
    },
    isOnline: () => opts.online ?? true,
    random: () => 1, // no jitter: backoff of exactly 500, 1000, 2000…
  });
  const seqs: number[] = [];
  const statuses: FeedStatus[] = [];
  const messages: ServerMessage[] = [];
  feed.onBall = (b) => seqs.push(b.seq);
  feed.onStatus = (s) => statuses.push(s);
  feed.onMessage = (m) => messages.push(m);
  return { feed, sockets, fetched, seqs, statuses, messages };
}

describe('LiveFeed', () => {
  beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] }));
  afterEach(() => mock.timers.reset());

  it('connects with since=lastSeq and goes live after the replay', async () => {
    const t = setup(10);
    t.feed.start();
    assert.equal(t.sockets[0].url, 'ws://x/ws?matchId=demo&since=10');
    t.sockets[0].emit(ball(11));
    t.sockets[0].emit(ball(12));
    t.sockets[0].emit({ type: 'synced', seq: 12 });
    await flush();
    assert.deepEqual(t.seqs, [11, 12]);
    assert.equal(t.feed.status, 'live');
  });

  it('drops duplicates and stale balls', async () => {
    const t = setup(10);
    t.feed.start();
    for (const s of [9, 10, 11, 11, 12, 12]) t.sockets[0].emit(ball(s));
    await flush();
    assert.deepEqual(t.seqs, [11, 12]);
  });

  it('fills a gap over REST before applying a ball that jumps ahead', async () => {
    const t = setup(10, { stored: [ball(11), ball(12), ball(13), ball(14)] });
    t.feed.start();
    t.sockets[0].emit(ball(13));
    t.sockets[0].emit(ball(14));
    await flush();
    await flush();
    assert.deepEqual(t.fetched, [10]);
    assert.deepEqual(t.seqs, [11, 12, 13, 14]);
  });

  it('reconnects with the last seq it saw, backing off exponentially', async () => {
    const t = setup(10);
    t.feed.start();
    t.sockets[0].emit(ball(11));
    t.sockets[0].emit({ type: 'synced', seq: 11 });
    await flush();

    t.sockets[0].close(); // network drop
    assert.equal(t.feed.status, 'reconnecting');
    mock.timers.tick(499);
    assert.equal(t.sockets.length, 1);
    mock.timers.tick(1);
    assert.equal(t.sockets.length, 2);
    assert.equal(t.sockets[1].url, 'ws://x/ws?matchId=demo&since=11');

    t.sockets[1].close(); // still failing: wait doubles
    mock.timers.tick(999);
    assert.equal(t.sockets.length, 2);
    mock.timers.tick(1);
    assert.equal(t.sockets.length, 3);

    // A successful sync resets the backoff.
    t.sockets[2].emit(ball(12));
    t.sockets[2].emit({ type: 'synced', seq: 12 });
    await flush();
    t.sockets[2].close();
    mock.timers.tick(500);
    assert.equal(t.sockets[3].url, 'ws://x/ws?matchId=demo&since=12');
    assert.deepEqual(t.seqs, [11, 12]);
  });

  it('reports offline when the device has no network, and reconnects at once when it returns', async () => {
    const t = setup(5, { online: false });
    t.feed.start();
    t.sockets[0].close();
    assert.equal(t.feed.status, 'offline');
    t.feed.reconnectNow();
    assert.equal(t.sockets.length, 2);
  });

  it("stays 'offline' without flickering while the device has no network, retrying only every 30 s", () => {
    const net = { online: false };
    const t = setup(5, net);
    t.feed.start();
    for (let i = 0; i < 4; i++) {
      t.sockets.at(-1)!.close(); // each attempt fails while offline
      mock.timers.tick(29_999);
      const before = t.sockets.length;
      mock.timers.tick(1);
      assert.equal(t.sockets.length, before + 1, 'retried after 30 s');
    }
    assert.ok(!t.statuses.includes('reconnecting'), `status flipped: ${t.statuses.join(' > ')}`);
    assert.equal(t.feed.status, 'offline');

    // Network back: the 'online' event reconnects at once (opened offline, so it never
    // connected: 'connecting', no longer 'offline').
    net.online = true;
    t.sockets.at(-1)!.close();
    t.feed.reconnectNow();
    assert.equal(t.feed.status, 'connecting');
    assert.match(t.sockets.at(-1)!.url, /since=5$/);
  });

  it('forwards non-ball messages in order with balls, and pings to keep the socket alive', async () => {
    const t = setup(0);
    t.feed.start();
    t.sockets[0].emit(ball(1));
    t.sockets[0].emit({ type: 'commentary', seq: 1, text: 'A single.' });
    t.sockets[0].emit({ type: 'pong' });
    await flush();
    assert.deepEqual(t.messages, [{ type: 'commentary', seq: 1, text: 'A single.' }]);
    mock.timers.tick(20_000);
    assert.deepEqual(t.sockets[0].sent, ['{"type":"ping"}']);
  });

  it('treats a silent socket as dead and reconnects', async () => {
    const t = setup(0);
    t.feed.start();
    t.sockets[0].onopen?.({});
    mock.timers.tick(60_000); // no traffic at all: declared dead at the 60 s check
    mock.timers.tick(500); // then the first backoff
    assert.ok(t.sockets.length >= 2, 'opened a new socket');
  });

  it('abandons a socket that never opens and tries again', async () => {
    const t = setup(5);
    t.feed.start();
    t.sockets[0].readyState = 0; // stuck CONNECTING, e.g. the proxy is waiting on a dead instance
    mock.timers.tick(7_999);
    assert.equal(t.sockets.length, 1);
    mock.timers.tick(1); // connect timeout
    assert.equal(t.sockets[0].readyState, 3, 'the stuck socket was closed');
    mock.timers.tick(500); // first backoff
    assert.equal(t.sockets.length, 2);
    assert.match(t.sockets[1].url, /since=5$/);
    assert.equal(t.statuses.at(-1), 'reconnecting');
  });

  it('keeps a socket that opens in time', () => {
    const t = setup(0);
    t.feed.start();
    t.sockets[0].readyState = 0;
    mock.timers.tick(3_000);
    t.sockets[0].readyState = 1;
    t.sockets[0].onopen?.({});
    mock.timers.tick(10_000);
    assert.equal(t.sockets.length, 1);
  });

  it('stops cleanly without reconnecting', () => {
    const t = setup(0);
    t.feed.start();
    t.feed.stop();
    mock.timers.tick(60_000);
    assert.equal(t.sockets.length, 1);
  });
});
