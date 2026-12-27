import { useEffect, useState } from 'react';
import { AuthProvider, useAuth } from './auth';
import { AuthForm } from './components/AuthForm';
import { MatchView } from './components/MatchView';

type Route = { view: 'match'; matchId: string } | { view: 'login' } | { view: 'signup' };

function parseRoute(hash: string): Route {
  if (hash === '#/login') return { view: 'login' };
  if (hash === '#/signup') return { view: 'signup' };
  const m = /^#\/match\/([\w-]+)/.exec(hash);
  return { view: 'match', matchId: m?.[1] ?? 'demo' };
}

function useRoute() {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  useEffect(() => {
    const onHash = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  return route;
}

function Header() {
  const { user, logout } = useAuth();
  return (
    <header className="topbar">
      <a href="#/" className="brand" aria-label="Krikbuzz Live, home">
        <span aria-hidden="true">🏏</span> Krikbuzz <b>Live</b>
      </a>
      <nav aria-label="Account">
        {user ? (
          <>
            <span className="hello">Hi, {user.name}</span>
            <button className="link" onClick={logout}>
              Sign out
            </button>
          </>
        ) : (
          <a className="button-link" href="#/login">
            Sign in
          </a>
        )}
      </nav>
    </header>
  );
}

function Screens() {
  const route = useRoute();
  const goHome = () => {
    window.location.hash = '#/';
  };
  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <Header />
      <main id="main" tabIndex={-1}>
        {route.view === 'match' && <MatchView matchId={route.matchId} />}
        {route.view !== 'match' && <AuthForm mode={route.view} onDone={goHome} />}
      </main>
      <footer className="build">Krikbuzz Live · build {__BUILD__}</footer>
    </>
  );
}

export function App() {
  return (
    <AuthProvider>
      <Screens />
    </AuthProvider>
  );
}
