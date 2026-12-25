import type { Ball } from '../cricket/types.js';
import type { MatchEvents } from '../events.js';
import { setCommentary } from '../matches/repo.js';
import { numbersInFacts, ungroundedNumbers } from './grounding.js';
import { getLlm, withTimeout, type LlmClient } from './llm.js';

/** The only facts commentary may use: this one delivery. */
export function ballFacts(b: Ball) {
  return {
    over: `${b.over}.${b.ballInOver}`,
    bowler: b.bowler,
    batter: b.batter,
    runsOffBat: b.runsBat,
    extras: b.extras,
    extraType: b.extraType,
    totalRuns: b.runsBat + b.extras,
    wicket: b.isWicket ? (b.wicketKind ?? 'out') : null,
  };
}

const pick = <T>(options: T[], seq: number) => options[seq % options.length];

/** Deterministic, factual fallback line: never adds detail the ball data doesn't have. */
export function templateCommentary(b: Ball): string {
  const to = `${b.bowler} to ${b.batter}`;
  if (b.isWicket) {
    const kind = b.wicketKind ?? 'out';
    return pick(
      [`${to}, OUT! ${b.batter} goes, ${kind}.`, `WICKET! ${b.batter} is ${kind}, ${b.bowler} strikes.`, `${to}, and that's the end of ${b.batter}: ${kind}!`],
      b.seq,
    );
  }
  if (b.extraType === 'wide') return `${to}, wide${b.extras > 1 ? `, ${b.extras} runs added` : ''}.`;
  if (b.extraType === 'noball') {
    return `${to}, no-ball${b.runsBat ? `, and ${b.runsBat} off the bat as well` : ''}. Free runs.`;
  }
  if (b.extraType === 'bye' || b.extraType === 'legbye') {
    return `${to}, ${b.extras} ${b.extraType === 'bye' ? 'bye' : 'leg bye'}${b.extras > 1 ? 's' : ''}.`;
  }
  switch (b.runsBat) {
    case 0:
      return pick([`${to}, no run.`, `${to}, dot ball. Good from ${b.bowler}.`, `${to}, defended, no run.`], b.seq);
    case 1:
      return pick([`${to}, a single.`, `${to}, one run.`, `${to}, they pick up a single.`], b.seq);
    case 4:
      return pick([`${to}, FOUR! ${b.batter} finds the boundary.`, `FOUR! ${b.batter} cashes in against ${b.bowler}.`], b.seq);
    case 6:
      return pick([`${to}, SIX! ${b.batter} clears the rope.`, `SIX! Huge hit from ${b.batter} off ${b.bowler}.`], b.seq);
    default:
      return `${to}, ${b.runsBat} runs.`;
  }
}

const SYSTEM_PROMPT = `You are a lively cricket commentator. Write ONE line (max 20 words) for a single delivery.
Use ONLY the facts in the JSON. Do not invent shot direction, fielders, speed, scores, totals, milestones,
records or any number that is not in the JSON. Mention the batter or bowler by name. No emojis or hashtags.`;

/**
 * Accepts an LLM line only if it is one short line, contains no number absent from the
 * ball, and agrees with the outcome (a six says six, a wicket says out, no wicket doesn't).
 */
export function validateCommentary(text: string, b: Ball): boolean {
  const line = text.trim();
  if (!line || line.includes('\n') || line.length > 180) return false;
  if (ungroundedNumbers(line, numbersInFacts(ballFacts(b))).length) return false;
  const saysWicket = /\b(wicket|out|dismiss\w*|bowled|caught|lbw|stumped|departs|gone)\b/i.test(line.replace(/\bout(side|swing)\b/gi, ''));
  if (b.isWicket !== saysWicket) return false;
  if (!b.isWicket && b.runsBat === 6 && !/\b(six|6|maximum)\b/i.test(line)) return false;
  if (!b.isWicket && b.runsBat === 4 && !/\b(four|4|boundary)\b/i.test(line)) return false;
  if (!b.isWicket && b.runsBat !== 6 && /\b(six|maximum)\b/i.test(line)) return false;
  if (!b.isWicket && b.runsBat !== 4 && /\bfour\b/i.test(line)) return false;
  return true;
}

export async function generateCommentary(
  b: Ball,
  llm: LlmClient | null = getLlm(),
  timeoutMs = 3000,
): Promise<{ text: string; source: 'llm' | 'template' }> {
  if (llm) {
    try {
      const reply = await withTimeout(
        llm.complete(
          [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: JSON.stringify(ballFacts(b)) },
          ],
          { maxTokens: 60, temperature: 0.8, timeoutMs },
        ),
        timeoutMs,
      );
      const line = reply.replace(/^["']|["']$/g, '').trim();
      if (validateCommentary(line, b)) return { text: line, source: 'llm' };
    } catch {
      // fall through to the template
    }
  }
  return { text: templateCommentary(b), source: 'template' };
}

/**
 * Generates commentary off the live path. Balls are published first; this worker picks
 * them up afterwards, stores the line and broadcasts { type: 'commentary', seq, text }.
 * Bounded concurrency and queue: under pressure it falls back to templates instantly
 * instead of falling behind the match.
 */
export class CommentaryWorker {
  private queue: { matchId: string; ball: Ball }[] = [];
  private active = 0;
  private off: (() => void) | null = null;

  constructor(
    private readonly events: MatchEvents,
    private readonly opts: {
      concurrency?: number;
      maxQueue?: number;
      llm?: () => LlmClient | null;
      store?: (matchId: string, seq: number, text: string) => Promise<boolean>;
    } = {},
  ) {}

  start() {
    this.off = this.events.subscribe((e) => {
      if (e.kind !== 'ball' || e.ball.commentary) return;
      if (this.queue.length >= (this.opts.maxQueue ?? 20)) {
        void this.finish(e.matchId, e.ball, templateCommentary(e.ball));
        return;
      }
      this.queue.push({ matchId: e.matchId, ball: e.ball });
      this.pump();
    });
    return this;
  }

  stop() {
    this.off?.();
    this.off = null;
  }

  private pump() {
    while (this.active < (this.opts.concurrency ?? 3) && this.queue.length) {
      const job = this.queue.shift()!;
      this.active++;
      const llm = (this.opts.llm ?? getLlm)();
      generateCommentary(job.ball, llm)
        .then((c) => this.finish(job.matchId, job.ball, c.text))
        .catch((err) => console.error('[commentary]', err))
        .finally(() => {
          this.active--;
          this.pump();
        });
    }
  }

  private async finish(matchId: string, ball: Ball, text: string) {
    try {
      const stored = await (this.opts.store ?? setCommentary)(matchId, ball.seq, text);
      if (stored) {
        this.events.publish({ kind: 'message', matchId, message: { type: 'commentary', matchId, seq: ball.seq, text } });
      }
    } catch (err) {
      console.error('[commentary] store failed', (err as Error).message);
    }
  }
}
