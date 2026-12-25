import { isLegal, type Ball, type MatchInfo } from '../cricket/types.js';
import { replayState } from '../sim/engine.js';

export const BUCKETS = ['0-5', '6-10', '11+'] as const;
export type Bucket = (typeof BUCKETS)[number];

export const EXACT_POINTS = 10;
export const ADJACENT_POINTS = 3;

/** The bucket an over's total runs (extras included) falls in. */
export function bucketFor(runs: number): Bucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

/** 10 for the right bucket, 3 for the neighbouring one, 0 otherwise. */
export function pointsFor(predicted: Bucket, overRuns: number): number {
  const distance = Math.abs(BUCKETS.indexOf(predicted) - BUCKETS.indexOf(bucketFor(overRuns)));
  return distance === 0 ? EXACT_POINTS : distance === 1 ? ADJACENT_POINTS : 0;
}

export interface OverRef {
  game: number;
  innings: number;
  over: number;
}

/**
 * The over fans can currently predict: the over about to start if no ball of it has been
 * bowled yet, otherwise the one after it (or the first over of the next innings / game).
 */
export function openOver(match: MatchInfo, gameBalls: Ball[]): OverRef | null {
  const state = replayState(match, gameBalls);
  const current = Math.floor(state.legalBalls / 6);
  const started = gameBalls.some(
    (b) => b.game === state.game && b.innings === state.innings && b.over === current,
  );
  if (!started) return { game: state.game, innings: state.innings, over: current };
  if (current + 1 < match.oversPerInnings) return { game: state.game, innings: state.innings, over: current + 1 };
  if (state.innings === 1) return { game: state.game, innings: 2, over: 0 };
  return null; // last over of the match is under way
}

/** True if this delivery is the one that finishes its over (6th legal ball or end of innings). */
export function finishesOver(ball: Pick<Ball, 'extraType' | 'ballInOver'>, inningsEnded: boolean): boolean {
  return inningsEnded || (isLegal(ball) && ball.ballInOver === 6);
}
