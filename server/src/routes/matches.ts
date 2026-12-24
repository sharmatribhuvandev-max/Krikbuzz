import { Router, type Request } from 'express';
import { z } from 'zod';
import { buildScoreboard } from '../cricket/scoreboard.js';
import { HttpError } from '../http/errors.js';
import { ballsSince, currentGameBalls, getMatch, listMatches } from '../matches/repo.js';

export const matchesRouter = Router();

const sinceQuery = z.object({
  since: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(5000).optional(),
});

async function loadMatch(req: Request<{ id: string }>) {
  const match = await getMatch(req.params.id);
  if (!match) throw new HttpError(404, 'Match not found');
  return match;
}

matchesRouter.get('/', async (_req, res) => {
  const matches = await listMatches();
  const withScores = await Promise.all(
    matches.map(async (m) => ({ ...m, scoreboard: buildScoreboard(m, await currentGameBalls(m.id)) })),
  );
  res.json({ matches: withScores });
});

matchesRouter.get('/:id', async (req, res) => {
  const match = await loadMatch(req);
  res.json({ match, scoreboard: buildScoreboard(match, await currentGameBalls(match.id)) });
});

matchesRouter.get('/:id/balls', async (req, res) => {
  const parsed = sinceQuery.safeParse(req.query);
  if (!parsed.success) throw new HttpError(400, 'since must be a non-negative integer');
  const match = await loadMatch(req);
  res.json({ balls: await ballsSince(match.id, parsed.data.since, parsed.data.limit) });
});
