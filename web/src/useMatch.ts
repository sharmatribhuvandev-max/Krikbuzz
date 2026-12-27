import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { buildScoreboard } from '../../server/src/cricket/scoreboard';
import { endpoints, wsBase } from './api';
import { LiveFeed, type FeedStatus, type ServerMessage, type SocketLike } from './live';
import { fresher, readSnapshot, writeSnapshot } from './snapshot';
import type { Ball, MatchInfo } from './types';

interface State {
  match: MatchInfo | null;
  balls: Ball[]; // current game only, in seq order
  status: FeedStatus;
  error: string | null;
}

type Action =
  | { type: 'loaded'; match: MatchInfo; balls: Ball[] }
  | { type: 'ball'; ball: Ball }
  | { type: 'commentary'; seq: number; text: string }
  | { type: 'status'; status: FeedStatus }
  | { type: 'error'; error: string }
  | { type: 'reset' };

const initial: State = { match: null, balls: [], status: 'connecting', error: null };

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'loaded':
      return { ...state, match: action.match, balls: action.balls, error: null };
    case 'ball': {
      const game = state.balls.at(-1)?.game;
      // A new game of the looping demo starts a fresh scorecard.
      if (game !== undefined && action.ball.game !== game) return { ...state, balls: [action.ball] };
      return { ...state, balls: [...state.balls, action.ball] };
    }
    case 'commentary': {
      const i = state.balls.findLastIndex((b) => b.seq === action.seq);
      if (i < 0) return state;
      const balls = state.balls.slice();
      balls[i] = { ...balls[i], commentary: action.text };
      return { ...state, balls };
    }
    case 'status':
      return { ...state, status: action.status };
    case 'error':
      return { ...state, error: action.error };
    case 'reset':
      return initial;
  }
}

/** Loads a match, then keeps it live over the WebSocket. Other messages go to subscribers. */
export function useMatch(matchId: string) {
  const [state, dispatch] = useReducer(reducer, initial);
  const [reloadKey, setReloadKey] = useState(0);
  const listeners = useRef(new Set<(msg: ServerMessage) => void>());

  useEffect(() => {
    let feed: LiveFeed | null = null;
    let cancelled = false;
    dispatch({ type: 'reset' });

    // Show the last state seen on this device straight away (instant, and the offline view).
    const saved = readSnapshot(matchId);
    if (saved) dispatch({ type: 'loaded', match: saved.match, balls: saved.balls });

    (async () => {
      try {
        let start: { match: MatchInfo; balls: Ball[]; lastSeq: number };
        try {
          const [{ match, scoreboard }, { balls }] = await Promise.all([
            endpoints.match(matchId),
            endpoints.currentGameBalls(matchId),
          ]);
          start = fresher({ match, balls, lastSeq: scoreboard.lastSeq }, saved);
        } catch (err) {
          if (!saved) throw err; // nothing to show at all
          start = { ...saved, lastSeq: saved.balls.at(-1)?.seq ?? 0 };
        }
        if (cancelled) return;
        dispatch({ type: 'loaded', match: start.match, balls: start.balls });

        // Resumes from the last ball we have, so everything missed offline is replayed.
        feed = new LiveFeed(wsBase(), matchId, start.lastSeq, {
          createSocket: (url) => new WebSocket(url) as unknown as SocketLike,
          fetchBalls: async (since) => (await endpoints.ballsSince(matchId, since)).balls,
          isOnline: () => navigator.onLine,
        });
        feed.onBall = (ball) => dispatch({ type: 'ball', ball });
        feed.onStatus = (status) => dispatch({ type: 'status', status });
        feed.onMessage = (msg) => {
          if (msg.type === 'commentary') {
            dispatch({ type: 'commentary', seq: Number(msg.seq), text: String(msg.text) });
          }
          for (const l of listeners.current) l(msg);
        };
        feed.start();
      } catch (err) {
        if (!cancelled) dispatch({ type: 'error', error: (err as Error).message });
      }
    })();

    const online = () => feed?.reconnectNow();
    window.addEventListener('online', online);
    return () => {
      cancelled = true;
      window.removeEventListener('online', online);
      feed?.stop();
    };
  }, [matchId, reloadKey]);

  // Keep the device snapshot current with every ball (a few KB, written once per ball).
  useEffect(() => {
    if (state.match && state.match.id === matchId) writeSnapshot({ match: state.match, balls: state.balls });
  }, [matchId, state.match, state.balls]);

  const scoreboard = useMemo(
    () => (state.match ? buildScoreboard(state.match, state.balls) : null),
    [state.match, state.balls],
  );

  const subscribe = useCallback((fn: (msg: ServerMessage) => void) => {
    listeners.current.add(fn);
    return () => {
      listeners.current.delete(fn);
    };
  }, []);

  return { ...state, scoreboard, subscribe, retry: () => setReloadKey((k) => k + 1) };
}
