import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { renderToString } from 'react-dom/server';
import { AskPanel } from '../src/components/Ask';
import { base64UrlToBytes, pushSupport } from '../src/push';
import { parseAlert, strategyFor } from '../src/sw-routes';
import { englishVoices, isLikelyMale, pickVoice, speechRecognition, voiceErrorText } from '../src/voice';

const origin = 'https://krikbuzz.example';
const get = (path: string, mode?: string) => strategyFor({ method: 'GET', url: origin + path, mode }, origin);

describe('service worker routing (offline scorecard)', () => {
  it('keeps the last copy of match data for offline use', () => {
    assert.equal(get('/api/matches'), 'data');
    assert.equal(get('/api/matches/demo'), 'data');
    assert.equal(get('/api/matches/demo/balls?game=current'), 'data');
    assert.equal(get('/api/matches/demo/summaries?game=3'), 'data');
  });

  it('never serves personal, live or write traffic from cache', () => {
    assert.equal(get('/api/matches/demo/balls?since=40'), 'network-only', 'gap fills must be fresh');
    assert.equal(get('/api/matches/demo/predictions'), 'network-only');
    assert.equal(get('/api/matches/demo/leaderboard'), 'network-only');
    assert.equal(get('/api/matches/demo/chat?limit=50'), 'network-only');
    assert.equal(get('/api/auth/me'), 'network-only');
    assert.equal(get('/api/push/key'), 'network-only');
    assert.equal(strategyFor({ method: 'POST', url: `${origin}/api/matches/demo/ask` }, origin), 'bypass');
    assert.equal(get('/ws?matchId=demo&since=3'), 'bypass');
    assert.equal(strategyFor({ method: 'GET', url: 'https://fonts.example/x.css' }, origin), 'bypass');
  });

  it('serves the app shell offline and caches versioned assets', () => {
    assert.equal(get('/', 'navigate'), 'page');
    assert.equal(get('/#/match/demo', 'navigate'), 'page');
    assert.equal(get('/assets/app.js?v=abc'), 'asset');
    assert.equal(get('/icons/icon-192.png'), 'asset');
    assert.equal(get('/manifest.webmanifest'), 'asset');
  });

  it('reads wicket alerts defensively', () => {
    const a = parseAlert(JSON.stringify({ title: 'WICKET! A caught', body: 'b B · X 4/1 (0.3 ov)', url: '/#/match/demo', tag: 'wicket-demo' }));
    assert.deepEqual(a, { title: 'WICKET! A caught', body: 'b B · X 4/1 (0.3 ov)', url: '/#/match/demo', tag: 'wicket-demo' });
    assert.equal(parseAlert(JSON.stringify({ title: 't', body: 'b', url: 'https://evil.example' })).url, '/', 'only same-site links');
    assert.equal(parseAlert('not json').title, 'Krikbuzz Live');
    assert.equal(parseAlert(undefined).url, '/');
  });
});

describe('web push helpers', () => {
  it('decodes the URL-safe base64 VAPID key', () => {
    const bytes = base64UrlToBytes('AQID_-8');
    assert.deepEqual([...bytes], [1, 2, 3, 255, 239]);
  });

  it('detects support, and tells iPhone users to install first', () => {
    const fakeWin = (ua: string, push: boolean, standalone = false) =>
      ({
        navigator: { userAgent: ua, ...(push ? { serviceWorker: {} } : {}) },
        ...(push ? { PushManager: class {}, Notification: class {} } : {}),
        matchMedia: () => ({ matches: standalone }),
      }) as unknown as Window & typeof globalThis;
    assert.equal(pushSupport(fakeWin('Mozilla/5.0 (Linux; Android 14) Chrome/130', true)), 'supported');
    assert.equal(pushSupport(fakeWin('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)', false)), 'install-first');
    assert.equal(pushSupport(fakeWin('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)', false, true)), 'unsupported');
    assert.equal(pushSupport(fakeWin('OldBrowser/1.0', false)), 'unsupported');
  });
});

describe('voice Ask', () => {
  it('finds the (possibly prefixed) speech recognition API', () => {
    class R {}
    assert.equal(speechRecognition({ webkitSpeechRecognition: R }), R);
    assert.equal(speechRecognition({ SpeechRecognition: R }), R);
    assert.equal(speechRecognition({}), null);
  });

  it('explains failures in plain words', () => {
    assert.match(voiceErrorText('not-allowed'), /Microphone access is blocked/);
    assert.match(voiceErrorText('no-speech'), /Didn't catch that/);
    assert.match(voiceErrorText('weird'), /Type your question/);
  });

  it('shows the mic only where the browser can listen', () => {
    assert.doesNotMatch(renderToString(<AskPanel matchId="demo" />), /Ask by voice/);
    const g = globalThis as { webkitSpeechRecognition?: unknown };
    g.webkitSpeechRecognition = class {};
    try {
      const html = renderToString(<AskPanel matchId="demo" />);
      assert.match(html, /aria-label="Ask by voice"/);
      assert.match(html, /aria-pressed="false"/);
    } finally {
      delete g.webkitSpeechRecognition;
    }
  });
});

describe('answer voice', () => {
  const v = (name: string, lang: string, voiceURI = name) => ({ name, lang, voiceURI });

  it('prefers a male Indian English voice, then other male English voices', () => {
    const desktop = [v('Google US English', 'en-US'), v('Google UK English Female', 'en-GB'), v('Google UK English Male', 'en-GB'), v('Microsoft Ravi - English (India)', 'en-IN'), v('Microsoft Heera - English (India)', 'en-IN')];
    assert.equal(pickVoice(desktop).voice?.name, 'Microsoft Ravi - English (India)');
    assert.equal(pickVoice(desktop.filter((x) => !x.name.includes('Ravi'))).voice?.name, 'Google UK English Male');
    const android = [v('English India', 'en-IN', 'en-in-x-ahp-local'), v('English India', 'en_IN', 'en-in-x-end-network')];
    assert.equal(pickVoice(android).voice?.voiceURI, 'en-in-x-end-network');
  });

  it("never mistakes a female voice for male, and deepens the default when there's no male voice", () => {
    assert.ok(!isLikelyMale(v('Google UK English Female', 'en-GB')));
    const onlyFemale = [v('Samantha', 'en-US'), v('Veena', 'en-IN')];
    assert.deepEqual(pickVoice(onlyFemale), { voice: onlyFemale[1], deepen: true });
    assert.deepEqual(pickVoice([]), { voice: null, deepen: true });
  });

  it("honours the fan's own pick, and lists English voices Indian first", () => {
    const voices = [v('Alex', 'en-US'), v('Veena', 'en-IN'), v('Thomas', 'fr-FR')];
    assert.equal(pickVoice(voices, 'Veena').voice?.name, 'Veena');
    assert.equal(pickVoice(voices, 'Gone from this phone').voice?.name, 'Alex');
    assert.deepEqual(englishVoices(voices).map((x) => x.name), ['Veena', 'Alex']);
  });
});
