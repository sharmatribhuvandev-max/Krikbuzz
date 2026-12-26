import { resetDb } from './helpers.js';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { Redis } from 'ioredis';
import { WebSocket } from 'ws';
import { MatchEvents, matchEvents } from '../src/events.js';
import { getLastSeq, insertBall, updateSimSettings } from '../src/matches/repo.js';
import { startFanout, type Fanout } from '../src/realtime/fanout.js';
import { Hub } from '../src/realtime/hub.js';
import { bowlNextBall } from '../src/sim/simulator.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Msg {
  type: string;
  seq?: number;
  at: number;
}

class TestClient {
  readonly messages: Msg[] = [];
  closeCode: number | null = null;
  private constructor(readonly ws: WebSocket) {
    ws.on('message', (raw) => this.messages.push({ ...JSON.parse(raw.toString()), at: Date.now() }));
    ws.on('close', (code) => (this.closeCode = code));
  }

  static async open(port: number, query: string) {
    const client = new TestClient(new WebSocket(`ws://127.0.0.1:${port}/ws?${query}`));
    await new Promise((resolve, reject) => {
      client.ws.once('open', resolve);
      client.ws.once('error', reject);
    });
    return client;
  }

  get seqs() {
    return this.messages.filter((m) => m.type === 'ball').map((m) => m.seq!);
  }

  async waitFor(pred: (c: TestClient) => boolean, timeoutMs = 5000) {
    const start = Date.now();
    while (!pred(this)) {
      if (Date.now() - start > timeoutMs) throw new Error(`timeout; got seqs ${this.seqs.join(',')}`);
      await sleep(10);
    }
  }

  close() {
    this.ws.close();
  }
}

async function startNode(events: MatchEvents, redisUrl?: string) {
  const server = createServer();
  const hub = new Hub().attach(server);
  const fanout = await startFanout({ hub, events, redisUrl });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { server, hub, fanout, port: (server.address() as AddressInfo).port };
}

