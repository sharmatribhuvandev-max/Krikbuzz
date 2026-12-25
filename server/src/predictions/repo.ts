import type pg from 'pg';
import { pool } from '../db/pool.js';
import type { Db } from '../matches/repo.js';
import { BUCKETS, bucketFor, pointsFor, type Bucket, type OverRef } from './scoring.js';

export interface Prediction extends OverRef {
  id: number;
  bucket: Bucket;
  points: number | null;
  overRuns: number | null;
  createdAt: string;
}

interface PredictionRow {
  id: string;
  game: number;
  innings: number;
  over: number;
  bucket: Bucket;
  points: number | null;
  over_runs: number | null;
  created_at: Date;
}

const toPrediction = (r: PredictionRow): Prediction => ({
  id: Number(r.id),
  game: r.game,
  innings: r.innings,
  over: r.over,
  bucket: r.bucket,
  points: r.points,
  overRuns: r.over_runs,
  createdAt: r.created_at.toISOString(),
});

const COLS = 'id, game, innings, over, bucket, points, over_runs, created_at';

/** Returns null if this fan already predicted this over (enforced by a unique constraint). */
export async function insertPrediction(
  db: Db,
  input: OverRef & { matchId: string; userId: number; bucket: Bucket },
): Promise<Prediction | null> {
  const { rows } = await db.query<PredictionRow>(
    `INSERT INTO predictions (match_id, game, innings, over, user_id, bucket)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT ON CONSTRAINT predictions_one_per_over DO NOTHING
     RETURNING ${COLS}`,
    [input.matchId, input.game, input.innings, input.over, input.userId, input.bucket],
  );
  return rows[0] ? toPrediction(rows[0]) : null;
}

export async function myPredictions(matchId: string, userId: number, game: number): Promise<Prediction[]> {
  const { rows } = await pool.query<PredictionRow>(
    `SELECT ${COLS} FROM predictions
     WHERE match_id = $1 AND user_id = $2 AND game = $3
     ORDER BY innings, over`,
    [matchId, userId, game],
  );
  return rows.map(toPrediction);
}

export interface OverResult extends OverRef {
  runs: number;
  bucket: Bucket;
  predictionsScored: number;
}

/** Scores every unscored prediction for a finished over. Call inside the bowling transaction. */
export async function scoreOver(client: pg.PoolClient, matchId: string, ref: OverRef): Promise<OverResult> {
  const { rows } = await client.query<{ runs: number }>(
    `SELECT COALESCE(SUM(runs_bat + extras), 0)::int AS runs FROM balls
     WHERE match_id = $1 AND game = $2 AND innings = $3 AND over = $4`,
    [matchId, ref.game, ref.innings, ref.over],
  );
  const runs = rows[0].runs;
  const [p0, p1, p2] = BUCKETS.map((b) => pointsFor(b, runs));
  const scored = await client.query(
    `UPDATE predictions
        SET over_runs = $5::int,
            points = CASE bucket WHEN '0-5' THEN $6::int WHEN '6-10' THEN $7::int ELSE $8::int END,
            scored_at = now()
      WHERE match_id = $1 AND game = $2 AND innings = $3 AND over = $4 AND points IS NULL`,
    [matchId, ref.game, ref.innings, ref.over, runs, p0, p1, p2],
  );
  return { ...ref, runs, bucket: bucketFor(runs), predictionsScored: scored.rowCount ?? 0 };
}

export interface LeaderboardEntry {
  rank: number;
  userId: number;
  name: string;
  points: number;
  predictions: number;
  exact: number;
}

interface LeaderRow {
  rank: string;
  user_id: string;
  name: string;
  points: string;
  predictions: string;
  exact: string;
}

const LEADERBOARD_CTE = `
  WITH totals AS (
    SELECT p.user_id, u.name,
           SUM(p.points) AS points,
           COUNT(*) AS predictions,
           COUNT(*) FILTER (WHERE p.points = 10) AS exact
      FROM predictions p
      JOIN users u ON u.id = p.user_id
     WHERE p.match_id = $1 AND p.points IS NOT NULL
     GROUP BY p.user_id, u.name
  ),
  ranked AS (
    SELECT *, RANK() OVER (ORDER BY points DESC, exact DESC) AS rank FROM totals
  )`;

const toEntry = (r: LeaderRow): LeaderboardEntry => ({
  rank: Number(r.rank),
  userId: Number(r.user_id),
  name: r.name,
  points: Number(r.points),
  predictions: Number(r.predictions),
  exact: Number(r.exact),
});

/** Match-wide standings over every scored prediction. Ties share a rank. */
export async function leaderboard(matchId: string, limit = 20): Promise<LeaderboardEntry[]> {
  const { rows } = await pool.query<LeaderRow>(
    `${LEADERBOARD_CTE} SELECT * FROM ranked ORDER BY rank, name LIMIT $2`,
    [matchId, limit],
  );
  return rows.map(toEntry);
}

export async function leaderboardEntry(matchId: string, userId: number): Promise<LeaderboardEntry | null> {
  const { rows } = await pool.query<LeaderRow>(`${LEADERBOARD_CTE} SELECT * FROM ranked WHERE user_id = $2`, [
    matchId,
    userId,
  ]);
  return rows[0] ? toEntry(rows[0]) : null;
}
