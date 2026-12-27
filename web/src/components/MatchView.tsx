import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { replayState } from '../../../server/src/sim/engine';
import { outcome, overLabel } from '../format';
import type { FeedStatus } from '../live';
import type { Ball, BatterLine, InningsScore, MatchInfo, Scoreboard } from '../types';
import { useMatch } from '../useMatch';
import { InningsSummaries, useSummaries } from './Summaries';
import { useShownStatus } from '../shownStatus';
import { WicketAlerts } from './WicketAlerts';
import { AdminBar } from './AdminBar';
import { AskPanel } from './Ask';
import { ChatPanel } from './Chat';
import { Tabs } from './common';
import { LeaderboardPanel } from './Leaderboard';
import { PredictPanel } from './Predict';

const STATUS_TEXT: Record<FeedStatus, string> = {
  connecting: 'Connecting…',
  live: 'Live',
  reconnecting: 'Reconnecting…',
  offline: 'Offline: will catch up when back online',
};

export function ConnectionPill({ status }: { status: FeedStatus }) {
  return (
    <span className={`pill pill-${status}`} role="status" aria-live="polite">
      <span className="dot" aria-hidden="true" />
      {STATUS_TEXT[status]}
    </span>
  );
}

export function MatchView({ matchId }: { matchId: string }) {
  const m = useMatch(matchId);
  const [unread, setUnread] = useState(0);
  const activeTab = useRef('live');
  const onUnread = useCallback((n: number) => {
    if (activeTab.current !== 'chat') setUnread((u) => u + n);
  }, []);

  const shownStatus = useShownStatus(m.status);
  const game = m.scoreboard?.game ?? 1;
  const summaries = useSummaries(matchId, game, m.subscribe);

  if (m.error) {
    return (
      <section className="card state" role="alert">
        <h2>Couldn't load the match</h2>
        <p className="muted">{m.error}</p>
        <button className="primary" onClick={m.retry}>
          Try again
        </button>
      </section>
    );
  }
  if (!m.match || !m.scoreboard) return <MatchSkeleton />;

  const tabs = (
    <Tabs
      label="Match centre"
      onChange={(id) => {
        activeTab.current = id;
        if (id === 'chat') setUnread(0);
      }}
      tabs={[
        {
          id: 'live',
          label: 'Live',
          content: (
            <>
              <InningsSummaries summaries={summaries} game={game} />
              <BallFeed balls={m.balls} />
            </>
          ),
        },
        { id: 'predict', label: 'Predict', content: <PredictPanel matchId={matchId} balls={m.balls} subscribe={m.subscribe} /> },
        {
          id: 'chat',
          label: 'Chat',
          badge: unread,
          content: <ChatPanel matchId={matchId} subscribe={m.subscribe} status={m.status} onUnread={onUnread} />,
        },
        { id: 'ask', label: 'Ask', content: <AskPanel matchId={matchId} /> },
        { id: 'leaders', label: 'Leaders', content: <LeaderboardPanel matchId={matchId} subscribe={m.subscribe} /> },
      ]}
    />
  );
  return (
    <>
      <MatchBody
        match={m.match}
        scoreboard={m.scoreboard}
        balls={m.balls}
        status={shownStatus}
        panels={tabs}
        actions={<WicketAlerts matchId={matchId} />}
      />
      <AdminBar matchId={matchId} />
    </>
  );
}

/** The match screen for a given state (pure, so it can be rendered in tests). */
export function MatchBody(p: {
  match: MatchInfo;
  scoreboard: Scoreboard;
  balls: Ball[];
  status: FeedStatus;
  /** The tabbed panels; defaults to just the ball-by-ball feed. */
  panels?: ReactNode;
  /** Extra controls in the header (the wicket alerts toggle). */
  actions?: ReactNode;
}) {
  return (
    <>
      <div className="match-head">
        <h1>{p.match.title}</h1>
        <ConnectionPill status={p.status} />
      </div>
      {p.actions}
      {p.status === 'offline' && (
        <p className="offline-note" role="status">
          You're offline. This is the last score saved on this device; it catches up as soon as you're back.
        </p>
      )}
      <ScoreCard match={p.match} scoreboard={p.scoreboard} balls={p.balls} />
      <ThisOver balls={p.balls} />
      {p.panels ?? <BallFeed balls={p.balls} />}
      <Announcer balls={p.balls} scoreboard={p.scoreboard} />
    </>
  );
}

function MatchSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading match">
      <div className="card skeleton" style={{ height: 180 }} />
      <div className="card skeleton" style={{ height: 64 }} />
      <div className="card skeleton" style={{ height: 240 }} />
    </div>
  );
}

