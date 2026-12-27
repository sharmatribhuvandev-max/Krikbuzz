import type { Ball } from './types';

export type FeedStatus = 'connecting' | 'live' | 'reconnecting' | 'offline';

/** The subset of the browser WebSocket the feed uses (so tests can fake it). */
export interface SocketLike {
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  readyState: number;
  send(data: string): void;
  close(): void;
}

export interface ServerMessage {
  type: string;
  [key: string]: unknown;
}

export interface FeedDeps {
  createSocket(url: string): SocketLike;
  /** Every ball after `since`, in order (REST fallback used to fill gaps). */
  fetchBalls(since: number): Promise<Ball[]>;
  isOnline?: () => boolean;
  random?: () => number;
}

const OPEN = 1;
const HEARTBEAT_MS = 20_000;
const STALE_MS = 45_000;
/** Give up on a socket that hasn't opened by then (a proxy hanging on a dead upstream, a captive portal). */
const CONNECT_TIMEOUT_MS = 8_000;
/** With no network, the 'online' event reconnects at once; this slow retry is only a safety net. */
const OFFLINE_RETRY_MS = 30_000;

/**
 * A reconnecting, gap-free ball stream.
 *
 * - Remembers the last seq it delivered and reconnects with `since=<lastSeq>`, so the
 *   server replays everything missed while the phone was off the network.
 * - Delivers each ball exactly once, in seq order: duplicates are dropped and, if a
 *   jump is ever seen, the missing balls are fetched over REST first.
 * - Exponential backoff with jitter (0.5 s → 10 s) so 100k phones don't reconnect in lockstep.
 * - Pings every 20 s and treats 45 s of silence as a dead connection (common on mobile).
 * - Abandons a socket that hasn't opened within 8 s instead of waiting on it forever.
 */
export class LiveFeed {
  private socket: SocketLike | null = null;
  private attempt = 0;
  private stopped = true;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private lastHeard = 0;
  private chain: Promise<void> = Promise.resolve();
  private _status: FeedStatus = 'connecting';

  onBall: (ball: Ball) => void = () => {};
  onMessage: (msg: ServerMessage) => void = () => {};
  onStatus: (status: FeedStatus) => void = () => {};

  constructor(
    private readonly baseUrl: string,
    private readonly matchId: string,
    public lastSeq: number,
    private readonly deps: FeedDeps,
  ) {}

  get status() {
    return this._status;
  }

  start() {
    this.stopped = false;
    this.connect();
    this.heartbeat = setInterval(() => this.checkHeartbeat(), HEARTBEAT_MS);
  }

  stop() {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.clearConnectTimer();
    const s = this.socket;
    this.socket = null;
    s?.close();
  }

  /** Call when the browser comes back online: retry now instead of waiting out the backoff. */
  reconnectNow() {
    if (this.stopped || this.socket?.readyState === OPEN) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.attempt = 0;
    this.connect();
  }

  private setStatus(s: FeedStatus) {
    if (s === this._status) return;
    this._status = s;
    this.onStatus(s);
  }

  private connect() {
    this.reconnectTimer = null;
    // Offline stays 'offline' through retries: flipping to 'reconnecting' and back on every
    // attempt made the screen jump.
    const online = this.deps.isOnline?.() ?? true;
    this.setStatus(!online ? 'offline' : this.attempt === 0 && this.lastHeard === 0 ? 'connecting' : 'reconnecting');
    const url = `${this.baseUrl}/ws?matchId=${encodeURIComponent(this.matchId)}&since=${this.lastSeq}`;
    const socket = this.deps.createSocket(url);
    this.socket = socket;
    this.clearConnectTimer();
    this.connectTimer = setTimeout(() => {
      this.connectTimer = null;
      if (socket === this.socket && socket.readyState !== OPEN) this.forceReconnect();
    }, CONNECT_TIMEOUT_MS);

    socket.onopen = () => {
      if (socket === this.socket) this.clearConnectTimer();
      this.lastHeard = Date.now();
    };
    socket.onmessage = (ev) => {
      if (socket !== this.socket) return;
      this.lastHeard = Date.now();
      let msg: ServerMessage;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      this.handle(msg);
    };
    socket.onclose = () => {
      if (socket !== this.socket) return; // an old socket we replaced
      this.socket = null;
      this.scheduleReconnect();
    };
    socket.onerror = () => socket.close();
  }

  private handle(msg: ServerMessage) {
    if (msg.type === 'ball') {
      const ball = msg as unknown as Ball;
      // Serialise so a gap fetch finishes before later balls are applied.
      this.chain = this.chain.then(() => this.applyBall(ball)).catch(() => this.forceReconnect());
      return;
    }
    if (msg.type === 'synced') {
      this.attempt = 0;
      this.chain = this.chain.then(() => this.setStatus('live'));
      return;
    }
    if (msg.type === 'pong') return;
    this.chain = this.chain.then(() => this.onMessage(msg));
  }

  private async applyBall(ball: Ball) {
    if (ball.seq <= this.lastSeq) return; // already have it
    if (ball.seq > this.lastSeq + 1) {
      const missing = await this.deps.fetchBalls(this.lastSeq);
      for (const b of missing) {
        if (b.seq >= ball.seq) break;
        if (b.seq > this.lastSeq) this.deliver(b);
      }
    }
    if (ball.seq > this.lastSeq) this.deliver(ball);
  }

  private deliver(ball: Ball) {
    this.lastSeq = ball.seq;
    this.onBall(ball);
  }

  private scheduleReconnect() {
    if (this.stopped) return;
    const online = this.deps.isOnline?.() ?? true;
    this.setStatus(online ? 'reconnecting' : 'offline');
    const base = online ? Math.min(10_000, 500 * 2 ** this.attempt) : OFFLINE_RETRY_MS;
    const jitter = 0.5 + (this.deps.random ?? Math.random)() / 2;
    this.attempt++;
    this.reconnectTimer = setTimeout(() => this.connect(), base * jitter);
  }

  private clearConnectTimer() {
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.connectTimer = null;
  }

  private forceReconnect() {
    const s = this.socket;
    this.socket = null;
    s?.close();
    this.scheduleReconnect();
  }

  private checkHeartbeat() {
    const s = this.socket;
    if (!s || s.readyState !== OPEN) return;
    if (Date.now() - this.lastHeard > STALE_MS) {
      this.forceReconnect();
      return;
    }
    s.send('{"type":"ping"}');
  }
}
