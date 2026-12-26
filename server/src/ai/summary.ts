import { buildScoreboard, type InningsScore } from '../cricket/scoreboard.js';
import { totalRuns, type Ball, type MatchInfo } from '../cricket/types.js';
import { numbersIn } from './grounding.js';
import { getLlm, parseJsonObject, withTimeout, type LlmClient } from './llm.js';

export type HighlightKind = 'batter' | 'bowler' | 'over' | 'boundaries' | 'extras';

export interface Highlight {
  kind: HighlightKind;
  text: string;
}

export interface InningsSummary {
  matchId: string;
  game: number;
  innings: number;
  battingTeam: string;
  score: string; // "47/3"
  overs: string; // "5.0"
  runRate: number;
  headline: string;
  highlights: Highlight[]; // exactly 3
  source: 'llm' | 'template';
}

/** A highlight plus the player names its text must keep if the LLM rewrites it. */
interface Candidate extends Highlight {
  names: string[];
}

const ordinal = (n: number) => {
  const s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th';
  return `${n}${s}`;
};
const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

/**
 * The three moments that defined an innings, picked by code from the stored balls:
 * the top scorer, the best bowler and the most expensive over. When one of those doesn't
 * exist (no bowler has bowled a full over, say), boundaries and extras fill in.
 */
export function pickHighlights(inn: InningsScore, balls: Ball[]): Candidate[] {
  const picks: Candidate[] = [];

  const top = [...inn.batters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0];
  if (top && top.runs > 0) {
    const shots = [top.fours && plural(top.fours, 'four'), top.sixes && plural(top.sixes, 'six', 'sixes')].filter(Boolean);
    picks.push({
      kind: 'batter',
      names: [top.name],
      text: `${top.name} top-scored with ${top.runs}${top.out ? '' : ' not out'} off ${plural(top.balls, 'ball')}${shots.length ? ` (${shots.join(', ')})` : ''}.`,
    });
  }

  const wicketTakers = inn.bowlers.filter((b) => b.wickets > 0).sort((a, b) => b.wickets - a.wickets || a.runs - b.runs);
  const tightest = inn.bowlers.filter((b) => b.legalBalls >= 6).sort((a, b) => a.economy - b.economy)[0];
  if (wicketTakers[0]) {
    const b = wicketTakers[0];
    picks.push({ kind: 'bowler', names: [b.name], text: `${b.name} took ${b.wickets} for ${b.runs} in ${b.overs} overs.` });
  } else if (tightest) {
    picks.push({ kind: 'bowler', names: [tightest.name], text: `${tightest.name} was the tightest bowler, conceding ${tightest.runs} in ${tightest.overs} overs.` });
  }

  const overs = new Map<number, { runs: number; wickets: number; bowler: string }>();
  for (const b of balls) {
    const o = overs.get(b.over) ?? { runs: 0, wickets: 0, bowler: b.bowler };
    o.runs += totalRuns(b);
    if (b.isWicket) o.wickets++;
    overs.set(b.over, o);
  }
  const [overIdx, big] = [...overs].sort((a, b) => b[1].runs - a[1].runs || a[0] - b[0])[0] ?? [];
  if (big && big.runs > 0) {
    picks.push({
      kind: 'over',
      names: [big.bowler],
      text: `The ${ordinal(overIdx! + 1)} over, bowled by ${big.bowler}, was the most expensive: ${plural(big.runs, 'run')}${big.wickets ? ` and ${plural(big.wickets, 'wicket')}` : ''}.`,
    });
  }

  const fours = inn.batters.reduce((n, b) => n + b.fours, 0);
  const sixes = inn.batters.reduce((n, b) => n + b.sixes, 0);
  if (picks.length < 3 && fours + sixes > 0) {
    picks.push({ kind: 'boundaries', names: [inn.battingTeam], text: `${inn.battingTeam} hit ${plural(fours, 'four')} and ${plural(sixes, 'six', 'sixes')}.` });
  }
  if (picks.length < 3) {
    picks.push({ kind: 'extras', names: [inn.bowlingTeam], text: `${inn.bowlingTeam} gave away ${plural(inn.extras.total, 'extra')}.` });
  }
  if (picks.length < 3) {
    picks.push({ kind: 'extras', names: [inn.battingTeam], text: `${inn.battingTeam} lost ${plural(inn.wickets, 'wicket')} in ${inn.overs} overs.` });
  }
  return picks.slice(0, 3);
}

