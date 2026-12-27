import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { renderToString } from 'react-dom/server';
import { parseRoute } from '../src/App';
import { FooterView } from '../src/components/Footer';
import { AboutPage, PrivacyPage } from '../src/components/InfoPages';
import { isIos } from '../src/install';

const text = (html: string) => html.replace(/<!-- -->/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('site footer', () => {
  it('shows the brand, links and legal line, and no build number on screen', () => {
    const html = renderToString(<FooterView install={{ kind: 'none' }} year={2026} />);
    const visible = text(html);
    assert.match(visible, /Krikbuzz Live/);
    assert.match(visible, /Ball-by-ball cricket, as it happens\./);
    assert.match(visible, /© 2026 Krikbuzz Live\. The live match is simulated/);
    for (const href of ['#/about', '#/about/scoring', '#/privacy', 'https://github.com/sharmatribhuvandev-max/Krikbuzz']) {
      assert.ok(html.includes(`href="${href}"`), href);
    }
    assert.doesNotMatch(visible, /build/i);
    assert.match(html, /data-build="dev"/, 'kept off screen for support');
    assert.match(html, /rel="noopener noreferrer"/);
  });

  it('offers Install only when the browser can install, with iPhone steps on iOS', () => {
    const none = renderToString(<FooterView install={{ kind: 'none' }} year={2026} />);
    const installed = renderToString(<FooterView install={{ kind: 'installed' }} year={2026} />);
    const prompt = renderToString(<FooterView install={{ kind: 'prompt', install: async () => {} }} year={2026} />);
    const ios = renderToString(<FooterView install={{ kind: 'ios' }} year={2026} />);
    assert.doesNotMatch(none, /Install app/);
    assert.doesNotMatch(installed, /Install app/);
    assert.match(prompt, /Install app/);
    assert.match(ios, /Install app/);
    assert.match(ios, /aria-expanded="false"/);
    assert.ok(isIos('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'));
    assert.ok(!isIos('Mozilla/5.0 (Linux; Android 14)'));
  });
});

describe('About and Privacy pages', () => {
  it('routes to them, including the scoring section', () => {
    assert.deepEqual(parseRoute('#/about'), { view: 'about' });
    assert.deepEqual(parseRoute('#/about/scoring'), { view: 'about', section: 'scoring' });
    assert.deepEqual(parseRoute('#/privacy'), { view: 'privacy' });
    assert.deepEqual(parseRoute('#/match/demo'), { view: 'match', matchId: 'demo' });
    assert.deepEqual(parseRoute(''), { view: 'match', matchId: 'demo' });
  });

  it('explains scoring as the server does it (10 exact, 3 for a neighbouring bucket)', () => {
    const about = text(renderToString(<AboutPage />));
    assert.match(about, /10 points for the right bucket, 3 points for the bucket next to it/);
    assert.match(about, /simulated, with fictional teams and players/);
  });

  it('says what is stored and that there are no trackers', () => {
    const privacy = text(renderToString(<PrivacyPage />));
    assert.match(privacy, /password is stored only as a one-way hash/);
    assert.match(privacy, /No ads, no trackers/);
  });
});
