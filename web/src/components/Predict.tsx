import { useCallback, useEffect, useState } from 'react';
import { pointsFor } from '../../../server/src/predictions/scoring';
import { ApiError, endpoints } from '../api';
import { useAuth } from '../auth';
import type { Ball, Bucket, OverRef, Prediction } from '../types';
import { errorText, SignInPrompt, type Subscribe } from './common';

export const BUCKETS: { id: Bucket; label: string }[] = [
  { id: '0-5', label: '0–5' },
  { id: '6-10', label: '6–10' },
  { id: '11+', label: '11+' },
];

const overName = (r: OverRef) => `Over ${r.over + 1}${r.innings === 2 ? ' (2nd innings)' : ''}`;
const sameOver = (a: OverRef, b: OverRef) => a.game === b.game && a.innings === b.innings && a.over === b.over;

export function BucketPicker(p: {
  open: OverRef;
  picked: Bucket | null;
  busy: boolean;
  onPick: (b: Bucket) => void;
}) {
  return (
    <fieldset className="buckets" disabled={p.busy || p.picked !== null}>
      <legend>
        <strong>{overName(p.open)}</strong>: how many runs?
      </legend>
      <div className="bucket-row">
        {BUCKETS.map((b) => (
          <button
            key={b.id}
            type="button"
            className={`bucket${p.picked === b.id ? ' picked' : ''}`}
            aria-pressed={p.picked === b.id}
            onClick={() => p.onPick(b.id)}
          >
            {b.label}
            <small>runs</small>
          </button>
        ))}
      </div>
      <p className="hint">
        {p.picked
          ? `Locked in: ${BUCKETS.find((b) => b.id === p.picked)!.label}. Scored when the over ends.`
          : '10 points for the right range, 3 for the one next to it. Locks when the over starts.'}
      </p>
    </fieldset>
  );
}

export function PredictionList({ predictions }: { predictions: Prediction[] }) {
  if (!predictions.length) return <p className="empty">No predictions yet this game. Make your first one above!</p>;
  const total = predictions.reduce((s, p) => s + (p.points ?? 0), 0);
  return (
    <>
      <h3 className="subhead">
        Your predictions <span className="muted">· {total} pts this game</span>
      </h3>
      <ul className="plist">
        {[...predictions].reverse().map((p) => (
          <li key={p.id}>
            <span>{overName(p)}</span>
            <span className="muted">{BUCKETS.find((b) => b.id === p.bucket)!.label}</span>
            {p.points === null ? (
              <span className="tag tag-wait">Pending</span>
            ) : (
              <span className={`tag ${p.points === 10 ? 'tag-win' : p.points ? 'tag-near' : 'tag-miss'}`}>
                {p.overRuns} runs · +{p.points}
              </span>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

export function PredictPanel({ matchId, balls, subscribe }: { matchId: string; balls: Ball[]; subscribe: Subscribe }) {
  const { user } = useAuth();
  const [data, setData] = useState<{ open: OverRef | null; predictions: Prediction[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await endpoints.predictions(matchId));
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
  }, [matchId]);

  useEffect(() => {
    if (user) void load();
    else setData(null);
  }, [user, load]);

  // When the over we were offering starts, it locks: move on to the next one.
  const last = balls.at(-1);
  const openStarted = !!(data?.open && last && sameOver(data.open, last));
  useEffect(() => {
    if (openStarted) void load();
  }, [openStarted, load]);

  useEffect(
    () =>
      subscribe((msg) => {
        if (msg.type !== 'over_result') return;
        const r = msg as unknown as OverRef & { runs: number; bucket: Bucket };
        const mine = data?.predictions.find((p) => sameOver(p, r));
        const label = BUCKETS.find((b) => b.id === r.bucket)!.label;
        let text = `${overName(r)} went for ${r.runs} (${label}).`;
        if (mine) {
          const pts = pointsFor(mine.bucket, r.runs);
          text += pts ? ` You scored +${pts}! 🎉` : ' No points this time.';
        }
        setNotice(text);
        if (user) void load();
      }),
    [subscribe, data, user, load],
  );

  async function pick(bucket: Bucket) {
    if (!data?.open) return;
    setBusy(true);
    setError(null);
    try {
      await endpoints.predict(matchId, { innings: data.open.innings, over: data.open.over, bucket });
      await load();
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'locked' ? 'Too late: that over has started. Try the next one!' : errorText(err));
      await load();
    } finally {
      setBusy(false);
    }
  }

  if (!user) return <SignInPrompt action="predict each over and climb the leaderboard" />;
  if (!data) {
    return error ? (
      <p className="error" role="alert">
        {error} <button className="link-inline" onClick={load}>Retry</button>
      </p>
    ) : (
      <p className="muted" aria-busy="true">Loading predictions…</p>
    );
  }

  const picked = data.open ? (data.predictions.find((p) => sameOver(p, data.open!))?.bucket ?? null) : null;
  return (
    <div className="predict">
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      {data.open ? (
        <BucketPicker open={data.open} picked={picked} busy={busy} onPick={pick} />
      ) : (
        <p className="empty">The last over is under way. Predictions reopen for the next game.</p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <PredictionList predictions={data.predictions} />
    </div>
  );
}