function headlineFor(match: MatchInfo, inn: InningsScore, result: string | null): string {
  if (inn.innings === 2 && result) return `${result}: ${inn.battingTeam} finished on ${inn.runs}/${inn.wickets} in ${inn.overs} overs.`;
  if (inn.wickets >= 10) return `${inn.battingTeam} were bowled out for ${inn.runs} in ${inn.overs} overs, setting a target of ${inn.runs + 1}.`;
  return `${inn.battingTeam} posted ${inn.runs}/${inn.wickets} from ${inn.overs} overs, setting a target of ${inn.runs + 1}.`;
}

/**
 * An LLM rewrite of a template line is kept only if it adds no number, keeps every player
 * or team name, and stays one short sentence. Anything else falls back to the template.
 */
export function validateRewrite(text: unknown, original: { text: string; names: string[] }): text is string {
  if (typeof text !== 'string') return false;
  const line = text.trim();
  if (!line || line.includes('\n') || line.length > 200) return false;
  const allowed = new Set(numbersIn(original.text));
  if (numbersIn(line).some((n) => !allowed.has(n))) return false;
  return original.names.every((n) => line.toLowerCase().includes(n.toLowerCase()));
}

const SYSTEM_PROMPT = `You are a cricket commentator writing an end-of-innings summary.
You get a headline and three highlights, each already correct. Rewrite each one as a single lively sentence.
Rules: keep every number exactly as given and add no new ones; keep every player and team name; do not invent events.
Reply with JSON only: {"headline": string, "highlights": [string, string, string]}.`;

/** Builds the summary for one completed innings of one game. Never throws because of the LLM. */
export async function summariseInnings(
  match: MatchInfo,
  gameBalls: Ball[],
  innings: number,
  llm: LlmClient | null = getLlm(),
  timeoutMs = 6000,
): Promise<InningsSummary | null> {
  const sb = buildScoreboard(match, gameBalls);
  const inn = sb.innings.find((i) => i.innings === innings);
  if (!inn || !inn.complete) return null;

  const picks = pickHighlights(inn, gameBalls.filter((b) => b.innings === innings));
  const headline = { text: headlineFor(match, inn, sb.result), names: [inn.battingTeam] };
  let finalHeadline = headline.text;
  let highlights: Highlight[] = picks.map(({ kind, text }) => ({ kind, text }));
  let source: InningsSummary['source'] = 'template';

  if (llm) {
    try {
      const reply = await withTimeout(
        llm.complete(
          [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: JSON.stringify({ headline: headline.text, highlights: picks.map((p) => p.text) }) },
          ],
          { maxTokens: 300, temperature: 0.7, timeoutMs, json: true },
        ),
        timeoutMs,
      );
      const out = parseJsonObject(reply);
      const rewritten = Array.isArray(out?.highlights) ? out.highlights : [];
      if (validateRewrite(out?.headline, headline)) {
        finalHeadline = (out!.headline as string).trim();
        source = 'llm';
      }
      highlights = picks.map((p, i) => {
        if (!validateRewrite(rewritten[i], p)) return { kind: p.kind, text: p.text };
        source = 'llm';
        return { kind: p.kind, text: (rewritten[i] as string).trim() };
      });
    } catch {
      // templates stand
    }
  }

  return {
    matchId: match.id,
    game: sb.game,
    innings,
    battingTeam: inn.battingTeam,
    score: `${inn.runs}/${inn.wickets}`,
    overs: inn.overs,
    runRate: inn.runRate,
    headline: finalHeadline,
    highlights,
    source,
  };
}
