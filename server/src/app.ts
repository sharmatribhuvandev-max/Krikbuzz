import { existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import { HttpError } from './http/errors.js';
import { askRouter } from './routes/ask.js';
import { authRouter } from './routes/auth.js';
import { chatRouter } from './routes/chat.js';
import type { RateLimiter } from './chat/rateLimit.js';
import { matchesRouter } from './routes/matches.js';
import { predictionsRouter } from './routes/predictions.js';
import { pushKeyRouter, pushRouter } from './routes/push.js';
import { simulateRouter } from './routes/simulate.js';

export interface AppOptions {
  chatLimiter?: RateLimiter;
  askLimiter?: RateLimiter;
}

export function createApp(opts: AppOptions = {}) {
  const app = express();
  // Behind Railway's edge / nginx: trust the first proxy so req.ip is the fan's address.
  app.set('trust proxy', Number(process.env.TRUST_PROXY ?? 1));
  app.disable('x-powered-by');
  const instance = process.env.INSTANCE_ID ?? hostname();
  app.use((_req, res, next) => {
    res.setHeader('x-served-by', instance);
    next();
  });
  app.use(cors());
  app.use(express.json({ limit: '16kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.use('/api/auth', authRouter);
  app.use('/api/matches/:id/simulate', simulateRouter);
  app.use('/api/matches/:id/chat', chatRouter(opts.chatLimiter));
  app.use('/api/matches/:id/ask', askRouter(opts.askLimiter));
  app.use('/api/matches/:id/push', pushRouter);
  app.use('/api/push', pushKeyRouter);
  app.use('/api/matches/:id', predictionsRouter);
  app.use('/api/matches', matchesRouter);

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  // The built web app (web/dist), with client-side routes falling back to index.html.
  const webDist = fileURLToPath(new URL('../../web/dist/', import.meta.url));
  if (existsSync(webDist)) {
    // Assets are versioned (?v=<build>) so they can be cached; the page, the service worker
    // and the manifest must always be revalidated, or phones would keep an old app.
    const noCache = (path: string) => /(index\.html|sw\.js|manifest\.webmanifest)$/.test(path);
    app.use(
      express.static(webDist, {
        index: 'index.html',
        maxAge: '1h',
        setHeaders: (res, path) => {
          if (noCache(path)) res.setHeader('Cache-Control', 'no-cache');
        },
      }),
    );
    app.use((req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/ws')) return next();
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile('index.html', { root: webDist });
    });
  }

  app.use((err: Error & { status?: number; type?: string }, _req: Request, res: Response, _next: NextFunction) => {
    // body-parser sets status 400 on malformed JSON and 413 on oversized bodies.
    const status = err instanceof HttpError ? err.status : (err.status ?? 500);
    if (status >= 500) console.error(err);
    if (status >= 500) {
      res.status(status).json({ error: 'Internal server error' });
      return;
    }
    const code = (err as { code?: unknown }).code;
    res.status(status).json({ error: err.message, ...(typeof code === 'string' && err instanceof HttpError ? { code } : {}) });
  });

  return app;
}
