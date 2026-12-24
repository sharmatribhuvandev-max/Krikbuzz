import { isLegal, type Ball, type MatchInfo } from '../cricket/types.js';
import type { NewBall } from '../matches/repo.js';
import { weighted, type Rng } from './rng.js';
import { bowlingAttack, squad } from './squads.js';

/** Where the match stands before the next delivery. */
export interface SimState {
  game: number;
  innings: number;
  runs: number;
  wickets: number;
  legalBalls: number;
  striker: string;
  nonStriker: string;
  nextBatter: number; // index into the batting order
  target: number | null;
}

const OUTCOMES = {
  dot: 34,
  one: 30,
  two: 9,
  three: 1,
  four: 11,
  six: 5,
  wicket: 4.5,
  wide: 3,
  noball: 1,
  legbye: 1,
  bye: 0.5,
};
const WICKET_KINDS = { bowled: 3, caught: 6, lbw: 2, 'run out': 1, stumped: 0.5 };
const RUNS: Record<string, number> = { dot: 0, one: 1, two: 2, three: 3, four: 4, six: 6 };

const battingTeam = (m: MatchInfo, innings: number) => (innings % 2 === 1 ? m.teamA : m.teamB);
const bowlingTeam = (m: MatchInfo, innings: number) => (innings % 2 === 1 ? m.teamB : m.teamA);

function freshInnings(m: MatchInfo, game: number, innings: number, target: number | null): SimState {
  const order = squad(battingTeam(m, innings));
  return { game, innings, runs: 0, wickets: 0, legalBalls: 0, striker: order[0], nonStriker: order[1], nextBatter: 2, target };
}

export function inningsOver(m: MatchInfo, s: SimState): boolean {
  return (
    s.wickets >= 10 ||
    s.legalBalls >= m.oversPerInnings * 6 ||
    (s.innings === 2 && s.target !== null && s.runs >= s.target)
  );
}

/** Runs the batters physically ran, which decides whether they swap ends. */
function runsRan(b: Ball | NewBall): number {
  if (b.extraType === 'wide') return Math.max(0, b.extras - 1);
  if (b.extraType === 'bye' || b.extraType === 'legbye') return b.extras;
  return b.runsBat;
}

function apply(m: MatchInfo, s: SimState, b: Ball | NewBall): SimState {
  const next = { ...s, runs: s.runs + b.runsBat + b.extras };
  if (isLegal(b)) next.legalBalls++;

  if (b.isWicket) {
    next.wickets++;
    const order = squad(battingTeam(m, s.innings));
    const incoming = order[next.nextBatter++] ?? '';
    // The dismissed batter (always the one on strike in this simulator) is replaced.
    if (b.batter === next.nonStriker) next.nonStriker = incoming;
    else next.striker = incoming;
  } else if (runsRan(b) % 2 === 1) {
    [next.striker, next.nonStriker] = [next.nonStriker, next.striker];
  }

  if (isLegal(b) && next.legalBalls % 6 === 0) {
    [next.striker, next.nonStriker] = [next.nonStriker, next.striker];
  }
  return next;
}

/**
 * Rebuilds the state from the stored balls of the current game, then moves on to the
 * next innings or the next game if the last one has finished. Because the state is
 * derived from storage, a restarted or different instance carries on exactly where
 * the last ball left off.
 */
export function replayState(m: MatchInfo, gameBalls: Ball[]): SimState {
  const game = gameBalls.at(-1)?.game ?? 1;
  let s = freshInnings(m, game, 1, null);
  for (const b of gameBalls) {
    if (b.innings !== s.innings) s = freshInnings(m, game, b.innings, s.runs + 1);
    s = apply(m, s, b);
  }
  if (!inningsOver(m, s)) return s;
  return s.innings === 1 ? freshInnings(m, game, 2, s.runs + 1) : freshInnings(m, game + 1, 1, null);
}

/** Chooses the next delivery. Pure given the RNG. */
export function nextDelivery(m: MatchInfo, s: SimState, rng: Rng): NewBall {
  const attack = bowlingAttack(bowlingTeam(m, s.innings));
  const over = Math.floor(s.legalBalls / 6);
  const base = {
    game: s.game,
    innings: s.innings,
    over,
    batter: s.striker,
    bowler: attack[over % attack.length],
    runsBat: 0,
    extras: 0,
    extraType: null,
    isWicket: false,
    wicketKind: null,
  } satisfies Omit<NewBall, 'ballInOver'>;
  const legalSoFar = s.legalBalls % 6;

  const outcome = weighted(rng, OUTCOMES);
  if (outcome === 'wide' || outcome === 'noball') {
    const extra: NewBall = { ...base, ballInOver: legalSoFar, extraType: outcome, extras: 1 };
    if (outcome === 'noball' && rng() < 0.3) extra.runsBat = rng() < 0.5 ? 4 : 1;
    return extra;
  }

  const ball: NewBall = { ...base, ballInOver: legalSoFar + 1 };
  if (outcome === 'wicket') {
    ball.isWicket = true;
    ball.wicketKind = weighted(rng, WICKET_KINDS);
  } else if (outcome === 'bye' || outcome === 'legbye') {
    ball.extraType = outcome;
    ball.extras = rng() < 0.7 ? 1 : 4;
  } else {
    ball.runsBat = RUNS[outcome];
  }
  return ball;
}

/** Advances a state by one delivery (used by tests to play a whole game in memory). */
export function advance(m: MatchInfo, s: SimState, b: NewBall): SimState {
  const next = apply(m, s, b);
  if (!inningsOver(m, next)) return next;
  return next.innings === 1
    ? freshInnings(m, next.game, 2, next.runs + 1)
    : freshInnings(m, next.game + 1, 1, null);
}
