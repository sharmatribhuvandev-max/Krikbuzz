#!/usr/bin/env node
// Load test for the live feed: N WebSocket fans on one match, checked for correctness
// (every fan gets every ball once, in order, including after a reconnect) and speed.
//
//   node scripts/loadtest.mjs                                  # 50 fans, 30 s, localhost:4000
//   node scripts/loadtest.mjs --url https://<app>.up.railway.app --clients 50 --duration 60
//
// Options: --url, --match (demo), --clients (50), --duration seconds (30), --churn fraction
// of fans that drop and reconnect with since=<last seq> halfway through (0.2).
// Exits 1 if any fan saw a gap or duplicate, or the p99 delivery time is over 1 s.
// Needs Node 22+ (global fetch and WebSocket).

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, a, i, all) => (a.startsWith('--') ? [...pairs, [a.slice(2), all[i + 1]]] : pairs), []),
);
const url = (args.url ?? 'http://localhost:4000').replace(/\/$/, '');
const matchId = args.match ?? 'demo';
const clients = Number(args.clients ?? 50);
const durationMs = Number(args.duration ?? 30) * 1000;
const churn = Number(args.churn ?? 0.2);
const wsUrl = url.replace(/^http/, 'ws');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (xs, p) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))];
};
const ms = (n) => (Number.isFinite(n) ? `${Math.round(n)} ms` : 'n/a');

// Round trip to the server (best of 5), used to correct for a skewed local clock.
async function roundTrip() {
  let best = Infinity;
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now();
    const res = await fetch(`${url}/api/health`);
    await res.text();
    if (!res.ok) throw new Error(`health check failed: HTTP ${res.status}`);
    best = Math.min(best, performance.now() - t0);
  }
  return best;
}

class Fan {
  constructor(id, since) {
    this.id = id;
    this.since = since; // seq the stream must continue from
    this.seqs = [];
    this.dupes = 0;
    this.gaps = 0;
    this.connects = [];
    this.instances = new Set();
    this.errors = 0;
  }

  open() {
    return new Promise((resolve) => {
      const started = Date.now();
      const last = this.seqs.at(-1) ?? this.since;
      const ws = new WebSocket(`${wsUrl}/ws?matchId=${encodeURIComponent(matchId)}&since=${last}`);
      this.ws = ws;
      let done = false;
      this.replaying = true; // balls before 'synced' are replays of what this fan missed
      const finish = () => {
        if (!done) (done = true), resolve();
      };
      ws.onmessage = (ev) => {
        const msg = JSON.parse(String(ev.data));
        if (msg.type === 'synced') {
          this.replaying = false;
          this.connects.push(Date.now() - started);
          if (msg.instance) this.instances.add(msg.instance);
          finish();
        } else if (msg.type === 'ball') {
          this.onBall(msg);
        }
      };
      ws.onerror = () => {
        this.errors++;
        finish();
      };
      ws.onclose = finish;
    });
  }

  onBall(ball) {
    const last = this.seqs.at(-1) ?? this.since;
    if (ball.seq <= last) return void this.dupes++;
    if (ball.seq !== last + 1) this.gaps++;
    this.seqs.push(ball.seq);
    received.push({ seq: ball.seq, at: Date.now(), createdAt: Date.parse(ball.createdAt), fan: this.id, replay: this.replaying });
  }

  close() {
    this.ws?.close();
  }
}

const received = [];

