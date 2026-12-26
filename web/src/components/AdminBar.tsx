import { useState } from 'react';
import { endpoints } from '../api';
import { useAuth } from '../auth';
import { errorText } from './common';

/** Simulation controls, shown only to admins (the server enforces the role regardless). */
export function AdminBar({ matchId }: { matchId: string }) {
  const { user } = useAuth();
  const [state, setState] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (user?.role !== 'admin') return null;

  async function run(action: 'step' | 'start' | 'pause') {
    setBusy(true);
    try {
      const res = await endpoints.simulate(matchId, action);
      setState(res.simulation.running ? `Running, a ball every ${res.simulation.intervalMs / 1000}s` : 'Paused');
    } catch (err) {
      setState(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card admin" aria-label="Admin simulation controls">
      <strong>Admin</strong>
      <button onClick={() => run('pause')} disabled={busy}>
        Pause
      </button>
      <button onClick={() => run('start')} disabled={busy}>
        Resume
      </button>
      <button onClick={() => run('step')} disabled={busy}>
        Bowl one
      </button>
      {state && (
        <span className="muted" role="status">
          {state}
        </span>
      )}
    </section>
  );
}
