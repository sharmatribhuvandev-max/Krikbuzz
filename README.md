# Krikbuzz Live

A real-time cricket match centre: live scoreboard, ball-by-ball feed, over predictions, leaderboard, fan chat and "Ask the match", driven by an always-live simulated match (`demo`).

> Work in progress. See [docs/ROADMAP.md](docs/ROADMAP.md) for the build plan.

## Stack
- **API + WebSocket hub:** Node 24, TypeScript, Express, `ws`
- **Storage:** Postgres (users, balls, predictions, chat); Redis pub/sub for multi-instance fan-out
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
