import { Router, type Request } from 'express';
import { z } from 'zod';
import { buildScoreboard } from '../cricket/scoreboard.js';
import { HttpError } from '../http/errors.js';
import { ballsSince, currentGame, currentGameBalls, getMatch, listMatches } from '../matches/repo.js';
import { ensureSummaries } from '../matches/summaries.js';

export const matchesRouter = Router();

const sinceQuery = z.object({
  since: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(5000).optional(),
  game: z.enum(['current']).optional(),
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
  if (!parsed.success) throw new HttpError(400, 'since must be a non-negative integer (game may only be "current")');
  const match = await loadMatch(req);
  if (parsed.data.game === 'current') {
    // The current game's balls (used by the web app to build the scorecard client-side).
    res.json({ balls: (await currentGameBalls(match.id)).filter((b) => b.seq > parsed.data.since) });
    return;
  }
  res.json({ balls: await ballsSince(match.id, parsed.data.since, parsed.data.limit) });
});

const gameQuery = z.object({ game: z.coerce.number().int().min(1).optional() });

/** End-of-innings summaries (3 highlights each) for a game; defaults to the current one. */
matchesRouter.get('/:id/summaries', async (req, res) => {
  const parsed = gameQuery.safeParse(req.query);
  if (!parsed.success) throw new HttpError(400, 'game must be a positive integer');
  const match = await loadMatch(req);
  const game = parsed.data.game ?? (await currentGame(match.id));
  res.json({ game, summaries: await ensureSummaries(match.id, game) });
});
