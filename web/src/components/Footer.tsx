import { useState } from 'react';
import { useInstall, type InstallState } from '../install';

export const SOURCE_URL = 'https://github.com/sharmatribhuvandev-max/Krikbuzz';

function InstallButton({ state }: { state: InstallState }) {
  const [showIosHelp, setShowIosHelp] = useState(false);
  if (state.kind === 'installed' || state.kind === 'none') return null;
  return (
    <div className="install">
      <button
        type="button"
        className="install-btn"
        onClick={() => (state.kind === 'prompt' ? void state.install() : setShowIosHelp((v) => !v))}
        aria-expanded={state.kind === 'ios' ? showIosHelp : undefined}
      >
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
          <path fill="currentColor" d="M12 3a1 1 0 0 1 1 1v8.59l2.3-2.3 1.4 1.42L12 16.41l-4.7-4.7 1.4-1.42 2.3 2.3V4a1 1 0 0 1 1-1ZM5 18h14v2H5v-2Z" />
        </svg>
        Install app
      </button>
      {showIosHelp && (
        <p className="install-help" role="status">
          Tap <b>Share</b>, then <b>Add to Home Screen</b>. Krikbuzz opens full screen, works offline and can send wicket alerts.
        </p>
      )}
    </div>
  );
}

/** Site footer: brand, install, links and the legal line. Pure apart from the install state. */
export function FooterView({ install, year }: { install: InstallState; year: number }) {
  return (
    <footer className="site-footer" data-build={typeof __BUILD__ === 'string' ? __BUILD__ : 'dev'}>
      <div className="footer-brand">
        <img src="/icons/icon.svg" alt="" width="32" height="32" />
        <div>
          <p className="footer-name">
            Krikbuzz <b>Live</b>
          </p>
          <p className="footer-tagline">Ball-by-ball cricket, as it happens.</p>
        </div>
      </div>
      <InstallButton state={install} />
      <nav className="footer-links" aria-label="Footer">
        <a href="#/about">About</a>
        <a href="#/about/scoring">How scoring works</a>
        <a href="#/privacy">Privacy</a>
        <a href={SOURCE_URL} target="_blank" rel="noopener noreferrer">
          Source code
        </a>
      </nav>
      <p className="footer-legal">
        © {year} Krikbuzz Live. The live match is simulated, with fictional teams and players, so there is always a game on.
      </p>
    </footer>
  );
}

export function Footer() {
  return <FooterView install={useInstall()} year={new Date().getFullYear()} />;
}
