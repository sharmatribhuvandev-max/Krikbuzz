import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { hostname } from 'node:os';
import { WebSocket, WebSocketServer } from 'ws';
import type { Ball } from '../cricket/types.js';
import type { MatchEvent } from '../events.js';
import { ballsSince, getLastSeq } from '../matches/repo.js';

const REPLAY_PAGE = 1000;
const INSTANCE = process.env.INSTANCE_ID ?? hostname();
const HEARTBEAT_MS = 30_000;
// A client this far behind can't keep up; drop it and let it reconnect with its last seq.
const MAX_BUFFERED_BYTES = 1_000_000;

export const ballMessage = (matchId: string, ball: Ball) => JSON.stringify({ type: 'ball', matchId, ...ball });

interface Fan {
  ws: WebSocket;
  matchId: string;
  alive: boolean;
  /** While replaying, live traffic is queued here instead of sent. */
  pending: { seq: number | null; data: string }[] | null;
  /**
   * Highest ball seq sent to this fan. A ball's live event can arrive after the fan's
   * replay already read it from storage (commit, replay, then the event lands), so every
   * ball send checks this: each fan gets each ball exactly once.
   */
  sentSeq: number | null;
}

/** Per-match ordering state: the last seq dispatched and a promise chain that serialises dispatch. */
interface MatchChannel {
  fans: Set<Fan>;
  lastSeq: number | null;
  queue: Promise<void>;
}

/**
 * WebSocket hub at /ws?matchId=<id>&since=<seq>.
 *
 * Reconnect guarantee: a new fan is registered (and starts buffering live balls) before
 * its replay query runs, so nothing published during the replay is lost. After sending
 * every stored ball with seq > since, the buffer is flushed skipping anything already
 * replayed, and the fan goes live. Each fan therefore sees every ball exactly once, in
 * seq order, replayed balls first.
 */
export class Hub {
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  private readonly channels = new Map<string, MatchChannel>();
  private heartbeat?: NodeJS.Timeout;

