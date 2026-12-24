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
