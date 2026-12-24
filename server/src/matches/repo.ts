import { pool } from '../db/pool.js';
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

export async function getMatch(id: string): Promise<MatchInfo | null> {
  const { rows } = await pool.query<MatchRow>(`SELECT ${MATCH_COLS} FROM matches WHERE id = $1`, [id]);
  return rows[0] ? toMatch(rows[0]) : null;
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
export async function currentGameBalls(matchId: string): Promise<Ball[]> {
  const { rows } = await pool.query<BallRow>(
    `SELECT ${BALL_COLS} FROM balls
     WHERE match_id = $1
       AND game = (SELECT COALESCE(MAX(game), 1) FROM balls WHERE match_id = $1)
     ORDER BY seq`,
    [matchId],
  );
  return rows.map(toBall);
}

export type NewBall = Omit<Ball, 'seq' | 'createdAt' | 'commentary'> & { commentary?: string | null };

/**
 * Stores a delivery with the next seq for its match. The counter is bumped in the same
 * transaction with a row-level UPDATE, so concurrent writers get distinct, gap-free seqs.
 */
export async function insertBall(matchId: string, ball: NewBall): Promise<Ball> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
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
    await client.query('COMMIT');
    return toBall(rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
