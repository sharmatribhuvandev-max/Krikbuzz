import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ApiError } from '../api';
import type { ServerMessage } from '../live';

export type Subscribe = (fn: (msg: ServerMessage) => void) => () => void;

export function SignInPrompt({ action }: { action: string }) {
  return (
    <div className="signin-prompt">
      <p>Sign in to {action}.</p>
      <a className="primary" href="#/login">
        Sign in
      </a>{' '}
      <a href="#/signup">or create an account</a>
    </div>
  );
}

export function errorText(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 429 && err.retryAfter) return `${err.message} (try again in ${err.retryAfter}s)`;
    return err.message;
  }
  return 'Something went wrong. Please try again.';
}

export interface Tab {
  id: string;
  label: string;
  badge?: number;
  content: ReactNode;
}

/** WAI-ARIA tabs: arrow keys / Home / End move between tabs; panels stay mounted. */
export function Tabs({ tabs, label, onChange }: { tabs: Tab[]; label: string; onChange?: (id: string) => void }) {
  const [active, setActiveState] = useState(tabs[0].id);
  const setActive = (id: string) => {
    setActiveState(id);
    onChange?.(id);
  };
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});

  function onKey(e: KeyboardEvent, index: number) {
    const next =
      e.key === 'ArrowRight' ? (index + 1) % tabs.length
      : e.key === 'ArrowLeft' ? (index - 1 + tabs.length) % tabs.length
      : e.key === 'Home' ? 0
      : e.key === 'End' ? tabs.length - 1
      : -1;
    if (next < 0) return;
    e.preventDefault();
    setActive(tabs[next].id);
    refs.current[tabs[next].id]?.focus();
  }

  return (
    <div className="tabs">
      <div role="tablist" aria-label={label} className="tablist">
        {tabs.map((t, i) => (
          <button
            key={t.id}
            ref={(el) => {
              refs.current[t.id] = el;
            }}
            role="tab"
            id={`tab-${t.id}`}
            aria-selected={active === t.id}
            aria-controls={`panel-${t.id}`}
            tabIndex={active === t.id ? 0 : -1}
            onClick={() => setActive(t.id)}
            onKeyDown={(e) => onKey(e, i)}
          >
            {t.label}
            {!!t.badge && active !== t.id && (
              <span className="badge" aria-label={`${t.badge} new`}>
                {t.badge > 9 ? '9+' : t.badge}
              </span>
            )}
          </button>
        ))}
      </div>
      {tabs.map((t) => (
        <div
          key={t.id}
          role="tabpanel"
          id={`panel-${t.id}`}
          aria-labelledby={`tab-${t.id}`}
          hidden={active !== t.id}
          className="tabpanel"
        >
          {t.content}
        </div>
      ))}
    </div>
  );
}

/** Re-renders every second while `active` (for countdowns). */
export function useTick(active: boolean) {
  const [, set] = useState(0);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => set((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [active]);
}
