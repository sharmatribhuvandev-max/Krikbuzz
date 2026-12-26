# Deploying Krikbuzz Live

The API, the WebSocket hub, the ball simulator and the web app ship as **one Docker image** (`Dockerfile`). The image serves the web app from `/`, the API from `/api` and the WebSocket from `/ws`, so a deployment is one service plus Postgres (and Redis to run more than one instance).

On start, every instance:
1. runs pending migrations, under a Postgres advisory lock, so instances booting together don't race;
2. starts the WebSocket hub and joins Redis fan-out if `REDIS_URL` is set;
3. competes for the simulator leader lock. Exactly one instance bowls the `demo` match; if it dies, another takes over within about a second.

## Environment

| Variable | Required | Notes |
|---|---|---|
| `DATABASE_URL` | yes | Postgres 14+. Add `?sslmode=require` for a managed database reached over the internet. |
| `JWT_SECRET` | yes | Long random string. The server refuses to start in production without it. |
| `ADMIN_EMAILS` | yes | Comma-separated. These emails get the admin role on signup (to start and stop the simulation). |
| `REDIS_URL` | for 2+ instances | Cross-instance fan-out and shared chat rate limits. Without it, one instance works on its own. |
| `LLM_PROVIDER` | no | `groq` (default), `gemini`, `openrouter`, or `custom` (with `LLM_BASE_URL`). |
| `LLM_API_KEY` | recommended | Key for that provider. It enables LLM commentary, answers, summaries and moderation; without it, templates and rule-based answers are used. `GROQ_API_KEY` also works for Groq. |
| `LLM_MODEL` | no | Defaults: Groq `llama-3.1-8b-instant`, Gemini `gemini-flash-lite-latest`, OpenRouter `meta-llama/llama-3.1-8b-instruct`. |
| `LLM_BASE_URL` | no | Any other OpenAI-compatible endpoint. |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | no | Web Push keys for wicket alerts. If unset, a pair is generated once and stored in Postgres. |
| `VAPID_SUBJECT` | no | Contact for push services, e.g. `mailto:you@example.com`. |
| `PORT` | no | Default 4000. Most platforms inject it. |
| `TRUST_PROXY` | no | Number of proxy hops in front (default 1), so rate limits see the real client IP. |
| `SIMULATOR` | no | `off` on instances that must never bowl. |
| `INSTANCE_ID` | no | Label returned in the `x-served-by` header and the WebSocket `synced` message. Defaults to the hostname. |

## Railway (recommended: always on, WebSockets supported)

`railway.json` already tells Railway to build the `Dockerfile` and health-check `/api/health`.

1. On railway.com: **New Project → Deploy from GitHub repo** → pick this repository.
2. In the same project: **New → Database → PostgreSQL**, and **New → Database → Redis**.
3. Open the app service → **Variables**, and add:
   ```
   DATABASE_URL = ${{Postgres.DATABASE_URL}}
   REDIS_URL    = ${{Redis.REDIS_URL}}
   JWT_SECRET   = <a long random string>
   ADMIN_EMAILS = <your email>
   LLM_PROVIDER = groq | gemini | openrouter
   LLM_API_KEY  = <your key for that provider>
   ```
4. **Settings → Networking → Generate Domain**. The live link is `https://<name>.up.railway.app`.
5. Sign up with the admin email. The demo match is already live; the admin bar can pause or resume it, or change its speed.

To run two instances (G1): **Settings → Deploy → Replicas → 2**. Railway balances HTTP and WebSocket connections across replicas; Redis keeps every fan on the same stream.

Check the deployment:
```bash
curl https://<name>.up.railway.app/api/health          # {"status":"ok"}
curl -sI https://<name>.up.railway.app/api/health | grep x-served-by
```

## Other hosts

Any host that runs a Dockerfile and supports WebSockets works the same way (Fly.io, Render, a VM with Docker). Render's free tier sleeps after inactivity, which stops the always-live match, so use a paid instance there.

## Two instances locally, behind a load balancer

`docker compose --profile full up -d --build` starts Postgres, Redis, two app instances (`app1`, `app2`) and nginx on http://localhost:8080 (`deploy/nginx.conf`). nginx spreads HTTP and WebSocket connections across both instances with no sticky sessions.

What was checked on this stack:
- Requests alternate between instances (`x-served-by: app1` / `app2`).
- A chat message posted through one instance reaches fans connected to the other.
- Only one instance holds the simulator lock.
- **Failover:** 50 fans were connected, 25 per instance, and app1 (the simulator leader) was stopped mid-match:
  - app2 took over bowling;
  - app1's 25 fans reconnected to app2 with `since=<last seq>` within about 2.5 s;
  - every fan ended with the same contiguous run of balls, with no gaps and no duplicates.
- Live delivery latency (ball committed → fan) was 13 ms at the median.

Two settings make failover fast:
- **nginx:** `proxy_connect_timeout 2s` and `max_fails=1`. A stopped container's address doesn't refuse connections; it never answers. With the default 60 s timeout, reconnecting fans would hang.
- **Web client:** abandons any socket that hasn't opened within 8 s and retries with backoff, whatever the proxy in front of it does.
