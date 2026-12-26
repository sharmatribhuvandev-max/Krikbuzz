import type pg from 'pg';
import { pool } from '../db/pool.js';

/** A pool or a checked-out client inside a transaction. */
export type Db = pg.Pool | pg.PoolClient;
import type { Ball, ExtraType, MatchInfo } from '../cricket/types.js';

interface MatchRow {
  id: string;
  title: string;
  team_a: string;
  team_b: string;
  status: MatchInfo['status'];
  overs_per_innings: number;
}

interface BallRow {
  seq: number;
  game: number;
  innings: number;
  over: number;
  ball_in_over: number;
  batter: string;
  bowler: string;
  runs_bat: number;
  extras: number;
  extra_type: ExtraType | null;
  is_wicket: boolean;
  wicket_kind: string | null;
  commentary: string | null;
  created_at: Date;
}

const toMatch = (r: MatchRow): MatchInfo => ({
  id: r.id,
  title: r.title,
  teamA: r.team_a,
  teamB: r.team_b,
  status: r.status,
  oversPerInnings: r.overs_per_innings,
});

export const toBall = (r: BallRow): Ball => ({
  seq: r.seq,
  game: r.game,
  innings: r.innings,
  over: r.over,
  ballInOver: r.ball_in_over,
  batter: r.batter,
  bowler: r.bowler,
  runsBat: r.runs_bat,
  extras: r.extras,
  extraType: r.extra_type,
  isWicket: r.is_wicket,
  wicketKind: r.wicket_kind,
  commentary: r.commentary,
  createdAt: r.created_at.toISOString(),
});

const MATCH_COLS = 'id, title, team_a, team_b, status, overs_per_innings';
const BALL_COLS = `seq, game, innings, over, ball_in_over, batter, bowler, runs_bat, extras,
  extra_type, is_wicket, wicket_kind, commentary, created_at`;

export async function listMatches(): Promise<MatchInfo[]> {
  const { rows } = await pool.query<MatchRow>(
    `SELECT ${MATCH_COLS} FROM matches
     ORDER BY CASE status WHEN 'live' THEN 0 WHEN 'upcoming' THEN 1 ELSE 2 END, created_at DESC`,
  );
  return rows.map(toMatch);
}

export async function getMatch(id: string, db: Db = pool): Promise<MatchInfo | null> {
  const { rows } = await db.query<MatchRow>(`SELECT ${MATCH_COLS} FROM matches WHERE id = $1`, [id]);
  return rows[0] ? toMatch(rows[0]) : null;
}

/** Stores a ball's commentary once; returns false if it already had some. */
export async function setCommentary(matchId: string, seq: number, text: string): Promise<boolean> {
  const res = await pool.query(
    'UPDATE balls SET commentary = $3 WHERE match_id = $1 AND seq = $2 AND commentary IS NULL',
    [matchId, seq, text],
  );
  return (res.rowCount ?? 0) > 0;
}

/** The match's latest seq (0 before the first ball), or null if the match doesn't exist. */
export async function getLastSeq(matchId: string): Promise<number | null> {
  const { rows } = await pool.query<{ last_seq: number }>('SELECT last_seq FROM matches WHERE id = $1', [matchId]);
  return rows[0]?.last_seq ?? null;
}

/** Every ball with seq > since, oldest first. */
export async function ballsSince(matchId: string, since: number, limit?: number): Promise<Ball[]> {
  const { rows } = await pool.query<BallRow>(
    `SELECT ${BALL_COLS} FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq
     ${limit ? 'LIMIT $3' : ''}`,
    limit ? [matchId, since, limit] : [matchId, since],
  );
  return rows.map(toBall);
}

/** All balls of the match's latest game, oldest first. */
export async function currentGameBalls(matchId: string, db: Db = pool): Promise<Ball[]> {
  const { rows } = await db.query<BallRow>(
    `SELECT ${BALL_COLS} FROM balls
     WHERE match_id = $1
       AND game = (SELECT COALESCE(MAX(game), 1) FROM balls WHERE match_id = $1)
     ORDER BY seq`,
    [matchId],
  );
  return rows.map(toBall);
}

