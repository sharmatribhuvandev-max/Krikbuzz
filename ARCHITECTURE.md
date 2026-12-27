# Krikbuzz Live: architecture and walkthrough

## The pieces

```mermaid
flowchart LR
  subgraph Phone["Fan's phone (PWA)"]
    UI[React app] --- SW[Service worker<br/>offline scorecard, push]
  end
  UI -- "HTTPS /api" --> LB[Load balancer]
  UI -- "WebSocket /ws?since=" --> LB
  LB --> A1[Instance 1<br/>API + hub]
  LB --> A2[Instance 2<br/>API + hub]
  A1 & A2 <-- "pub/sub: krikbuzz:match-events" --> R[(Redis)]
  A1 & A2 --> PG[(Postgres<br/>source of truth)]
  A1 -. "leader lock: only one bowls" .- PG
  A1 & A2 -- "commentary, Ask,<br/>summaries, moderation" --> LLM[LLM<br/>Groq / Gemini / OpenRouter]
  A1 -- "wicket alerts" --> PS[Browser push services]
  PS --> SW
```

Every instance runs the same image: the REST API, the WebSocket hub, the ball simulator and the web app.

- **Postgres is the source of truth.** It stores every ball (with its `seq`), users, predictions, chat, innings summaries and push subscriptions.
- **Redis is only a notification path.** If a Redis message is lost, nothing is lost: the hub notices the gap in `seq` and reads the missing balls from Postgres.
- **One instance bowls the `demo` match.** It holds the Postgres advisory lock `krikbuzz:simulator-leader`. If it dies, another instance takes the lock within a second. This failover was tested with 50 connected fans (see [DEPLOY.md](docs/DEPLOY.md)).
- **A ball's life:**
  1. The simulator writes the ball in a transaction. The transaction bumps the match's `last_seq`, which keeps seqs gap-free, and scores the over if this ball ends it.
  2. After commit, it publishes the ball. Fans get it from every instance's hub.
  3. Then, off the live path: the commentary worker writes a line for the ball, the wicket notifier sends pushes, and at the end of an innings the summary is built. The feed never waits for any of these.

## Data model

Postgres, created by the numbered migrations in `server/migrations` (run on start under an advisory lock).

| Table | What it holds | Key points |
|---|---|---|
| `users` | email, name, bcrypt `password_hash`, `role` (`fan` or `admin`) | email is unique; the role is set by the server from `ADMIN_EMAILS` |
| `matches` | id, title, teams, status, `overs_per_innings`, `last_seq`, `sim_running`, `sim_interval_ms` | `last_seq` is the per-match counter behind gap-free seqs; the simulator settings live here so every instance sees them |
| `balls` | one row per delivery: `seq`, `game`, innings, over, ball in over, batter, bowler, runs, extras and type, wicket and kind, `commentary` | primary key `(match_id, seq)`, so "everything after seq N" is one index range scan |
| `predictions` | user, game, innings, over, `bucket`, then `points` and `over_runs` once the over is scored | unique per user and over (a second try is `409`) |
| `chat_messages` | user, text (1–280 chars), `status` (`visible`, `blocked`, `deleted`), moderation reason | blocked messages are kept but never shown |
| `innings_summaries` | the summary JSON (3 highlights, text, its source) per game and innings | unique per innings, so two instances can't write two |
| `push_subscriptions` | browser push endpoint, keys, match, user | removed when the push service answers 404 or 410 |
| `app_settings` | key–value, e.g. generated VAPID keys | |

Nothing derived is stored: the scorecard, run rate, batting and bowling figures and the leaderboard are computed from `balls` and `predictions`, so they can never disagree with them.

## Trade-offs

