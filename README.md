# Krikbuzz Live

A real-time cricket match centre: live scoreboard, ball-by-ball feed, over predictions, leaderboard, fan chat and "Ask the match", driven by an always-live simulated match (`demo`).

**Live:** https://krikbuzzserver-production-5107e489.up.railway.app (the `demo` match is always on; open it on your phone and add it to your Home Screen)

- **[ARCHITECTURE.md](ARCHITECTURE.md):** the architecture diagram, data model and trade-offs, plus walkthrough answers on reconnect replay, how the AI is kept from inventing stats, and what breaks first at 100,000 fans.
- **[docs/DEPLOY.md](docs/DEPLOY.md):** deployment (Railway), every environment variable, and the two-instance stack.

| Requirement | Where |
|---|---|
| M1 auth and roles | [Auth and roles](#auth-and-roles) |
| M2 live feed and scorecard | [Data model and scoring](#data-model-and-scoring), [Ball simulator](#ball-simulator) |
| M3 realtime and reconnect replay | [Realtime](#realtime-websocket-at-wsmatchididsinceseq), [Load test](#load-test) |
| M4 predictions and leaderboard | [Predictions and leaderboard](#predictions-and-leaderboard) |
| M5 fan chat | [Fan chat](#fan-chat) |
| M6 AI commentary and Ask | [AI](#ai-commentary-and-ask-the-match) |
| M7 product quality | [Web app](#web-app-web) |
| G1 2 instances with Redis | [Realtime](#realtime-websocket-at-wsmatchididsinceseq), [docs/DEPLOY.md](docs/DEPLOY.md) |
| G2 innings summary | [AI](#ai-commentary-and-ask-the-match) |
| Bonus: wicket push, offline PWA, voice Ask | [Bonus features](#bonus-features) |

## Test logins
On the live site, sign in with:

| Role | Email | Password |
|---|---|---|
| Fan | `fan@krikbuzz.test` | `KrikbuzzFan#2026` |

Or sign up with any email: new accounts are fans. Locally, any email listed in `ADMIN_EMAILS` (see `.env.example`) becomes an admin when it signs up.

## Feature status
| Feature | Status | Notes |
|---|---|---|
| M1 auth and roles | Done | bcrypt, JWT Bearer, `fan` / `admin` |
| M2 live feed and scorecard | Done | always-live `demo` match, a ball every 2.2 s, looping |
| M3 realtime and reconnect replay | Done | `since` replay, exactly-once per connection; load-tested live with 50 fans on 2 instances, 0 gaps, 0 duplicates |
| M4 predictions and leaderboard | Done | locks at the over's first ball; 10 points exact, 3 for a neighbouring bucket |
| M5 fan chat | Done | AI moderation with a word-list fallback, rate limit, admin delete |
| M6 AI commentary and Ask | Done | grounded in match data; numbers checked; template fallback |
| M7 product quality | Done | mobile-first, loading/error/empty states, accessibility, dark mode |
| G1 2 instances with Redis | Done | running on Railway with 2 replicas |
| G2 innings summary | Done | 3 highlights per innings, AI rewrite checked against the data |
| Wicket push alerts | Done | on iPhone only after "Add to Home Screen" (an iOS rule); Chrome may label frequent alerts as possible spam |
| Offline PWA | Done | last scorecard offline, catches up on reconnect |
| Voice Ask | Done | needs a browser with speech recognition (Chrome, Edge, Safari); not Firefox |

## Stack
- **API + WebSocket hub:** Node 24, TypeScript, Express, `ws`
- **Storage:** Postgres (users, balls, predictions, chat), the source of truth; Redis pub/sub for multi-instance fan-out
- **Web:** React 19, bundled with esbuild, mobile-first (served by the API, so one service to deploy)
- **AI:** any OpenAI-compatible LLM (Groq, Gemini or OpenRouter) for commentary, Q&A, summaries and moderation, with deterministic fallbacks
- **PWA:** service worker for the offline scorecard and Web Push wicket alerts (VAPID, `web-push`)

## Run locally
```bash
cp .env.example .env
npm install
npm run db:up        # Postgres + Redis in Docker
npm run build -w web # build the web app once (or: npm run dev:web to rebuild on change)
npm run dev          # API + web on http://localhost:4000 (runs migrations on start)
npm test             # server and web test suites
npm run loadtest     # 50 WebSocket fans against localhost:4000 (see "Load test")
```

`server/test/contract.test.ts` checks the assignment's API contract end to end in one file: every endpoint, status code and message shape below, over a real HTTP server and WebSocket.

## Deploy
One Docker image serves the web app, the API and the WebSocket hub. It needs Postgres, plus Redis to run more than one instance. [docs/DEPLOY.md](docs/DEPLOY.md) has the Railway steps, every environment variable, and a local two-instance stack behind nginx:
```bash
docker compose --profile full up -d --build   # 2 instances + nginx on http://localhost:8080
```

## API contract
| Method | Path | Notes |
|--------|------|-------|
| GET | `/api/health` | `{ "status": "ok" }` |
| POST | `/api/auth/signup` | `{email, password, name}` → `201 { token, user }`; `409` if email taken |
| POST | `/api/auth/login` | `{email, password}` → `{ token, user }`; `401` on bad credentials |
| GET | `/api/auth/me` | Bearer token → `{ user }` |
| GET | `/api/matches` | `{ matches: [{ id, title, teamA, teamB, status, oversPerInnings, scoreboard }] }` |
| GET | `/api/matches/:id` | `{ match, scoreboard }` |
| GET | `/api/matches/:id/balls?since=<seq>` | `{ balls: [...] }`: every ball with `seq > since`, in order (optional `limit`) |
| POST | `/api/matches/:id/predictions` | Auth. `{ innings, over, bucket }`, bucket `0-5` \| `6-10` \| `11+`, `over` 0-based → `201 { prediction }`; `409 { code: "locked" }` once the over has started, `409 { code: "duplicate" }` on a second prediction |
| GET | `/api/matches/:id/predictions` | Auth. `{ open: { game, innings, over }, predictions }`: the over open for predictions now and the fan's own predictions |
| GET | `/api/matches/:id/leaderboard` | `{ leaderboard: [{ rank, userId, name, points, predictions, exact }], me? }` (`me` when a token is sent) |
| POST | `/api/matches/:id/chat` | Auth. `{ text }` (1–280 chars) → `201 { message }`; `422` if moderation blocks it; `429` + `Retry-After` past 5 messages / 10 s |
| GET | `/api/matches/:id/chat?limit=&before=` | `{ messages }`: recent visible messages, oldest first |
| POST | `/api/matches/:id/ask` | `{ question }` → `{ answer, source }`, source `data` \| `llm` \| `refusal`; 10 questions a minute per fan or IP |
| DELETE | `/api/matches/:id/chat/:messageId` | **Admin only.** Hides a message → `204` |
| GET | `/api/matches/:id/summaries?game=<n>` | `{ game, summaries: [{ innings, battingTeam, score, overs, headline, highlights: [3 × { kind, text }], source }] }` for each completed innings; defaults to the current game |
| POST | `/api/matches/:id/simulate` | **Admin only.** `{ action: "step" \| "start" \| "pause", intervalMs? }` → `{ simulation, ball? }` |

## Realtime: WebSocket at `/ws?matchId=<id>&since=<seq>`
Server → client messages (JSON):
- `{ "type": "ball", "matchId", "seq", ...ball }`: one per delivery, `seq` strictly increasing.
- `{ "type": "synced", "matchId", "seq", "instance" }`: the replay is done; everything after this is live.
- Other live messages: `commentary` (`seq`, `text`), `over_result`, `leaderboard`, `chat`, `innings_summary` (`summary`).
- `{ "type": "pong" }`: reply to a client's `{ "type": "ping" }` (the server also sends WebSocket pings every 30 s and drops dead sockets).

Close codes: `4404` unknown match, `4400` invalid `since`.

**How a reconnecting fan gets missed balls.** The client remembers the last `seq` it saw and reconnects with `since=<seq>`.
1. The server registers the socket first, so it starts **buffering** live balls straight away.
2. It then streams every stored ball with `seq > since` from Postgres, in pages of 1000.
3. It flushes the buffer, skipping anything the replay already covered, sends `synced`, and goes live.

Because the buffer starts before the replay query, a ball bowled mid-replay is either in the query result or in the buffer, and never sent twice. Without `since`, the fan gets live balls only (the scoreboard comes from `GET /api/matches/:id`, whose `lastSeq` it can pass as `since`).

**Ordering and gap repair.** The hub dispatches each match's balls through one promise chain. A ball whose `seq` it has already sent is dropped. A ball that jumps ahead (an event lost upstream) triggers a fetch of the missing balls from Postgres before the ball is sent. Postgres is always the source of truth; the event path is only a fast notification.

**Fan-out.** Each ball is serialised once and written to every socket of the match. A socket with more than 1 MB queued is dropped, and it can reconnect with `since`.

**Two or more instances (G1).** Set `REDIS_URL`. Each instance publishes its local events to the Redis channel `krikbuzz:match-events` and feeds its hub from that channel, so a fan on any instance sees the same stream. Try it locally:
```bash
REDIS_URL=redis://localhost:6379 PORT=4001 npm run dev -w server
REDIS_URL=redis://localhost:6379 PORT=4002 npm run dev -w server
```
Only one of them bowls (simulator leader lock, see below).
Or run the production setup: `docker compose --profile full up -d --build` puts `app1` and `app2` behind nginx on port 8080. Each response says which instance served it (`x-served-by`), and so does the WebSocket `synced` message (`instance`). In the failover test, fans of a stopped instance resumed on the other one with no gaps or duplicates (see [docs/DEPLOY.md](docs/DEPLOY.md)).

## Predictions and leaderboard
- **When.** Fans predict the runs for an over that hasn't started: the next over, a later one, or the first over of the next innings. `GET /predictions` returns the open over.
- **Locking.** A prediction is rejected with `409 locked` once any ball of that over is stored. The check runs under a *shared* advisory lock that the bowler takes *exclusively*, so predictions never block each other, and "has this over started?" can't change between the check and the insert.
- **One per fan per over.** Enforced by a unique constraint `(match, game, innings, over, user)`, not by a read-then-write in the API. Five simultaneous requests give exactly one `201`.
- **Scoring.** The ball that ends an over (its 6th legal ball, or the end of the innings) scores that over's predictions *in the same transaction*. The over's runs include extras: 10 points for the right bucket, 3 for the neighbouring bucket, 0 otherwise.
- **Live leaderboard.** After the commit, the hub broadcasts `{ "type": "over_result", innings, over, runs, bucket }` and `{ "type": "leaderboard", leaderboard }` to every fan of the match. Standings are match-wide, and ties share a rank.

## Fan chat
- **Realtime.** An accepted message is stored, then broadcast to the match as `{ "type": "chat", message }` (deletions as `{ "type": "chat_deleted", id }`) over the same WebSocket and Redis fan-out as balls.
- **Rate limit: 5 messages per 10 s per fan, sliding window.** It counts attempts, so spamming abuse doesn't get extra tries (or burn LLM calls). With `REDIS_URL` set, the limit is an atomic Lua script on a Redis sorted set, shared by every instance; otherwise it lives in memory.
- **Moderation, in two layers:**
  1. *Rules* (always on, microseconds): an English and Hindi/Hinglish abuse list plus threat patterns, matched after undoing leetspeak (`b!tch`, `ch00tiya`), stretched letters (`fuuuck`), spaced letters (`f u c k`) and `*` masking. Ambiguous words (`bc`, `idiot`) are left to the LLM, so cricket talk like "shut up and watch", "bc that over" or "Scunthorpe" isn't blocked.
  2. *LLM*, only when a key is set: classifies harassment, hate, threats, sexual content and spam, while allowing banter and criticism of play. The message is passed as untrusted data inside `<message>` tags (tag-injection stripped), and the reply must be JSON. If the model times out (2.5 s) or errors, the message is allowed: the rules have already run, and chat stays up.
- Blocked messages get `422` and are stored hidden, with the reason and which layer blocked them, for review.

## AI: commentary and "Ask the match"
The LLM is optional: without a key, commentary uses templates and Ask answers from the scorecard alone.

Any OpenAI-compatible provider works. Set `LLM_PROVIDER` to `groq` (the default), `gemini` or `openrouter`, plus `LLM_API_KEY`, and optionally `LLM_MODEL`. You can also use `LLM_BASE_URL` for any other endpoint. `GROQ_API_KEY` on its own still works.

 Every AI path is built so the model **cannot put a number in front of a fan that isn't in our stored data**.

**Commentary: one line per ball, never blocking the feed.**
- The ball is committed and published first. `CommentaryWorker` picks it up afterwards (bounded concurrency and queue), stores the line on the ball row, and broadcasts `{ "type": "commentary", seq, text }`. A replay (`/balls`, `since`) includes the stored line.
- The model gets **only that delivery's data** (over.ball, bowler, batter, runs, extras, wicket) and is told not to invent anything.
- Its line is **validated** before use:
  - it is one line;
  - it contains **no number absent from the ball**, so no "his 3rd six" and no "races to 50";
  - it **agrees with the outcome**: a six says six, a four says four, a wicket says out, and a non-wicket never claims one.
- If the line fails validation, or there's a timeout (3 s hard cut-off), a provider 429 (cool-down) or a full queue, a factual template is used instead. A test runs 500 simulated balls through the templates and the validator.

**Ask the match: grounded answers and explicit refusals.**
1. **Fact sheet.** `buildFacts()` computes the current game's scorecard, chase situation, batters at the crease and last ball from stored balls. This is all the AI is allowed to know.
2. **Code answers the common questions.** Top scorer, score, best bowler, most sixes or fours, a named player's figures, target and required rate, run rate, extras, who's batting or bowling, and the result are answered from the fact sheet, so their numbers are exact. A test checks that every number in these answers occurs in the data.
3. **Hard refusals.** Questions about careers, averages, records, other matches or seasons, and forecasts ("will they win?") are refused before any model call.
4. **The LLM handles the long tail** with only the fact sheet, and must reply `CANNOT_ANSWER` when the facts don't cover a question. **Any reply containing a number that isn't in the fact sheet is thrown away and replaced by a refusal.** The question is passed as untrusted text inside `<question>` tags.

**Innings summary (G2): three highlights, picked by code and phrased by the model.**
- When the ball that ends an innings is committed, the simulator kicks off the summary **off the live path**: the next ball never waits for it.
- Code picks the three moments from the stored balls:
  - the **top scorer** (runs, balls, fours, sixes);
  - the **best bowler** (most wickets, then fewest runs; or the tightest economy if nobody took a wicket);
  - the **most expensive over** (its number, bowler, runs and wickets).

  Boundaries and extras fill in if one of those doesn't exist. The headline gives the total and target, or the result.
- The LLM may only **rephrase** each line. A rewrite is kept only if:
  - it adds **no number** that isn't in the original line;
  - it keeps **every player and team name**;
  - it is one short sentence.

  Anything else falls back to that line's template, item by item.
- It is stored once per innings (primary key `(match_id, game, innings)`, so a second instance or a retry writes nothing) and broadcast as `{ "type": "innings_summary", summary }`. If an instance died before writing one, `GET /summaries` rebuilds it from the balls with templates, once the innings is 20 s old so it never races the LLM version.
- The web app shows it at the top of the Live tab: "Innings break" after the first innings, "Match summary" after the second. The result stays up as "Last game" until the next game's first innings ends.

## Load test
`scripts/loadtest.mjs` (no dependencies, Node 22+) connects N fans to a match over WebSockets and checks correctness, not just throughput:
- every fan gets every ball exactly once, in order;
- halfway through, 20% of the fans go offline for 5 s, then reconnect with `since=<last seq>` and must catch up through replay;
- it reports connect time, delivery latency (commit → fan), fan-out spread (first fan → last fan for the same ball) and the ball interval;
- it exits non-zero on any gap or duplicate, or a p99 delivery time over 1 s.

```bash
npm run loadtest -- --url https://<your-app>.up.railway.app --clients 50 --duration 60
```
**Against the live Railway deployment** (Singapore region, run from India; runs 1–3 on one instance, run 4 on two):

| Run | Fans | Churned | Every ball to every fan | Gaps / duplicates | Delivery p50 / p99 |
|---|---|---|---|---|---|
| 1 | 50 | 10 | 50/50 | 0 / 0 | 132 / 232 ms |
| 2 | 100 | 50 | 100/100 (151 replayed) | 0 / 0 | 95 / 238 ms |
| 3 | 100 | 50 | 100/100 (200 replayed) | 0 / 0 | 107 / 253 ms |
| 4: **2 replicas (G1)** | 50 | 10 | 50/50 (20 replayed) | 0 / 0 | 82 / 194 ms |

Run 4 had fans connected to both Railway replicas. Only the replica holding the leader lock bowled: balls kept coming every 2.3 s, not twice as fast. Redis delivered every ball to the fans on the other replica.

The script corrects for clock offset: it measures the round trip and calibrates against the fastest delivery. The local machine's clock was about 1 s off Railway's. An earlier live run caught one duplicate during a reconnect, which led to the per-connection "last seq sent" check in the hub (see [ARCHITECTURE.md](ARCHITECTURE.md)).

Local run (50 fans, 20 s, 10 of them churned):
```
fans with every ball          50/50 (20 balls replayed to reconnecting fans)
gaps / duplicates             0 / 0
connect → synced              p50 203 ms, p95 215 ms
delivery (commit → fan)       p50 19 ms, p95 29 ms, p99 29 ms
fan-out spread (first → last) p50 3 ms, max 4 ms
PASS
```

## Bonus features
- **Wicket push notifications.** Tap **Wicket alerts** on the match screen. When a wicket falls, the phone shows `WICKET! <batter> <how out>` with the score, even if the app is closed.
  - It uses Web Push (VAPID). The keys come from `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` if set; otherwise they're generated once and stored in Postgres.
  - Only the instance that bowled the ball sends, off the live path.
  - Subscriptions must point at a real browser push service, which prevents SSRF. Expired ones (404 or 410) are removed.
  - On iPhone it works once the app is added to the Home Screen; the app says so.
- **Offline PWA.** The app installs to the Home Screen.
  - With no network it opens to the last saved scorecard, with an "offline" note, and catches up through `since` when the network returns.
  - The service worker caches only match data and the app shell. Predictions, chat, the leaderboard and gap fills always go to the network.
- **Voice Ask.** Tap the mic in **Ask**, speak your question (`en-IN`), and the answer is read back. Spoken questions go through the same grounding as typed ones.

Endpoints: `GET /api/push/key` returns `{ publicKey }`. `POST /api/matches/:id/push` takes `{ subscription }` and returns 201. `DELETE /api/matches/:id/push` takes `{ endpoint }` and returns 204.

## Web app (`web/`)
- **Mobile-first React app** served by the API from `web/dist`. It has a live scorecard (score, overs, run rate, target and required rate, batters at the crease, current bowler), this over's balls, and five tabs:
  - **Live:** ball by ball with commentary and innings dividers.
  - **Predict:** one tap on 0–5 / 6–10 / 11+ for the open over. It moves to the next over when this one starts, and shows "you scored +10" when an over is scored.
  - **Chat:** live log with an unread badge, 280-character counter, friendly blocked and rate-limit messages, and delete for admins.
  - **Ask:** suggested questions, with a label on each answer: *from live match data*, *AI checked against match data*, or *can't answer*.
  - **Leaders:** medals, plus your own rank even outside the top 20.

  Admins also get pause, resume and bowl-one controls.
- **The scorecard is computed in the browser** with the same pure `buildScoreboard` the server uses. A new ball is appended to the current game's balls, so fans don't re-fetch the scorecard on every ball.
- **Reconnecting feed** (`web/src/live.ts`):
  - remembers the last `seq`, reconnects with `since`, and delivers each ball once and in order;
  - fills any jump over REST;
  - exponential backoff with jitter;
  - an `offline` state from the browser, with an immediate retry when the network returns;
  - a 20 s ping, treating 45 s of silence as a dead socket (common on mobile).
- **States and accessibility:**
  - loading skeleton, an error screen with retry, and empty states;
  - a connection status pill;
  - an `aria-live` announcer that reads each new ball to screen readers;
  - keyboard focus styles, a skip link, labelled form fields, semantic tables;
  - dark mode and reduced motion.

## Ball simulator
The `demo` match is always live: a fictional 5-over-a-side game, one ball every 2.2 s, looping forever (each loop is a new `game`).
- **No in-memory state.** Each ball is chosen by replaying the current game's stored balls (`server/src/sim/engine.ts`) inside a transaction that holds a per-match advisory lock. A restart, a second instance, or an admin `step` racing the loop can't double-bowl or diverge.
- **One bowler across instances.** `SimulationRunner` bowls only while it holds a Postgres session advisory lock. Other instances retry every second, so if the leader dies its lock goes with its connection and another instance takes over.
- **Settings in the database.** `sim_running` and `sim_interval_ms` live on the match row, so `start`/`pause` from any instance applies everywhere.
- A ball is published to subscribers only after its transaction commits.
- Cricket rules covered: legal-ball overs, wides/no-balls re-bowled, strike rotation on odd runs and at the end of each over, the five-bowler rotation (no consecutive overs), the innings ending at 10 wickets, the over limit or a completed chase.

## Data model and scoring
- Every delivery is one row in `balls`, keyed by `(match_id, seq)`. `seq` comes from a per-match counter bumped in the same transaction as the insert, so it is strictly increasing and gap-free even with concurrent writers. That makes "give me everything after seq N" a single indexed range scan.
- The demo match loops forever: each loop is a new `game` on the same match id, and `seq` keeps increasing across games.
- The scoreboard is a pure function of the balls (`server/src/cricket/scoreboard.ts`), unit-tested against cricket rules:
  - overs and run rate count **legal balls only** (wides and no-balls are re-bowled);
  - a no-ball counts as a ball faced by the batter, a wide does not;
  - byes and leg byes are not charged to the bowler; run outs are not credited to the bowler;
  - an innings ends at 10 wickets, the over limit, or when the target is reached.

## Auth and roles
- Passwords hashed with bcrypt; JWT (HS256, 7 days) sent as `Authorization: Bearer <token>`.
- Roles are `fan` and `admin`. The server decides the role (emails listed in `ADMIN_EMAILS` become admin); a `role` in the request body is ignored.
- Every authenticated request re-reads the user from Postgres, so a tampered role claim or a deleted account has no effect.
- Login gives the same response and timing for an unknown email and a wrong password.

## AI usage log
**AI inside the product**
- **Gemini** (Flash-Lite, through its OpenAI-compatible API) writes ball commentary, answers "Ask the match" questions that the match data can't answer directly, rewrites innings summaries and moderates chat. Groq and OpenRouter work too (`LLM_PROVIDER`).
- Every AI output is checked or has a fallback: answers and summaries may not contain numbers that aren't in the match data, commentary falls back to templates, and moderation falls back to a word list.

**AI used to build it**
- **Claude Code** (Anthropic's coding assistant) was used throughout as a pair programmer: planning, writing code and tests, docs, and debugging.
- I set the scope and order of work, set up and deployed Railway (Postgres, Redis, 2 replicas, the Gemini key), tested on my phone, and reported the bugs that were fixed: the offline score not matching, the offline screen flickering, the voice choice, and the footer.
- Checks on AI-written code: 145 server and 52 web tests, a contract test for every required endpoint, and live load tests. The live load test caught a real duplicate-ball race during reconnect, which was then fixed and covered by a regression test.
