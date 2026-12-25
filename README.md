# Krikbuzz Live

A real-time cricket match centre: live scoreboard, ball-by-ball feed, over predictions, leaderboard, fan chat and "Ask the match", driven by an always-live simulated match (`demo`).

> Work in progress. See [docs/ROADMAP.md](docs/ROADMAP.md) for the build plan.

## Stack
- **API + WebSocket hub:** Node 24, TypeScript, Express, `ws`
- **Storage:** Postgres (users, balls, predictions, chat), the source of truth; Redis pub/sub for multi-instance fan-out
- **Web:** React + Vite, mobile-first
- **AI:** Groq LLM for commentary, Q&A and moderation, with deterministic fallbacks

## Run locally
```bash
cp .env.example .env
npm install
npm run db:up        # Postgres + Redis in Docker
npm run dev          # API on http://localhost:4000 (runs migrations on start)
npm test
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
| DELETE | `/api/matches/:id/chat/:messageId` | **Admin only.** Hides a message → `204` |
| POST | `/api/matches/:id/simulate` | **Admin only.** `{ action: "step" \| "start" \| "pause", intervalMs? }` → `{ simulation, ball? }` |

## Realtime: WebSocket at `/ws?matchId=<id>&since=<seq>`
Server → client messages (JSON):
- `{ "type": "ball", "matchId", "seq", ...ball }`: one per delivery, `seq` strictly increasing.
- `{ "type": "synced", "matchId", "seq" }`: the replay is done; everything after this is live.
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
