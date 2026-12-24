export type ExtraType = 'wide' | 'noball' | 'bye' | 'legbye';

/** One delivery, as stored and as sent to clients. `over` is 0-based. */
export interface Ball {
  seq: number;
  game: number;
  innings: number;
  over: number;
  ballInOver: number;
  batter: string;
  bowler: string;
  runsBat: number;
  extras: number;
  extraType: ExtraType | null;
  isWicket: boolean;
  wicketKind: string | null;
  commentary: string | null;
  createdAt: string;
}

export interface MatchInfo {
  id: string;
  title: string;
  teamA: string;
  teamB: string;
  status: 'upcoming' | 'live' | 'completed';
  oversPerInnings: number;
}

/** Wides and no-balls are re-bowled: they don't count towards the over. */
export const isLegal = (b: Pick<Ball, 'extraType'>) =>
  b.extraType !== 'wide' && b.extraType !== 'noball';

export const totalRuns = (b: Pick<Ball, 'runsBat' | 'extras'>) => b.runsBat + b.extras;
