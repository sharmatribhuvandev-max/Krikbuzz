import { Router } from 'express';
import { z } from 'zod';
import { optionalAuth, requireAuth } from '../auth/middleware.js';
import { HttpError, parseBody } from '../http/errors.js';
import { currentGameBalls, getMatch, withTransaction } from '../matches/repo.js';
import { insertPrediction, leaderboard, leaderboardEntry, myPredictions } from '../predictions/repo.js';
import { BUCKETS, openOver } from '../predictions/scoring.js';
import { replayState } from '../sim/engine.js';

const predictionSchema = z.object({
  innings: z.number().int().min(1).max(2),
  over: z.number().int().min(0),
  bucket: z.enum(BUCKETS),
});

class Conflict extends HttpError {
  constructor(
    message: string,
    readonly code: 'locked' | 'duplicate',
  ) {
    super(409, message);
  }
}

/** Mounted at /api/matches/:id. */
export const predictionsRouter = Router({ mergeParams: true });

predictionsRouter.post('/predictions', requireAuth, async (req, res) => {
  const { id } = req.params as { id: string };
  const body = parseBody(predictionSchema, req.body);

  const prediction = await withTransaction(async (client) => {
    // Shared lock: predictions don't block each other, but can't interleave with the
    // (exclusive) bowling transaction, so "has this over started?" can't go stale.
    await client.query("SELECT pg_advisory_xact_lock_shared(hashtext('ball:' || $1))", [id]);
    const match = await getMatch(id, client);
    if (!match) throw new HttpError(404, 'Match not found');
    if (body.over >= match.oversPerInnings) {
      throw new HttpError(400, `over must be between 0 and ${match.oversPerInnings - 1}`);
    }

    const balls = await currentGameBalls(id, client);
    const state = replayState(match, balls);
    const started =
      body.innings < state.innings ||
      balls.some((b) => b.game === state.game && b.innings === body.innings && b.over === body.over);
    if (started) throw new Conflict('Predictions for this over are locked: it has already started', 'locked');

    const saved = await insertPrediction(client, {
      matchId: id,
      game: state.game,
      innings: body.innings,
      over: body.over,
      userId: req.user!.id,
      bucket: body.bucket,
    });
    if (!saved) throw new Conflict('You have already predicted this over', 'duplicate');
    return saved;
  });

  res.status(201).json({ prediction });
});

/** The fan's own predictions in the current game, plus which over is open now. */
predictionsRouter.get('/predictions', requireAuth, async (req, res) => {
  const { id } = req.params as { id: string };
  const match = await getMatch(id);
  if (!match) throw new HttpError(404, 'Match not found');
  const balls = await currentGameBalls(id);
  const open = openOver(match, balls);
  const game = open?.game ?? balls.at(-1)?.game ?? 1;
  res.json({ open, predictions: await myPredictions(id, req.user!.id, game) });
});

predictionsRouter.get('/leaderboard', optionalAuth, async (req, res) => {
  const { id } = req.params as { id: string };
  if (!(await getMatch(id))) throw new HttpError(404, 'Match not found');
  const [entries, me] = await Promise.all([
    leaderboard(id),
    req.user ? leaderboardEntry(id, req.user.id) : Promise.resolve(null),
  ]);
  res.json({ leaderboard: entries, ...(req.user ? { me } : {}) });
});
