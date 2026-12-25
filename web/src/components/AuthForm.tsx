import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError } from '../api';
import { useAuth } from '../auth';

export function AuthForm({ mode, onDone }: { mode: 'login' | 'signup'; onDone: () => void }) {
  const { login, signup } = useAuth();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const isSignup = mode === 'signup';

  useEffect(() => {
    heading.current?.focus();
    setError(null);
  }, [mode]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (isSignup) await signup(name, email, password);
      else await login(email, password);
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card auth" aria-labelledby="auth-title">
      <h1 id="auth-title" ref={heading} tabIndex={-1}>
        {isSignup ? 'Join Krikbuzz' : 'Welcome back'}
      </h1>
      <p className="muted">{isSignup ? 'Predict overs, chat with fans and climb the leaderboard.' : 'Sign in to predict and chat.'}</p>
      <form onSubmit={submit} noValidate={false}>
        {isSignup && (
          <label>
            Name
            <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={50} autoComplete="name" />
          </label>
        )}
        <label>
          Email
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
        </label>
        <label>
          Password
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            minLength={isSignup ? 8 : 1}
            maxLength={72}
            autoComplete={isSignup ? 'new-password' : 'current-password'}
            aria-describedby={isSignup ? 'pw-hint' : undefined}
          />
        </label>
        {isSignup && (
          <p id="pw-hint" className="hint">
            At least 8 characters.
          </p>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="primary" type="submit" disabled={busy}>
          {busy ? 'Please wait…' : isSignup ? 'Create account' : 'Sign in'}
        </button>
      </form>
      <p className="switch">
        {isSignup ? 'Already have an account? ' : 'New here? '}
        <a href={isSignup ? '#/login' : '#/signup'}>{isSignup ? 'Sign in' : 'Create an account'}</a>
      </p>
    </section>
  );
}
