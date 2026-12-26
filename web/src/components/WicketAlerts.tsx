import { useEffect, useState } from 'react';
import { currentSubscription, disableWicketAlerts, enableWicketAlerts, pushSupport } from '../push';

/** Bell toggle for wicket push notifications (works with the app closed). */
export function WicketAlerts({ matchId }: { matchId: string }) {
  const support = pushSupport();
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    currentSubscription()
      .then((s) => live && setOn(s !== null && Notification.permission === 'granted'))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  if (support === 'unsupported') return null;

  async function toggle() {
    if (support === 'install-first') {
      setNote('On iPhone, tap Share → Add to Home Screen, then open Krikbuzz from there to get wicket alerts.');
      return;
    }
    setBusy(true);
    setNote(null);
    try {
      if (on) {
        await disableWicketAlerts(matchId);
        setOn(false);
        setNote('Wicket alerts off.');
      } else {
        await enableWicketAlerts(matchId);
        setOn(true);
        setNote("Wicket alerts on. We'll buzz you when a wicket falls, even with the app closed.");
      }
    } catch (err) {
      setNote((err as Error).message || "Couldn't turn on wicket alerts.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="alerts">
      <button type="button" className={`bell${on ? ' on' : ''}`} onClick={toggle} disabled={busy} aria-pressed={on}>
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
          <path
            fill="currentColor"
            d="M12 22a2.5 2.5 0 0 0 2.45-2h-4.9A2.5 2.5 0 0 0 12 22Zm7-6V11a7 7 0 0 0-5.5-6.84V3a1.5 1.5 0 0 0-3 0v1.16A7 7 0 0 0 5 11v5l-2 2v1h18v-1l-2-2Z"
          />
        </svg>
        {on ? 'Wicket alerts on' : 'Wicket alerts'}
      </button>
      {note && (
        <p className="alerts-note" role="status">
          {note}
        </p>
      )}
    </div>
  );
}
