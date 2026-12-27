import { useEffect, useState } from 'react';
import { AuthProvider, useAuth } from './auth';
import { AuthForm } from './components/AuthForm';
import { Footer } from './components/Footer';
import { AboutPage, PrivacyPage } from './components/InfoPages';
import { MatchView } from './components/MatchView';

export type Route =
  | { view: 'match'; matchId: string }
  | { view: 'login' }
  | { view: 'signup' }
  | { view: 'about'; section?: string }
  | { view: 'privacy' };

export function parseRoute(hash: string): Route {
  if (hash === '#/login') return { view: 'login' };
  if (hash === '#/signup') return { view: 'signup' };
  if (hash === '#/privacy') return { view: 'privacy' };
  if (hash === '#/about') return { view: 'about' };
  if (hash === '#/about/scoring') return { view: 'about', section: 'scoring' };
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
        {(route.view === 'login' || route.view === 'signup') && <AuthForm mode={route.view} onDone={goHome} />}
        {route.view === 'about' && <AboutPage section={route.section} />}
        {route.view === 'privacy' && <PrivacyPage />}
      </main>
      <Footer />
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
