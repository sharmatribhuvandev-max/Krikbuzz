import { isLegal, totalRuns, type Ball, type MatchInfo } from './types.js';

export interface BatterLine {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  out: boolean;
  howOut: string | null;
}

export interface BowlerLine {
  name: string;
  legalBalls: number;
  overs: string;
  runs: number;
  wickets: number;
  economy: number;
}

export interface InningsScore {
  innings: number;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  extras: { wides: number; noballs: number; byes: number; legbyes: number; total: number };
  batters: BatterLine[];
  bowlers: BowlerLine[];
  complete: boolean;
}

export interface Scoreboard {
  matchId: string;
  game: number;
  status: 'not_started' | 'live' | 'completed';
  currentInnings: number | null;
  innings: InningsScore[];
  target: number | null;
  requiredRunRate: number | null;
  result: string | null;
  lastSeq: number;
}

const MAX_WICKETS = 10;
const round2 = (n: number) => Math.round(n * 100) / 100;

/** 27 legal balls → "4.3". */
export const formatOvers = (legalBalls: number) => `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;

/** Runs per 6 legal balls; 0 before the first legal ball. */
export const runRate = (runs: number, legalBalls: number) =>
  legalBalls === 0 ? 0 : round2((runs * 6) / legalBalls);

/** Bowlers are not credited with run outs. */
const bowlerGetsWicket = (kind: string | null) => kind !== 'run out';

/**
 * Builds the scorecard for one game from its deliveries, in seq order.
 * Innings 1 is batted by team A. Overs count legal balls only.
 */
export function buildScoreboard(match: MatchInfo, balls: Ball[], game = balls.at(-1)?.game ?? 1): Scoreboard {
  const maxBalls = match.oversPerInnings * 6;
  const byInnings = new Map<number, Ball[]>();
  for (const b of balls) {
    if (b.game !== game) continue;
    if (!byInnings.has(b.innings)) byInnings.set(b.innings, []);
    byInnings.get(b.innings)!.push(b);
  }

  const innings: InningsScore[] = [];
  let target: number | null = null;
  for (const n of [...byInnings.keys()].sort((a, b) => a - b)) {
    const score = scoreInnings(match, n, byInnings.get(n)!, maxBalls, target);
    innings.push(score);
    if (n === 1) target = score.runs + 1;
  }

  const first = innings.find((i) => i.innings === 1);
  const second = innings.find((i) => i.innings === 2);
  const result = first?.complete && second?.complete ? describeResult(first, second) : null;
  const current = innings.at(-1);

  let requiredRunRate: number | null = null;
  if (second && !second.complete && target !== null) {
    const ballsLeft = maxBalls - second.legalBalls;
    requiredRunRate = ballsLeft > 0 ? round2(((target - second.runs) * 6) / ballsLeft) : null;
  }

  return {
    matchId: match.id,
    game,
    status: innings.length === 0 ? 'not_started' : result ? 'completed' : 'live',
    currentInnings: current?.innings ?? null,
    innings,
    target: second || first?.complete ? target : null,
    requiredRunRate,
    result,
    lastSeq: balls.at(-1)?.seq ?? 0,
  };
}

function scoreInnings(
  match: MatchInfo,
  n: number,
  balls: Ball[],
  maxBalls: number,
  target: number | null,
): InningsScore {
  const batters = new Map<string, BatterLine>();
  const bowlers = new Map<string, BowlerLine>();
  const extras = { wides: 0, noballs: 0, byes: 0, legbyes: 0, total: 0 };
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;

  for (const b of balls) {
    const legal = isLegal(b);
    runs += totalRuns(b);
    if (legal) legalBalls++;

    const bat = batters.get(b.batter) ?? newBatter(b.batter);
    batters.set(b.batter, bat);
    bat.runs += b.runsBat;
    if (b.extraType !== 'wide') bat.balls++; // a no-ball counts as faced, a wide doesn't
    if (b.runsBat === 4) bat.fours++;
    if (b.runsBat === 6) bat.sixes++;

    const bowl = bowlers.get(b.bowler) ?? newBowler(b.bowler);
    bowlers.set(b.bowler, bowl);
    if (legal) bowl.legalBalls++;
    // Byes and leg byes are not the bowler's fault.
    bowl.runs += b.runsBat + (b.extraType === 'wide' || b.extraType === 'noball' ? b.extras : 0);

    if (b.extraType === 'wide') extras.wides += b.extras;
    else if (b.extraType === 'noball') extras.noballs += b.extras;
    else if (b.extraType === 'bye') extras.byes += b.extras;
    else if (b.extraType === 'legbye') extras.legbyes += b.extras;
    extras.total += b.extras;

    if (b.isWicket) {
      wickets++;
      bat.out = true;
      bat.howOut = b.wicketKind ?? 'out';
      if (bowlerGetsWicket(b.wicketKind)) bowl.wickets++;
    }
  }

  for (const bat of batters.values()) bat.strikeRate = bat.balls ? round2((bat.runs * 100) / bat.balls) : 0;
  for (const bowl of bowlers.values()) {
    bowl.overs = formatOvers(bowl.legalBalls);
    bowl.economy = runRate(bowl.runs, bowl.legalBalls);
  }

  const chased = n === 2 && target !== null && runs >= target;
  return {
    innings: n,
    battingTeam: n % 2 === 1 ? match.teamA : match.teamB,
    bowlingTeam: n % 2 === 1 ? match.teamB : match.teamA,
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: runRate(runs, legalBalls),
    extras,
    batters: [...batters.values()],
    bowlers: [...bowlers.values()],
    complete: wickets >= MAX_WICKETS || legalBalls >= maxBalls || chased,
  };
}

function describeResult(first: InningsScore, second: InningsScore): string {
  if (second.runs > first.runs) {
    const margin = MAX_WICKETS - second.wickets;
    return `${second.battingTeam} won by ${margin} wicket${margin === 1 ? '' : 's'}`;
  }
  if (second.runs === first.runs) return 'Match tied';
  const margin = first.runs - second.runs;
  return `${first.battingTeam} won by ${margin} run${margin === 1 ? '' : 's'}`;
}

const newBatter = (name: string): BatterLine => ({
  name,
  runs: 0,
  balls: 0,
  fours: 0,
  sixes: 0,
  strikeRate: 0,
  out: false,
  howOut: null,
});

const newBowler = (name: string): BowlerLine => ({
  name,
  legalBalls: 0,
  overs: '0.0',
  runs: 0,
  wickets: 0,
  economy: 0,
});