async function stopNode(n: { server: Server; hub: Hub; fanout: Fanout }) {
  n.hub.close();
  await n.fanout.close();
  await new Promise((r) => n.server.close(r));
}

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe('WebSocket hub', () => {
  let node: Awaited<ReturnType<typeof startNode>>;

  before(async () => {
    await resetDb();
    await updateSimSettings('demo', { running: false });
    node = await startNode(matchEvents);
  });
  after(() => stopNode(node));

  it('closes with 4404 for an unknown match and 4400 for a bad since', async () => {
    const unknown = await TestClient.open(node.port, 'matchId=nope');
    await unknown.waitFor((c) => c.closeCode !== null);
    assert.equal(unknown.closeCode, 4404);

    const bad = await TestClient.open(node.port, 'matchId=demo&since=-5');
    await bad.waitFor((c) => c.closeCode !== null);
    assert.equal(bad.closeCode, 4400);
  });

  it('fans every ball out to 50 clients, in order, within 1 second', async () => {
    const clients = await Promise.all(range(1, 50).map(() => TestClient.open(node.port, 'matchId=demo')));
    await Promise.all(clients.map((c) => c.waitFor((x) => x.messages.some((m) => m.type === 'synced'))));

    const published = new Map<number, number>();
    const off = matchEvents.onBall((_id, b) => published.set(b.seq, Date.now()));
    const start = (await getLastSeq('demo'))!;
    for (let i = 0; i < 5; i++) {
      await bowlNextBall('demo');
      await sleep(50);
    }
    off();

    const expected = range(start + 1, start + 5);
    await Promise.all(clients.map((c) => c.waitFor((x) => x.seqs.length >= 5)));
    let worst = 0;
    for (const c of clients) {
      assert.deepEqual(c.seqs, expected);
      for (const m of c.messages.filter((x) => x.type === 'ball')) {
        worst = Math.max(worst, m.at - published.get(m.seq!)!);
      }
      c.close();
    }
    assert.ok(worst < 1000, `worst latency ${worst}ms`);
  });

  it('a reconnecting client gets every missed ball in order, then live balls', async () => {
    const before = (await getLastSeq('demo'))!;
    for (let i = 0; i < 8; i++) await bowlNextBall('demo');
    const lastSeen = before + 3; // the fan dropped after this ball

    const client = await TestClient.open(node.port, `matchId=demo&since=${lastSeen}`);
    await client.waitFor((c) => c.messages.some((m) => m.type === 'synced'));
    assert.deepEqual(client.seqs, range(lastSeen + 1, before + 8));
    const synced = client.messages.find((m) => m.type === 'synced')!;
    assert.equal(synced.seq, before + 8);

    for (let i = 0; i < 3; i++) await bowlNextBall('demo');
    await client.waitFor((c) => c.seqs.length === 8);
    assert.deepEqual(client.seqs, range(lastSeen + 1, before + 11));
    // Every replayed ball arrives before the 'synced' marker, every live one after it.
    const syncedIndex = client.messages.indexOf(synced);
    assert.ok(client.messages.slice(0, syncedIndex).every((m) => m.type === 'ball' && m.seq! <= before + 8));
    client.close();
  });

  it('clients joining mid-stream see no gaps and no duplicates', async () => {
    const base = (await getLastSeq('demo'))!;
    const bowling = (async () => {
      for (let i = 0; i < 30; i++) {
        await bowlNextBall('demo');
        await sleep(3);
      }
    })();
    const clients: TestClient[] = [];
    for (let i = 0; i < 15; i++) {
      clients.push(await TestClient.open(node.port, `matchId=demo&since=${base}`));
      await sleep(Math.random() * 15);
    }
    await bowling;
    for (const c of clients) {
      await c.waitFor((x) => x.seqs.length >= 30);
      await sleep(20);
      assert.deepEqual(c.seqs, range(base + 1, base + 30));
      c.close();
    }
  });

  it('fills a gap from storage when a ball event is lost upstream', async () => {
    const client = await TestClient.open(node.port, 'matchId=demo');
    await client.waitFor((c) => c.messages.some((m) => m.type === 'synced'));
    const base = (await getLastSeq('demo'))!;

    // Stored but never published, as if its Redis message was dropped.
    await insertBall('demo', {
      game: 1, innings: 1, over: 0, ballInOver: 1, batter: 'X', bowler: 'Y',
      runsBat: 1, extras: 0, extraType: null, isWicket: false, wicketKind: null,
    });
    await bowlNextBall('demo');
    await client.waitFor((c) => c.seqs.length === 2);
    assert.deepEqual(client.seqs, [base + 1, base + 2]);
    client.close();
  });

  it("doesn't resend a replayed ball whose live event arrives after the fan went live", async () => {
    // Another fan is already watching, so the match channel exists with the older last seq.
    const watcher = await TestClient.open(node.port, 'matchId=demo');
    await watcher.waitFor((c) => c.messages.some((m) => m.type === 'synced'));
    // Ball committed; its event is still on its way (e.g. through Redis) when the fan connects.
    const base = (await getLastSeq('demo'))!;
    const late = await insertBall('demo', {
      game: 1, innings: 1, over: 0, ballInOver: 1, batter: 'X', bowler: 'Y',
      runsBat: 2, extras: 0, extraType: null, isWicket: false, wicketKind: null,
    });
    const client = await TestClient.open(node.port, `matchId=demo&since=${base}`);
    await client.waitFor((c) => c.messages.some((m) => m.type === 'synced'));
    assert.deepEqual(client.seqs, [late.seq], 'replayed from storage');

    matchEvents.emitBall('demo', late); // the late live event
    const next = await bowlNextBall('demo');
    await client.waitFor((c) => c.seqs.includes(next.seq));
    assert.deepEqual(client.seqs, [late.seq, next.seq], 'each ball exactly once');
    await watcher.waitFor((c) => c.seqs.includes(next.seq));
    assert.deepEqual(watcher.seqs, [late.seq, next.seq], 'the live fan still gets the late ball once');
    client.close();
    watcher.close();
  });

  it('answers application-level pings', async () => {
    const client = await TestClient.open(node.port, 'matchId=demo');
    client.ws.send('{"type":"ping"}');
    await client.waitFor((c) => c.messages.some((m) => m.type === 'pong'));
    client.close();
  });
});

describe('Redis fan-out across two instances', async () => {
  const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
  const probe = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 0, retryStrategy: () => null });
  const available = await probe.connect().then(
    () => true,
    () => false,
  );
  probe.disconnect();

  it('delivers a ball bowled on instance A to a fan on instance B', { skip: !available && 'Redis not running' }, async () => {
    await resetDb();
    const a = await startNode(matchEvents, redisUrl); // where the simulator runs
    const b = await startNode(new MatchEvents(), redisUrl); // no local producers at all
    try {
      const fanA = await TestClient.open(a.port, 'matchId=demo');
      const fanB = await TestClient.open(b.port, 'matchId=demo');
      await Promise.all([fanA, fanB].map((f) => f.waitFor((c) => c.messages.some((m) => m.type === 'synced'))));

      const base = (await getLastSeq('demo'))!;
      for (let i = 0; i < 3; i++) await bowlNextBall('demo');
      await fanA.waitFor((c) => c.seqs.length === 3);
      await fanB.waitFor((c) => c.seqs.length === 3);
      assert.deepEqual(fanA.seqs, range(base + 1, base + 3));
      assert.deepEqual(fanB.seqs, range(base + 1, base + 3));
      fanA.close();
      fanB.close();
    } finally {
      await stopNode(a);
      await stopNode(b);
    }
  });
});
