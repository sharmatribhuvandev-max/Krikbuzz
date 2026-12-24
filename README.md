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

## Auth and roles
- Passwords hashed with bcrypt; JWT (HS256, 7 days) sent as `Authorization: Bearer <token>`.
- Roles are `fan` and `admin`. The server decides the role (emails listed in `ADMIN_EMAILS` become admin); a `role` in the request body is ignored.
- Every authenticated request re-reads the user from Postgres, so a tampered role claim or a deleted account has no effect.
- Login gives the same response and timing for an unknown email and a wrong password.
