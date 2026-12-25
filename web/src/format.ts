import type { Ball } from './types';

export type Tone = 'wicket' | 'six' | 'four' | 'extra' | 'dot' | 'runs';

/** Short label and colour tone for a delivery: W, 6, 4, Wd, Nb+4, 2Lb, •, 1… */
export function outcome(b: Ball): { label: string; tone: Tone; spoken: string } {
  if (b.isWicket) return { label: 'W', tone: 'wicket', spoken: `wicket, ${b.batter} ${b.wicketKind ?? 'out'}` };
  if (b.extraType === 'wide') return { label: b.extras > 1 ? `${b.extras}Wd` : 'Wd', tone: 'extra', spoken: 'wide' };
  if (b.extraType === 'noball') {
    return { label: b.runsBat ? `Nb+${b.runsBat}` : 'Nb', tone: 'extra', spoken: `no ball${b.runsBat ? ` and ${b.runsBat} runs` : ''}` };
  }
  if (b.extraType === 'bye') return { label: `${b.extras}B`, tone: 'extra', spoken: `${b.extras} byes` };
  if (b.extraType === 'legbye') return { label: `${b.extras}Lb`, tone: 'extra', spoken: `${b.extras} leg byes` };
  if (b.runsBat === 6) return { label: '6', tone: 'six', spoken: 'six' };
  if (b.runsBat === 4) return { label: '4', tone: 'four', spoken: 'four' };
  if (b.runsBat === 0) return { label: '•', tone: 'dot', spoken: 'no run' };
  return { label: String(b.runsBat), tone: 'runs', spoken: `${b.runsBat} run${b.runsBat === 1 ? '' : 's'}` };
}

export const overLabel = (b: Ball) => `${b.over}.${b.ballInOver}`;