  attach(server: Server, path = '/ws') {
    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname !== path) {
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.onConnection(ws, url).catch((err) => {
          console.error('[hub] connection failed', err);
          ws.close(1011, 'Server error');
        });
      });
    });
    this.heartbeat = setInterval(() => this.sweep(), HEARTBEAT_MS);
    this.heartbeat.unref();
    return this;
  }

  get connectionCount() {
    let n = 0;
    for (const ch of this.channels.values()) n += ch.fans.size;
    return n;
  }

  close() {
    clearInterval(this.heartbeat);
    for (const client of this.wss.clients) client.terminate();
    this.wss.close();
  }

  /** Entry point for every event, local or from Redis. */
  receive(event: MatchEvent) {
    const ch = this.channels.get(event.matchId);
    if (!ch) return; // nobody watching this match on this instance
    if (event.kind === 'ball') {
      ch.queue = ch.queue.then(() => this.dispatchBall(event.matchId, ch, event.ball)).catch((err) => {
        console.error('[hub] dispatch failed', err);
      });
    } else {
      const data = JSON.stringify(event.message);
      ch.queue = ch.queue.then(() => this.broadcast(ch, null, data));
    }
  }

  private async dispatchBall(matchId: string, ch: MatchChannel, ball: Ball) {
    if (ch.lastSeq !== null && ball.seq <= ch.lastSeq) return; // duplicate (e.g. local + Redis)
    if (ch.lastSeq !== null && ball.seq > ch.lastSeq + 1) {
      // A ball went missing upstream: fill the gap from storage before going on.
      const missing = await ballsSince(matchId, ch.lastSeq, ball.seq - ch.lastSeq - 1);
      for (const b of missing) this.broadcast(ch, b.seq, ballMessage(matchId, b));
    }
    this.broadcast(ch, ball.seq, ballMessage(matchId, ball));
    ch.lastSeq = ball.seq;
  }

  private broadcast(ch: MatchChannel, seq: number | null, data: string) {
    for (const fan of ch.fans) {
      if (fan.pending) fan.pending.push({ seq, data });
      else this.sendBall(fan, seq, data);
    }
  }

  /** Sends a message; for a ball (seq set), only if this fan hasn't had it yet. */
  private sendBall(fan: Fan, seq: number | null, data: string) {
    if (seq !== null) {
      if (fan.sentSeq !== null && seq <= fan.sentSeq) return;
      fan.sentSeq = seq;
    }
    this.send(fan, data);
  }

  private send(fan: Fan, data: string) {
    if (fan.ws.readyState !== WebSocket.OPEN) return;
    if (fan.ws.bufferedAmount > MAX_BUFFERED_BYTES) {
      fan.ws.terminate();
      return;
    }
    fan.ws.send(data);
  }

  private async onConnection(ws: WebSocket, url: URL) {
    const matchId = url.searchParams.get('matchId') ?? '';
    // Handlers go on before any await: a message or close arriving during the lookups
    // below must not be lost (a missed close would leak the fan).
    const fan: Fan = { ws, matchId, alive: true, pending: [], sentSeq: null };
    let closed = false;
    ws.on('pong', () => (fan.alive = true));
    ws.on('close', () => {
      closed = true;
      this.remove(fan);
    });
    ws.on('error', () => ws.terminate());
    ws.on('message', (raw) => {
      fan.alive = true;
      if (raw.toString() === '{"type":"ping"}') ws.send('{"type":"pong"}');
    });

    const sinceRaw = url.searchParams.get('since');
    const since = sinceRaw === null || sinceRaw === '' ? null : Number(sinceRaw);
    if (since !== null && (!Number.isInteger(since) || since < 0)) {
      ws.close(4400, 'since must be a non-negative integer');
      return;
    }
    fan.sentSeq = since; // the fan already has everything up to `since`
    // Also validates the match. Any ball at or below this seq is already committed, so the
    // replay below covers it even if its live event is dropped as a duplicate.
    const storedSeq = matchId ? await getLastSeq(matchId) : null;
    if (storedSeq === null) {
      ws.close(4404, 'Match not found');
      return;
    }

    if (closed) return;
    const ch = this.channel(matchId, storedSeq);
    ch.fans.add(fan);

    // Replay what the fan missed. Without `since` the fan only wants live balls from now.
    let replayedTo = since ?? Number.MAX_SAFE_INTEGER;
    if (since !== null) {
      for (;;) {
        const page = await ballsSince(matchId, replayedTo, REPLAY_PAGE);
        for (const b of page) this.sendBall(fan, b.seq, ballMessage(matchId, b));
        if (page.length) replayedTo = page[page.length - 1].seq;
        if (page.length < REPLAY_PAGE || ws.readyState !== WebSocket.OPEN) break;
      }
    }

    // Go live: flush what arrived during the replay, minus anything already replayed.
    const queued = fan.pending ?? [];
    fan.pending = null;
    for (const item of queued) this.sendBall(fan, item.seq, item.data);
    this.send(
      fan,
      JSON.stringify({ type: 'synced', matchId, seq: since === null ? ch.lastSeq : fan.sentSeq, instance: INSTANCE }),
    );
  }

  private channel(matchId: string, storedSeq: number): MatchChannel {
    let ch = this.channels.get(matchId);
    if (!ch) {
      ch = { fans: new Set(), lastSeq: storedSeq, queue: Promise.resolve() };
      this.channels.set(matchId, ch);
    }
    return ch;
  }

  private remove(fan: Fan) {
    const ch = this.channels.get(fan.matchId);
    ch?.fans.delete(fan);
    // Keep the channel (and its lastSeq) so ordering survives the last fan leaving briefly.
  }

  private sweep() {
    for (const ch of this.channels.values()) {
      for (const fan of ch.fans) {
        if (!fan.alive) {
          fan.ws.terminate();
          ch.fans.delete(fan);
          continue;
        }
        fan.alive = false;
        fan.ws.ping();
      }
    }
  }
}