| Decision | Why | What it costs |
|---|---|---|
| Postgres is the only source of truth; Redis only fans out | A lost Redis message can't lose a ball: the hub sees the `seq` gap and reads Postgres | every replay reads Postgres; at very large scale it needs a cache (see answer 3) |
| Redis pub/sub instead of Redis Streams or Kafka | tiny, no consumer groups or retention to run; replay already comes from Postgres | no replay from Redis itself |
| Simulator leader by Postgres advisory lock | no extra service or coordinator; failover within a second when the lock's connection drops | the simulator shares the API's database connections |
| One image serves web, API, WebSocket and simulator | one service to deploy and scale | the web app can't be put on a CDN separately without a small change |
| Scorecard computed from balls by one pure function, used by server and browser | always consistent, easy to test against cricket rules | recomputed per request; cheap at 20 overs, would need caching for long formats |
| AI off the live path, with templates as the fallback | a slow or failing LLM never delays a ball | commentary may arrive a moment after the ball, or as a plain template line |
| Ask answers from match data first, the LLM only when needed, and its numbers checked | the AI can't invent stats | some questions get "can't answer" rather than a guess |
| JWT, but the user is re-read on every request | stateless across instances, yet a role change or deleted account applies at once | one small query per authenticated request |
| One always-live simulated match | always something to watch and test | no real cricket data feed |

## Walkthrough answers

### 1. How does a reconnecting fan get the balls they missed?

The client remembers the last `seq` it applied and reconnects with `/ws?matchId=demo&since=<seq>`. On the server ([hub.ts](../server/src/realtime/hub.ts)):

1. **The fan is registered before anything is read**, so live balls are **buffered** for it from that moment.
2. **Replay.** Every stored ball with `seq > since` is streamed from Postgres in pages of 1000, in order.
3. **Flush, then live.** Buffered balls are flushed, the hub sends `{"type":"synced"}`, and the fan is live.

Each connection remembers the highest `seq` it has been sent, and the hub never sends a ball at or below it. So a ball that shows up both in the replay and in the buffer (or as a late live event) goes out once. **Every ball arrives exactly once, in order.**

