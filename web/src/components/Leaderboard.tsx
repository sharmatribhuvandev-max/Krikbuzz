import { useCallback, useEffect, useState } from 'react';
import { endpoints } from '../api';
import { useAuth } from '../auth';
import type { LeaderboardEntry } from '../types';
import { errorText, type Subscribe } from './common';

export function LeaderboardTable({ entries, me }: { entries: LeaderboardEntry[]; me?: LeaderboardEntry | null }) {
  if (!entries.length) return <p className="empty">No scores yet. Predict an over to get on the board!</p>;
  const meShown = me && entries.some((e) => e.userId === me.userId);
  return (
    <table className="board">
      <caption className="sr-only">Prediction leaderboard</caption>
      <thead>
        <tr>
          <th scope="col">#</th>
          <th scope="col">Fan</th>
          <th scope="col">Exact</th>
          <th scope="col">Pts</th>
        </tr>
      </thead>
      <tbody>
        {entries.map((e) => (
          <tr key={e.userId} className={me?.userId === e.userId ? 'me' : undefined} aria-current={me?.userId === e.userId ? 'true' : undefined}>
            <td>{e.rank <= 3 ? ['🥇', '🥈', '🥉'][e.rank - 1] : e.rank}</td>
            <th scope="row">{e.name}</th>
            <td>{e.exact}</td>
            <td>
              <strong>{e.points}</strong>
            </td>
          </tr>
        ))}
      </tbody>
      {me && !meShown && (
        <tfoot>
          <tr className="me">
            <td>{me.rank}</td>
            <th scope="row">You</th>
            <td>{me.exact}</td>
            <td>
              <strong>{me.points}</strong>
            </td>
          </tr>
        </tfoot>
      )}
    </table>
  );
}

export function LeaderboardPanel({ matchId, subscribe }: { matchId: string; subscribe: Subscribe }) {
  const { user } = useAuth();
  const [entries, setEntries] = useState<LeaderboardEntry[] | null>(null);
  const [me, setMe] = useState<LeaderboardEntry | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await endpoints.leaderboard(matchId);
      setEntries(res.leaderboard);
      setMe(res.me ?? null);
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
  }, [matchId]);

  useEffect(() => {
    void load();
  }, [load, user]);

  useEffect(
    () =>
      subscribe((msg) => {
        // The broadcast carries the top 10; refresh our own rank only if we're signed in.
        if (msg.type === 'leaderboard') {
          setEntries(msg.leaderboard as LeaderboardEntry[]);
          if (user) void load();
        }
      }),
    [subscribe, user, load],
  );

  if (error && !entries) {
    return (
      <p className="error" role="alert">
        {error} <button className="link-inline" onClick={load}>Retry</button>
      </p>
    );
  }
  if (!entries) return <p className="muted" aria-busy="true">Loading leaderboard…</p>;
  return <LeaderboardTable entries={entries} me={me} />;
}
