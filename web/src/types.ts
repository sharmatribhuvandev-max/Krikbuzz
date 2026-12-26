// Shared with the server: the web app computes the scorecard with the same pure code.
export type { Ball, MatchInfo, ExtraType } from '../../server/src/cricket/types';
export type { Scoreboard, InningsScore, BatterLine, BowlerLine } from '../../server/src/cricket/scoreboard';

export type { Prediction, LeaderboardEntry, OverResult } from '../../server/src/predictions/repo';
export type { Bucket, OverRef } from '../../server/src/predictions/scoring';
export type { ChatMessageView as ChatMessage } from '../../server/src/chat/repo';
export type { InningsSummary, Highlight } from '../../server/src/ai/summary';

export interface User {
  id: number;
  email: string;
  name: string;
  role: 'fan' | 'admin';
}
