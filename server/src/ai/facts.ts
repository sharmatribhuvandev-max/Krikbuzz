import { buildScoreboard, type BatterLine, type BowlerLine, type Scoreboard } from '../cricket/scoreboard.js';
import type { Ball, MatchInfo } from '../cricket/types.js';
import { replayState } from '../sim/engine.js';

export interface MatchFacts {
  match: { title: string; teamA: string; teamB: string; oversPerInnings: number };
  game: number;
  status: Scoreboard['status'];
  innings: Scoreboard['innings'];
  target: number | null;
  requiredRunRate: number | null;
  runsNeeded: number | null;
  ballsRemaining: number | null;
  result: string | null;
  atCrease: { striker: BatterLine | null; nonStriker: BatterLine | null; bowler: string | null } | null;
  lastBall: { over: string; batter: string; bowler: string; runs: number; wicket: string | null } | null;
}

/**
 * Everything "Ask the match" may know, computed from stored balls for the current game.
 * It is the single source for both the rule-based answers and the LLM prompt.
 */
export function buildFacts(match: MatchInfo, balls: Ball[]): MatchFacts {
  const sb = buildScoreboard(match, balls);
  const current = sb.innings.at(-1);
  const live = sb.status === 'live' && current && !current.complete;

  let atCrease: MatchFacts['atCrease'] = null;
  if (live) {
    const s = replayState(match, balls);
    // A batter who hasn't faced yet has no card line: show them at 0 off 0.
    const find = (name: string): BatterLine | null =>
      !name ? null : (current.batters.find((b) => b.name === name) ?? { name, runs: 0, balls: 0, fours: 0, sixes: 0, strikeRate: 0, out: false, howOut: null });
    const lastBowler = balls.at(-1)?.innings === current.innings ? balls.at(-1)!.bowler : null;
    atCrease = { striker: find(s.striker), nonStriker: find(s.nonStriker), bowler: lastBowler };
  }

  let runsNeeded: number | null = null;
  let ballsRemaining: number | null = null;
  if (sb.target !== null && current?.innings === 2 && !current.complete) {
    runsNeeded = sb.target - current.runs;
    ballsRemaining = match.oversPerInnings * 6 - current.legalBalls;
  }

  const last = balls.at(-1);
  return {
    match: { title: match.title, teamA: match.teamA, teamB: match.teamB, oversPerInnings: match.oversPerInnings },
    game: sb.game,
    status: sb.status,
    innings: sb.innings,
    target: sb.target,
    requiredRunRate: sb.requiredRunRate,
    runsNeeded,
    ballsRemaining,
    result: sb.result,
    atCrease,
    lastBall: last
      ? {
          over: `${last.over}.${last.ballInOver}`,
          batter: last.batter,
          bowler: last.bowler,
          runs: last.runsBat + last.extras,
          wicket: last.isWicket ? (last.wicketKind ?? 'out') : null,
        }
      : null,
  };
}

export const allBatters = (f: MatchFacts) => f.innings.flatMap((i) => i.batters.map((b) => ({ ...b, team: i.battingTeam })));
export const allBowlers = (f: MatchFacts): (BowlerLine & { team: string })[] =>
  f.innings.flatMap((i) => i.bowlers.map((b) => ({ ...b, team: i.bowlingTeam })));
