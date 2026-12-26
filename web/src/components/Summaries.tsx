import { useEffect, useState } from 'react';
import { endpoints } from '../api';
import type { InningsSummary } from '../types';
import type { Subscribe } from './common';

/**
 * End-of-innings summaries for the game on screen. Between games (the demo loops) the
 * previous game's result stays up until the new game's first innings is summarised.
 */
export function useSummaries(matchId: string, game: number, subscribe: Subscribe): InningsSummary[] {
  const [all, setAll] = useState<InningsSummary[]>([]);

  useEffect(() => {
    let cancelled = false;
    const games = game > 1 ? [game - 1, game] : [game];
    Promise.all(games.map((g) => endpoints.summaries(matchId, g)))
      .then((results) => {
        if (!cancelled) setAll((prev) => merge(prev, results.flatMap((r) => r.summaries)));
      })
      .catch(() => {}); // summaries are extra: the match screen works without them
    return () => {
      cancelled = true;
    };
  }, [matchId, game]);

  useEffect(
    () =>
      subscribe((msg) => {
        if (msg.type === 'innings_summary') setAll((prev) => merge(prev, [msg.summary as InningsSummary]));
      }),
    [subscribe],
  );

  return visibleSummaries(all, game);
}

const key = (s: InningsSummary) => `${s.game}:${s.innings}`;

function merge(prev: InningsSummary[], add: InningsSummary[]) {
  const byKey = new Map(prev.map((s) => [key(s), s]));
  for (const s of add) byKey.set(key(s), s);
  return [...byKey.values()];
}

/** This game's summaries, newest first; or, before there are any, the last game's result. */
export function visibleSummaries(all: InningsSummary[], game: number): InningsSummary[] {
  const current = all.filter((s) => s.game === game).sort((a, b) => b.innings - a.innings);
  if (current.length) return current;
  return all.filter((s) => s.game === game - 1 && s.innings === 2);
}

export function InningsSummaries({ summaries, game }: { summaries: InningsSummary[]; game: number }) {
  if (!summaries.length) return null;
  return (
    <div className="summaries">
      {summaries.map((s) => {
        const title = s.innings === 2 ? (s.game < game ? 'Last game' : 'Match summary') : 'Innings break';
        return (
          <section key={key(s)} className="card summary" aria-labelledby={`summary-${s.game}-${s.innings}`}>
            <h2 id={`summary-${s.game}-${s.innings}`}>
              {title}
              <span className="muted">
                {' '}
                · {s.battingTeam} {s.score} ({s.overs} ov)
              </span>
            </h2>
            <p className="headline">{s.headline}</p>
            <ol className="highlights">
              {s.highlights.map((h, i) => (
                <li key={i} data-kind={h.kind}>
                  {h.text}
                </li>
              ))}
            </ol>
          </section>
        );
      })}
    </div>
  );
}
