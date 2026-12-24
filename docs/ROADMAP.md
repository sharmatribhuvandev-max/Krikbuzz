# Krikbuzz Live — build roadmap (deadline 26 Dec 2026)

One commit per slot, ~3–4 h apart. Each commit leaves the app runnable and tested.

## Day 1 — Thu 24 Dec (foundation)
| # | Slot | Commit | Covers |
|---|------|--------|--------|
| 1 | 12:45 | Scaffold: monorepo, Express app, Postgres + Redis (docker-compose), migrations, `GET /api/health`, test harness | Eng |
| 2 | 16:00 | Auth & roles: signup/login, bcrypt, JWT bearer, `requireAuth` / `requireAdmin`, tests | M1 |
| 3 | 19:30 | Ball model + pure scoring engine (runs, wickets, legal-ball overs, run rate), `GET /api/matches`, `GET /balls?since=` | M2 |
| 4 | 23:00 | Ball simulator: always-live `demo` match, ≤3 s per ball, loops forever; admin `POST /simulate` | M2 |

## Day 2 — Fri 25 Dec (realtime + features)
| # | Slot | Commit | Covers |
|---|------|--------|--------|
| 5 | 09:00 | WebSocket hub `/ws?matchId&since`: replay-then-live, ordering, heartbeat; Redis pub/sub across instances | M3, G1 |
| 6 | 12:30 | Predictions: open/lock per over, one per fan per over, scoring 10/3, live leaderboard | M4 |
| 7 | 16:00 | Fan chat: realtime, 5 msgs / 10 s limit, AI moderation → 422 | M5 |
| 8 | 19:30 | AI commentary (async, never blocks feed) + "Ask the match" (grounded on computed stats, refuses unknowns) | M6 |
| 9 | 23:00 | Web client: auth, live scoreboard, ball feed, reconnecting WS client | M7 |

## Day 3 — Sat 26 Dec (product + ship)
| # | Slot | Commit | Covers |
|---|------|--------|--------|
| 10 | 09:00 | Web: predictions, leaderboard, chat, ask; loading/empty/error states; a11y | M7 |
| 11 | 12:30 | Innings summary with 3 highlights; contract tests; 50-client load test script | G2, Eng |
| 12 | 15:30 | Bonus: PWA offline scorecard, wicket notifications, voice ask | Bonus |
| 13 | 18:30 | Deploy (Dockerfile, hosted Postgres/Redis), live link verified | — |
| 14 | 21:30 | Docs: architecture, walkthrough answers, final polish | Eng |
