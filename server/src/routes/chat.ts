import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requireRole } from '../auth/middleware.js';
import { moderate } from '../chat/moderation.js';
import { createChatLimiter, type RateLimiter } from '../chat/rateLimit.js';
import { deleteMessage, recentMessages, saveMessage } from '../chat/repo.js';
import { config } from '../config.js';
import { matchEvents } from '../events.js';
import { HttpError, parseBody } from '../http/errors.js';
import { getMatch } from '../matches/repo.js';

const chatSchema = z.object({
  // Strip control characters, then require 1–280 visible characters.
  text: z
    .string()
    .transform((t) => t.replace(/[\u0000-\u001f\u007f]/g, ' ').trim())
    .pipe(z.string().min(1, 'message is empty').max(280, 'message is longer than 280 characters')),
});

const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  before: z.coerce.number().int().positive().optional(),
});

async function ensureMatch(id: string) {
  if (!(await getMatch(id))) throw new HttpError(404, 'Match not found');
}

/** Mounted at /api/matches/:id/chat. The limiter can be swapped in tests. */
export function chatRouter(limiter: RateLimiter = createChatLimiter(config.redisUrl)) {
  const router = Router({ mergeParams: true });

  router.post('/', requireAuth, async (req, res) => {
    const { id } = req.params as { id: string };
    const { text } = parseBody(chatSchema, req.body);
    await ensureMatch(id);

    // Rate-limit attempts before moderation, so abuse spam can't burn LLM calls either.
    const limit = await limiter.hit(`chat:${req.user!.id}`);
    if (!limit.allowed) {
      res.setHeader('Retry-After', Math.ceil(limit.retryAfterMs / 1000));
      throw new HttpError(429, 'Slow down: at most 5 messages every 10 seconds');
    }

    const verdict = await moderate(text);
    if (!verdict.allowed) {
      await saveMessage({
        matchId: id,
        userId: req.user!.id,
        text,
        status: 'blocked',
        moderation: `${verdict.source}: ${verdict.reason}`,
      });
      throw new HttpError(422, `Message blocked by moderation: ${verdict.reason}`);
    }

    const message = await saveMessage({ matchId: id, userId: req.user!.id, text, status: 'visible' });
    matchEvents.publish({ kind: 'message', matchId: id, message: { type: 'chat', message } });
    res.status(201).json({ message });
  });

  router.get('/', async (req, res) => {
    const { id } = req.params as { id: string };
    const q = listQuery.safeParse(req.query);
    if (!q.success) throw new HttpError(400, 'Invalid limit or before');
    await ensureMatch(id);
    res.json({ messages: await recentMessages(id, q.data.limit, q.data.before) });
  });

  router.delete('/:messageId', requireAuth, requireRole('admin'), async (req, res) => {
    const { id, messageId } = req.params as { id: string; messageId: string };
    const msgId = Number(messageId);
    if (!Number.isInteger(msgId) || msgId <= 0) throw new HttpError(400, 'Invalid message id');
    if (!(await deleteMessage(id, msgId))) throw new HttpError(404, 'Message not found');
    matchEvents.publish({ kind: 'message', matchId: id, message: { type: 'chat_deleted', id: msgId } });
    res.status(204).end();
  });

  return router;
}
