import { useEffect, useRef } from 'react';
import { SOURCE_URL } from './Footer';

function Page({ title, children }: { title: string; children: React.ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <article className="card info-page">
      <a className="back" href="#/">
        ← Back to the match
      </a>
      <h1 ref={heading} tabIndex={-1}>
        {title}
      </h1>
      {children}
    </article>
  );
}

export function AboutPage({ section }: { section?: string }) {
  const scoring = useRef<HTMLElement>(null);
  useEffect(() => {
    if (section === 'scoring') scoring.current?.scrollIntoView({ block: 'start' });
  }, [section]);
  return (
    <Page title="About Krikbuzz Live">
      <p>
        Krikbuzz Live is a real-time match centre for cricket fans: the score updates the moment a ball is bowled, and if
        your phone loses network you catch up on every ball you missed as soon as you're back.
      </p>
      <h2>What you can do</h2>
      <ul>
        <li>
          <b>Follow ball by ball</b> with a live scorecard and a line of commentary for every delivery.
        </li>
        <li>
          <b>Predict each over</b>: how many runs will the next over go for?
        </li>
        <li>
          <b>Chat</b> with other fans in real time.
        </li>
        <li>
          <b>Ask the match</b> anything about the game, by typing or by voice.
        </li>
        <li>
          <b>Get wicket alerts</b> on your phone, even with the app closed.
        </li>
        <li>
          <b>Install it</b> on your Home Screen; the last score is there even offline.
        </li>
      </ul>
      <section ref={scoring} id="scoring" aria-labelledby="scoring-title">
        <h2 id="scoring-title">How scoring works</h2>
        <ul>
          <li>Before each over, pick a runs bucket for it: 0–5, 6–10 or 11+.</li>
          <li>Predictions lock when the over's first ball is bowled, and you get one prediction per over.</li>
          <li>
            When the over ends: <b>10 points</b> for the right bucket, <b>3 points</b> for the bucket next to it (picked
            6–10 and the over went for 12: 3 points).
          </li>
          <li>The leaderboard updates live after every over.</li>
        </ul>
      </section>
      <h2>About the AI</h2>
      <p>
        Commentary, answers and innings summaries are written by an AI model, but every number comes from the stored
        ball-by-ball data. If the data can't answer a question, Krikbuzz says so instead of guessing.
      </p>
      <h2>The match</h2>
      <p>
        The match you see is simulated, with fictional teams and players, so there is always a game on. A new ball is
        bowled every couple of seconds and the match restarts when it ends.
      </p>
    </Page>
  );
}

export function PrivacyPage() {
  return (
    <Page title="Privacy">
      <p>Krikbuzz Live keeps only what it needs to run the match centre.</p>
      <h2>What we store</h2>
      <ul>
        <li>
          <b>Your account:</b> your name and email. Your password is stored only as a one-way hash.
        </li>
        <li>
          <b>Your predictions</b> and points, to run the leaderboard.
        </li>
        <li>
          <b>Your chat messages.</b> Messages blocked by moderation are kept hidden so they can be reviewed.
        </li>
        <li>
          <b>Wicket alerts:</b> if you turn them on, your browser's push address for this site. Turn them off and it's deleted.
        </li>
      </ul>
      <h2>On your device</h2>
      <p>
        Your sign-in, the last scorecard (for offline use) and your answer-voice choice are kept in your browser's
        storage. Clearing site data removes them.
      </p>
      <h2>AI and voice</h2>
      <p>
        Chat messages, and questions the match data can't answer directly, are sent to our AI provider to check for
        abuse and to write answers. Voice questions are turned into text by your browser's speech service.
      </p>
      <h2>No ads, no trackers</h2>
      <p>There are no ads, analytics or third-party trackers in Krikbuzz Live.</p>
      <p>
        Questions? Open an issue on{' '}
        <a href={SOURCE_URL} target="_blank" rel="noopener noreferrer">
          GitHub
        </a>
        .
      </p>
    </Page>
  );
}
