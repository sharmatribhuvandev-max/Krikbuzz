import type pg from 'pg';
import { pool } from '../db/pool.js';
import type { Ball } from '../cricket/types.js';
import { matchEvents } from '../events.js';
import { currentGameBalls, dueSimulations, getMatch, insertBallTx, withTransaction } from '../matches/repo.js';
import { nextDelivery, replayState } from './engine.js';
import type { Rng } from './rng.js';

/**
 * Bowls one ball for a match. A transaction-scoped advisory lock serialises writers per
 * match, so the state replayed from storage is never stale, even with several instances
 * or an admin "step" racing the automatic loop.
 */
export async function bowlNextBall(matchId: string, rng: Rng = Math.random): Promise<Ball> {
  const ball = await withTransaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('ball:' || $1))", [matchId]);
    const match = await getMatch(matchId, client);
    if (!match) throw new Error(`Unknown match ${matchId}`);
    const state = replayState(match, await currentGameBalls(matchId, client));
    return insertBallTx(client, matchId, nextDelivery(match, state, rng));
  });
  // Publish only after commit, so subscribers never see a ball that could roll back.
  matchEvents.emitBall(matchId, ball);
  return ball;
}

const LEADER_LOCK_SQL = "SELECT pg_try_advisory_lock(hashtext('krikbuzz:simulator-leader')) AS ok";

/**
 * Drives every match whose simulation is running. Only the instance holding the leader
 * lock bowls; the others keep trying, so if the leader dies (its connection and lock go
 * with it) another instance takes over within a second.
 */
export class SimulationRunner {
  private stopped = true;
  private leaderClient: pg.PoolClient | null = null;
  private loop: Promise<void> | null = null;

  constructor(private readonly pollMs = 200) {}

  get isLeader() {
    return this.leaderClient !== null;
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.loop = this.run();
  }

  async stop() {
    this.stopped = true;
    await this.loop;
    this.releaseLeadership();
  }

  private async run() {
    while (!this.stopped) {
      try {
        if (!this.leaderClient) await this.tryBecomeLeader();
        if (this.leaderClient) {
          for (const matchId of await dueSimulations()) {
            await bowlNextBall(matchId);
          }
        }
      } catch (err) {
        console.error('[simulator]', (err as Error).message);
      }
      await new Promise((r) => setTimeout(r, this.leaderClient ? this.pollMs : 1000));
    }
  }

  private async tryBecomeLeader() {
    const client = await pool.connect();
    try {
      const { rows } = await client.query<{ ok: boolean }>(LEADER_LOCK_SQL);
      if (!rows[0]?.ok) {
        client.release();
        return;
      }
    } catch (err) {
      client.release();
      throw err;
    }
    client.on('error', () => this.releaseLeadership(true));
    this.leaderClient = client;
    console.log('[simulator] this instance is the simulator leader');
  }

  private releaseLeadership(broken = false) {
    const client = this.leaderClient;
    this.leaderClient = null;
    // Releasing with destroy=true closes the connection, which frees the session lock.
    client?.release(true);
    if (broken) console.warn('[simulator] lost the leader connection; will retry');
  }
}
