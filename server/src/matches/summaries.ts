import { summariseInnings, type InningsSummary } from '../ai/summary.js';
import { buildScoreboard } from '../cricket/scoreboard.js';
import type { LlmClient } from '../ai/llm.js';
import { pool } from '../db/pool.js';
import { matchEvents } from '../events.js';
import { gameBalls, getMatch } from './repo.js';

/** Stores a summary unless that innings already has one. True if this call wrote it. */
export async function saveSummary(s: InningsSummary): Promise<boolean> {
  const { rowCount } = await pool.query(
    `INSERT INTO innings_summaries (match_id, game, innings, summary) VALUES ($1, $2, $3, $4)
     ON CONFLICT DO NOTHING`,
    [s.matchId, s.game, s.innings, JSON.stringify(s)],
  );
  return rowCount === 1;
}

export async function summariesFor(matchId: string, game: number): Promise<InningsSummary[]> {
  const { rows } = await pool.query<{ summary: InningsSummary }>(
    'SELECT summary FROM innings_summaries WHERE match_id = $1 AND game = $2 ORDER BY innings',
    [matchId, game],
  );
  return rows.map((r) => r.summary);
}

/**
 * Called after the ball that ends an innings is committed. Runs off the live path (the
 * next ball doesn't wait for the LLM), stores the summary once and broadcasts it.
 */
export async function publishInningsSummary(matchId: string, game: number, innings: number, llm?: LlmClient | null) {
  const match = await getMatch(matchId);
  if (!match) return null;
  const summary = await summariseInnings(match, await gameBalls(matchId, game), innings, llm);
  if (!summary || !(await saveSummary(summary))) return null;
  matchEvents.publish({ kind: 'message', matchId, message: { type: 'innings_summary', matchId, summary } });
  return summary;
}

const BACKFILL_AFTER_MS = 20_000;

/**
 * Summaries for every completed innings of a game. Any missing one (its instance died
 * before writing it) is rebuilt, once it is 20 s old, from the balls with templates, so the list is never short.
 */
export async function ensureSummaries(matchId: string, game: number): Promise<InningsSummary[]> {
  const stored = await summariesFor(matchId, game);
  const match = await getMatch(matchId);
  if (!match) return stored;
  const balls = await gameBalls(matchId, game);
  const complete = buildScoreboard(match, balls, game).innings.filter((i) => i.complete).map((i) => i.innings);
  // Leave a just-finished innings to its publisher (whose LLM call may still be running).
  const settled = (n: number) => {
    const last = balls.filter((b) => b.innings === n).at(-1);
    return !last || Date.now() - Date.parse(last.createdAt) > BACKFILL_AFTER_MS;
  };
  const missing = complete.filter((n) => !stored.some((s) => s.innings === n) && settled(n));
  if (!missing.length) return stored;
  for (const n of missing) {
    const s = await summariseInnings(match, balls, n, null);
    if (s) await saveSummary(s);
  }
  return summariesFor(matchId, game);
}