That last rule came from load-testing the live deployment. A ball can be committed, then read by a fan's replay, while its live event is still in transit through Redis. If the fan went live in those few milliseconds, the late event was sent too. A regression test reproduces that race (`doesn't resend a replayed ball…` in [realtime.test.ts](../server/test/realtime.test.ts)).

**The client** ([live.ts](../web/src/live.ts)) adds the mobile-network part:
- it reconnects with exponential backoff and jitter (0.5 s → 10 s), so 100k phones don't come back in lockstep;
- it pings every 20 s and treats 45 s of silence as a dead socket;
- it abandons a socket that hasn't opened within 8 s, which happens behind a proxy whose upstream died;
- if it ever sees a jump in `seq`, it fills the gap over REST (`GET /balls?since=`) before applying the ball.

**Measured on the live Railway deployment (Singapore):** 100 fans, half of them dropped for 5 s and reconnected mid-match, 200 balls replayed. **Every fan ended with every ball, 0 gaps, 0 duplicates.** Live delivery was 95–132 ms median and about 250 ms p99, including a 127 ms round trip from India.

### 2. How do you stop the AI from inventing stats?

The model never computes or recalls a number. **Code computes every number from stored balls. The model may only phrase those numbers, and any output with a number we didn't give it is thrown away.**

| Feature | What the model sees | What is checked before a fan sees it | Fallback |
|---|---|---|---|
| Commentary (one line per ball) | Only that delivery: batter, bowler, runs, extras, wicket | One line. **No number that isn't in the ball.** Agrees with the outcome: a six says six, a wicket says out, a non-wicket never claims one. | Factual template |
| Ask the match | A fact sheet built by code from the current game ([facts.ts](../server/src/ai/facts.ts)) | The common questions (top scorer, score, best bowler, target, who's batting…) are **answered by code, not the model**. Careers, records, other matches and forecasts are **refused before any model call**. An LLM reply must say `CANNOT_ANSWER` when the facts don't cover the question, and **any number not in the fact sheet replaces the answer with a refusal**. The question goes in `<question>` tags, as untrusted text. | Refusal |
| Innings summary | Three highlight lines code already wrote: top scorer, best bowler, most expensive over | A rewrite may **add no number** and must **keep every player and team name**. Checked line by line. | That line's template |
| Chat moderation | The message | Normalised rules run first (leetspeak, spacing, wildcards); the model is a second layer | Rules only; fails open if the model is down |

Every model call has a hard timeout and backs off after a provider 429, so the AI can't slow the match. Tests enforce all of this:
- every number in rule-based answers and summaries must occur in the data;
- 500 simulated balls go through the commentary templates and the validator;
- fake models that invent numbers or drop names have their output rejected.

### 3. What breaks first at 100,000 fans?

**Measured so far:** 100 concurrent fans on one Railway instance (2 vCPU, 1 GB) at about 250 ms p99. **Everything below about 100k is reasoning from this code, not a measurement.** Ranked by what fails first:

1. **Chat fan-out.** Every accepted message goes to every fan of the match ([routes/chat.ts](../server/src/routes/chat.ts) → hub), which is O(messages × fans). At 100k fans, even 1% chatting at the allowed 5 messages per 10 s is about 500 messages/s × 100k sockets = **50 million socket writes per second**. That's long before balls (one per 2 s) are a problem.
   **Fix:** split chat into rooms of about 1,000 fans, show a sample of the rest, and switch on slow mode during peaks. Balls and scores stay a single broadcast.
2. **Reconnect storms hitting Postgres.** A deploy or network blip makes every fan reconnect with `since`, and each reconnect is a `getLastSeq` plus a replay query. The pool is 20 connections per instance, so 100k reconnects queue for seconds even with jittered backoff.
   **Fix:** keep the current game's balls in a per-instance memory ring (they're tiny and append-only) and replay from it. Postgres is then only needed for a fan more than a game behind.
3. **The prediction burst before each over.** Most fans predict in the seconds before an over starts. Each request takes a shared advisory lock and re-reads the current game's balls to work out the open over: 100k such reads in about 2 s.
   **Fix:** keep the open-over state in memory (or Redis), updated by each ball, and insert predictions in batches. The unique constraint still guarantees one per fan per over.
4. **The leaderboard query.** `RANK()` over every prediction in the match, at the end of every over.
   **Fix:** a running totals table updated incrementally when an over is scored. Broadcast only the top 20; each fan fetches their own rank on demand.
5. **Sockets per instance.** Each open WebSocket costs memory, and 1 GB holds tens of thousands at most. The hub already scales out with Redis (G1); 100k fans means about 4–8 instances behind the load balancer. Redis pub/sub sends each ball once per instance, not once per fan, so Redis isn't the bottleneck.
6. **LLM rate limits** on Ask. The commentary load is per match, not per fan, so it's fine. Ask is limited to 10 questions a minute per fan, and the common questions never reach the model.
   **Fix:** cache answers by (normalised question, `last_seq`). Thousands of fans asking "who's the top scorer?" after the same ball get one answer.

**What doesn't break:**
- **Ball fan-out itself.** Each ball is serialised once per instance and written to each socket. Slow sockets with more than 1 MB queued are dropped, then reconnect and replay.
- **The single-writer simulator.** One ball every 2.2 s is trivial for Postgres.

## Bonus features

- **Wicket push notifications** (Web Push with VAPID).
  - The fan taps **Wicket alerts**; the browser subscribes and the server stores the subscription.
  - When a wicket falls, the instance that bowled it sends `WICKET! <batter> <how out>` with the score, **even if the app is closed**.
  - **Security:** subscription endpoints must belong to a real browser push service (Google, Mozilla, Microsoft or Apple). Without that check, anyone could make the server send requests to arbitrary URLs (SSRF).
  - Expired subscriptions (HTTP 404 or 410) are deleted.
  - The VAPID keys are generated once and kept in Postgres, so every instance and restart signs with the same keys.
  - On iPhone, alerts need the app added to the Home Screen; the app explains this.
- **Offline PWA.**
  - The app is installable (manifest, icons including a maskable one).
  - The service worker precaches the app shell, and keeps the last copy of the match and the current game's balls (network first, cache when offline). Opening the app with no network shows the last saved scorecard with a clear "you're offline" note.
  - It catches up through `since` the moment the network is back.
  - Live and personal data (gap fills, predictions, chat, leaderboard) is never served from cache.
- **Voice Ask.**
  - Tap the mic, ask in English (`en-IN`), and the answer is read back aloud.
  - It uses the browser's Web Speech API; the mic is hidden where it isn't supported.
  - The answer goes through exactly the same grounding as typed questions.