function ScoreCard({ match, scoreboard: sb, balls }: { match: MatchInfo; scoreboard: Scoreboard; balls: Ball[] }) {
  const current = sb.innings.at(-1);
  const first = sb.innings.find((i) => i.innings === 1);
  const live = current && !current.complete && sb.status === 'live';

  const crease = useMemo(() => {
    if (!live) return null;
    const s = replayState(match, balls);
    const line = (name: string): BatterLine =>
      current.batters.find((b) => b.name === name) ?? { name, runs: 0, balls: 0, fours: 0, sixes: 0, strikeRate: 0, out: false, howOut: null };
    const last = balls.at(-1);
    const bowler = last && last.innings === current.innings ? current.bowlers.find((b) => b.name === last.bowler) : undefined;
    return { striker: line(s.striker), nonStriker: line(s.nonStriker), bowler };
  }, [live, match, balls, current]);

  if (!current) {
    return (
      <section className="card score" aria-labelledby="score-title">
        <h2 id="score-title" className="sr-only">
          Scorecard
        </h2>
        <p className="empty">The first ball is on its way. Stay tuned!</p>
      </section>
    );
  }

  return (
    <section className="card score" aria-labelledby="score-title">
      <h2 id="score-title" className="team">
        {current.battingTeam}
      </h2>
      <p className="big" aria-label={`${current.runs} for ${current.wickets} after ${current.overs} overs`}>
        {current.runs}/{current.wickets}
        <span className="overs"> ({current.overs} ov)</span>
      </p>
      <dl className="stats">
        <div>
          <dt>Run rate</dt>
          <dd>{current.runRate.toFixed(2)}</dd>
        </div>
        {sb.target !== null && current.innings === 2 && (
          <div>
            <dt>Target</dt>
            <dd>{sb.target}</dd>
          </div>
        )}
        {sb.requiredRunRate !== null && (
          <div>
            <dt>Req. rate</dt>
            <dd>{sb.requiredRunRate.toFixed(2)}</dd>
          </div>
        )}
      </dl>
      <p className="situation">{situation(sb, match, current, first)}</p>

      {crease && (
        <table className="crease">
          <caption className="sr-only">Batters at the crease and current bowler</caption>
          <thead>
            <tr>
              <th scope="col">Batter</th>
              <th scope="col">R</th>
              <th scope="col">B</th>
              <th scope="col">4s</th>
              <th scope="col">6s</th>
            </tr>
          </thead>
          <tbody>
            {[crease.striker, crease.nonStriker].map((b, i) => (
              <tr key={b.name}>
                <th scope="row">
                  {b.name}
                  {i === 0 && <span aria-label=" on strike"> *</span>}
                </th>
                <td>{b.runs}</td>
                <td>{b.balls}</td>
                <td>{b.fours}</td>
                <td>{b.sixes}</td>
              </tr>
            ))}
          </tbody>
          {crease.bowler && (
            <tfoot>
              <tr>
                <th scope="row">🎯 {crease.bowler.name}</th>
                <td colSpan={4}>
                  {crease.bowler.wickets}/{crease.bowler.runs} ({crease.bowler.overs} ov)
                </td>
              </tr>
            </tfoot>
          )}
        </table>
      )}
    </section>
  );
}

function situation(sb: Scoreboard, match: MatchInfo, current: InningsScore, first?: InningsScore) {
  if (sb.result) return `🏆 ${sb.result}. A new game starts shortly.`;
  if (current.complete && current.innings === 1) return `Innings break: ${match.teamB} need ${current.runs + 1} to win.`;
  if (current.innings === 2 && sb.target !== null) {
    const need = sb.target - current.runs;
    const left = match.oversPerInnings * 6 - current.legalBalls;
    return `${current.battingTeam} need ${need} from ${left} ball${left === 1 ? '' : 's'}.`;
  }
  return first ? '' : `${match.oversPerInnings} overs a side · ${match.teamB} bowling`;
}

function ThisOver({ balls }: { balls: Ball[] }) {
  const last = balls.at(-1);
  if (!last) return null;
  const overBalls = balls.filter((b) => b.innings === last.innings && b.over === last.over);
  const runs = overBalls.reduce((s, b) => s + b.runsBat + b.extras, 0);
  return (
    <section className="card over" aria-label={`Over ${last.over + 1}: ${runs} run${runs === 1 ? '' : 's'} so far`}>
      <span className="over-title">Over {last.over + 1}</span>
      <ol className="chips">
        {overBalls.map((b) => {
          const o = outcome(b);
          return (
            <li key={b.seq} className={`chip chip-${o.tone}`} title={o.spoken}>
              {o.label}
            </li>
          );
        })}
      </ol>
      <span className="over-runs">
        {runs} run{runs === 1 ? '' : 's'}
      </span>
    </section>
  );
}

export function BallFeed({ balls }: { balls: Ball[] }) {
  const recent = balls.slice(-60).reverse();
  return (
    <section className="card feed" aria-labelledby="feed-title">
      <h2 id="feed-title">Ball by ball</h2>
      {recent.length === 0 ? (
        <p className="empty">No deliveries yet this game.</p>
      ) : (
        <ol className="balls">
          {recent.flatMap((b, i) => {
            const o = outcome(b);
            const older = recent[i + 1];
            const row = (
              <li key={b.seq} className="ball-row">
                <span className="ball-over">{overLabel(b)}</span>
                <span className={`chip chip-${o.tone}`} aria-label={o.spoken}>
                  {o.label}
                </span>
                <p className={b.commentary ? 'commentary' : 'commentary pending'}>
                  {b.commentary ?? `${b.bowler} to ${b.batter}…`}
                </p>
              </li>
            );
            // Mark where an innings ends as you scroll back through the feed.
            return older && older.innings !== b.innings
              ? [
                  row,
                  <li key={`break-${b.seq}`} className="innings-break">
                    End of innings {older.innings}
                  </li>,
                ]
              : [row];
          })}
        </ol>
      )}
    </section>
  );
}

/** Announces each new ball to screen readers without them having to navigate. */
function Announcer({ balls, scoreboard }: { balls: Ball[]; scoreboard: Scoreboard }) {
  const last = balls.at(-1);
  const inn = scoreboard.innings.at(-1);
  const text =
    last && inn ? `${overLabel(last)}: ${outcome(last).spoken}. ${inn.battingTeam} ${inn.runs} for ${inn.wickets}.` : '';
  return (
    <p className="sr-only" aria-live="polite" aria-atomic="true">
      {text}
    </p>
  );
}
