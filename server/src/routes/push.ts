import { Router } from 'express';
import { z } from 'zod';
import { optionalAuth } from '../auth/middleware.js';
import { HttpError, parseBody } from '../http/errors.js';
import { getMatch } from '../matches/repo.js';
import { deleteSubscription, isPushEndpoint, saveSubscription, vapidKeys } from '../push/push.js';

const subscriptionSchema = z.object({
  subscription: z.object({
    endpoint: z.string().max(2000).refine(isPushEndpoint, 'endpoint must be a browser push service URL'),
    keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
  }),
});
const unsubscribeSchema = z.object({ endpoint: z.string().max(2000) });

/** GET /api/push/key: the public VAPID key browsers subscribe with. */
export const pushKeyRouter = Router();
pushKeyRouter.get('/key', async (_req, res) => {
  res.json({ publicKey: (await vapidKeys()).publicKey });
});

/** Mounted at /api/matches/:id/push. Signed in or not: anyone can follow wickets. */
export const pushRouter = Router({ mergeParams: true });

pushRouter.post('/', optionalAuth, async (req, res) => {
  const { id } = req.params as { id: string };
  const { subscription } = parseBody(subscriptionSchema, req.body);
  if (!(await getMatch(id))) throw new HttpError(404, 'Match not found');
  await saveSubscription(id, subscription, req.user?.id ?? null);
  res.status(201).json({ subscribed: true });
});

pushRouter.delete('/', async (req, res) => {
  const { endpoint } = parseBody(unsubscribeSchema, req.body);
  await deleteSubscription(endpoint);
  res.status(204).end();
});