async function main() {
  console.log(`Load test: ${clients} fans on "${matchId}" at ${url} for ${durationMs / 1000}s (churn ${Math.round(churn * 100)}%)`);
  const rtt = await roundTrip();

  const res = await fetch(`${url}/api/matches/${encodeURIComponent(matchId)}`);
  if (!res.ok) throw new Error(`match ${matchId}: HTTP ${res.status}`);
  const start = (await res.json()).scoreboard.lastSeq;

  const fans = Array.from({ length: clients }, (_, i) => new Fan(i, start));
  const t0 = Date.now();
  await Promise.all(fans.map((f) => f.open()));
  console.log(`connected ${fans.filter((f) => f.connects.length).length}/${clients} in ${ms(Date.now() - t0)}`);

  await sleep(durationMs / 2);
  const churned = fans.slice(0, Math.round(clients * churn));
  if (churned.length) {
    // Drop and stay away for 5 s (missing a couple of balls), then reconnect with since.
    for (const f of churned) f.close();
    await sleep(5000);
    await Promise.all(churned.map((f) => f.open()));
    console.log(`churned ${churned.length} fans: offline 5 s, then reconnected with since=<last seq>`);
  }
  await sleep(Math.max(0, durationMs / 2 - (churned.length ? 5000 : 0)));
  for (const f of fans) f.close();

  // Only balls every fan could have had: up to the lowest final seq any fan reached.
  const finalSeqs = fans.map((f) => f.seqs.at(-1) ?? start);
  const common = Math.min(...finalSeqs);
  const balls = common - start;
  const complete = fans.filter((f) => f.seqs.filter((s) => s <= common).length === balls).length;

  // Live delivery: commit time -> fan. Replays after a reconnect are correct but late by design.
  const live = received.filter((r) => !r.replay);
  const replayed = received.length - live.length;
  // Latency = our receive time minus the server's commit time, which mixes in any offset
  // between the two clocks. The fastest delivery can't beat half a round trip, so if the
  // raw minimum is off from that, the difference is clock offset and is taken out.
  const raw = live.map((r) => r.at - r.createdAt);
  const offset = raw.length ? Math.min(...raw) - rtt / 2 : 0;
  const corrected = Math.abs(offset) > 50;
  const latency = corrected ? raw.map((l) => l - offset) : raw;
  const bySeq = new Map();
  for (const r of live) bySeq.set(r.seq, [...(bySeq.get(r.seq) ?? []), r.at]);
  const spread = [...bySeq.values()].filter((ts) => ts.length > 1).map((ts) => Math.max(...ts) - Math.min(...ts));
  const created = [...new Map(received.map((r) => [r.seq, r.createdAt])).values()].sort((a, b) => a - b);
  const intervals = created.slice(1).map((t, i) => t - created[i]);

  const gaps = fans.reduce((n, f) => n + f.gaps, 0);
  const dupes = fans.reduce((n, f) => n + f.dupes, 0);
  const instances = new Set(fans.flatMap((f) => [...f.instances]));
  const connect = fans.flatMap((f) => f.connects);

  console.log('');
  console.log(`balls bowled during the test  ${balls} (every ${ms(pct(intervals, 0.5))} median, ${ms(Math.max(...intervals))} max)`);
  console.log(`fans with every ball          ${complete}/${clients}${replayed ? ` (${replayed} balls replayed to reconnecting fans)` : ''}`);
  console.log(`gaps / duplicates             ${gaps} / ${dupes}`);
  console.log(`connect → synced              p50 ${ms(pct(connect, 0.5))}, p95 ${ms(pct(connect, 0.95))}`);
  console.log(`round trip to server          ${ms(rtt)}`);
  if (corrected) console.log(`local clock offset            ${ms(offset)} (corrected below)`);
  console.log(`delivery (commit → fan)       p50 ${ms(pct(latency, 0.5))}, p95 ${ms(pct(latency, 0.95))}, p99 ${ms(pct(latency, 0.99))}`);
  console.log(`fan-out spread (first → last) p50 ${ms(pct(spread, 0.5))}, max ${ms(Math.max(...spread))}`);
  if (instances.size) console.log(`instances serving fans        ${[...instances].join(', ')}`);
  const errors = fans.reduce((n, f) => n + f.errors, 0);
  if (errors) console.log(`socket errors                 ${errors}`);

  const ok = balls > 0 && gaps === 0 && dupes === 0 && complete === clients && pct(latency, 0.99) <= 1000;
  console.log(`\n${ok ? 'PASS' : 'FAIL'}`);
  process.exit(ok ? 0 : 1);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
