import { Router } from 'express';
import { z } from 'zod';
import { answerQuestion } from '../ai/ask.js';
import { buildFacts } from '../ai/facts.js';
import { optionalAuth } from '../auth/middleware.js';
import { createLimiter, type RateLimiter } from '../chat/rateLimit.js';
import { config } from '../config.js';
import { HttpError, parseBody } from '../http/errors.js';
import { currentGameBalls, getMatch } from '../matches/repo.js';

const askSchema = z.object({
  question: z.string().trim().min(1, 'question is empty').max(300, 'question is longer than 300 characters'),
});

/** Mounted at /api/matches/:id/ask. Open to everyone, limited per fan (or per IP). */
export function askRouter(limiter: RateLimiter = createLimiter(10, 60_000, config.redisUrl, 'krikbuzz:rl:ask:')) {
  const router = Router({ mergeParams: true });

  router.post('/', optionalAuth, async (req, res) => {
    const { id } = req.params as { id: string };
    const { question } = parseBody(askSchema, req.body);
    const match = await getMatch(id);
    if (!match) throw new HttpError(404, 'Match not found');

    const limit = await limiter.hit(req.user ? `user:${req.user.id}` : `ip:${req.ip}`);
    if (!limit.allowed) {
      res.setHeader('Retry-After', Math.ceil(limit.retryAfterMs / 1000));
      throw new HttpError(429, 'Too many questions: at most 10 a minute');
    }

    const facts = buildFacts(match, await currentGameBalls(id));
    const { answer, source } = await answerQuestion(facts, question);
    res.json({ answer, source });
  });

  return router;
}