/** All balls of one game, oldest first. */
export async function gameBalls(matchId: string, game: number, db: Db = pool): Promise<Ball[]> {
  const { rows } = await db.query<BallRow>(
    `SELECT ${BALL_COLS} FROM balls WHERE match_id = $1 AND game = $2 ORDER BY seq`,
    [matchId, game],
  );
  return rows.map(toBall);
}

/** The match's latest game number (1 before the first ball). */
export async function currentGame(matchId: string): Promise<number> {
  const { rows } = await pool.query<{ game: number }>(
    'SELECT COALESCE(MAX(game), 1)::int AS game FROM balls WHERE match_id = $1',
    [matchId],
  );
  return rows[0].game;
}

export type NewBall = Omit<Ball, 'seq' | 'createdAt' | 'commentary'> & { commentary?: string | null };

/**
 * Stores a delivery with the next seq for its match, on a client that is already inside
 * a transaction. The counter is bumped with a row-level UPDATE, so concurrent writers
 * get distinct, gap-free seqs.
 */
export async function insertBallTx(client: pg.PoolClient, matchId: string, ball: NewBall): Promise<Ball> {
  const counter = await client.query<{ last_seq: number }>(
    'UPDATE matches SET last_seq = last_seq + 1 WHERE id = $1 RETURNING last_seq',
    [matchId],
  );
  if (!counter.rows[0]) throw new Error(`Unknown match ${matchId}`);
  const { rows } = await client.query<BallRow>(
    `INSERT INTO balls (match_id, seq, game, innings, over, ball_in_over, batter, bowler,
                        runs_bat, extras, extra_type, is_wicket, wicket_kind, commentary)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
     RETURNING ${BALL_COLS}`,
    [
      matchId,
      counter.rows[0].last_seq,
      ball.game,
      ball.innings,
      ball.over,
      ball.ballInOver,
      ball.batter,
      ball.bowler,
      ball.runsBat,
      ball.extras,
      ball.extraType,
      ball.isWicket,
      ball.wicketKind,
      ball.commentary ?? null,
    ],
  );
  return toBall(rows[0]);
}

/** Runs fn in a transaction on its own client. */
export async function withTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export const insertBall = (matchId: string, ball: NewBall) =>
  withTransaction((client) => insertBallTx(client, matchId, ball));

export interface SimSettings {
  running: boolean;
  intervalMs: number;
}

export async function getSimSettings(matchId: string): Promise<SimSettings | null> {
  const { rows } = await pool.query<{ sim_running: boolean; sim_interval_ms: number }>(
    'SELECT sim_running, sim_interval_ms FROM matches WHERE id = $1',
    [matchId],
  );
  return rows[0] ? { running: rows[0].sim_running, intervalMs: rows[0].sim_interval_ms } : null;
}

export async function updateSimSettings(matchId: string, patch: Partial<SimSettings>): Promise<SimSettings | null> {
  const { rows } = await pool.query<{ sim_running: boolean; sim_interval_ms: number }>(
    `UPDATE matches
        SET sim_running = COALESCE($2, sim_running),
            sim_interval_ms = COALESCE($3, sim_interval_ms)
      WHERE id = $1
      RETURNING sim_running, sim_interval_ms`,
    [matchId, patch.running ?? null, patch.intervalMs ?? null],
  );
  return rows[0] ? { running: rows[0].sim_running, intervalMs: rows[0].sim_interval_ms } : null;
}

/** Ids of running simulations whose last ball is at least one interval old. */
export async function dueSimulations(): Promise<string[]> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT m.id FROM matches m
      WHERE m.sim_running
        AND COALESCE(
              (SELECT b.created_at FROM balls b WHERE b.match_id = m.id ORDER BY b.seq DESC LIMIT 1),
              'epoch'::timestamptz
            ) <= clock_timestamp() - make_interval(secs => m.sim_interval_ms / 1000.0)`,
  );
  return rows.map((r) => r.id);
}
