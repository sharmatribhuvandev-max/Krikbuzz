import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requireRole } from '../auth/middleware.js';
import { HttpError, parseBody } from '../http/errors.js';
import { getMatch, updateSimSettings } from '../matches/repo.js';
import { bowlNextBall } from '../sim/simulator.js';

const simulateSchema = z.object({
  action: z.enum(['start', 'pause', 'step']).default('step'),
  intervalMs: z.number().int().min(300).max(3000).optional(),
});

/** Mounted at /api/matches/:id/simulate. Admin only. */
export const simulateRouter = Router({ mergeParams: true });

simulateRouter.post('/', requireAuth, requireRole('admin'), async (req, res) => {
  const { id } = req.params as { id: string };
  const body = parseBody(simulateSchema, req.body);
  if (!(await getMatch(id))) throw new HttpError(404, 'Match not found');

  let ball;
  if (body.action === 'step') ball = await bowlNextBall(id);
  const simulation = await updateSimSettings(id, {
    running: body.action === 'step' ? undefined : body.action === 'start',
    intervalMs: body.intervalMs,
  });

  res.json({ simulation, ...(ball ? { ball } : {}) });
});
