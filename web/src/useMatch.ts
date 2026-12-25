import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { buildScoreboard } from '../../server/src/cricket/scoreboard';
import { endpoints, wsBase } from './api';
import { LiveFeed, type FeedStatus, type ServerMessage, type SocketLike } from './live';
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

    (async () => {
      try {
        const [{ match, scoreboard }, { balls }] = await Promise.all([
          endpoints.match(matchId),
          endpoints.currentGameBalls(matchId),
        ]);
        if (cancelled) return;
        dispatch({ type: 'loaded', match, balls });

        feed = new LiveFeed(wsBase(), matchId, balls.at(-1)?.seq ?? scoreboard.lastSeq, {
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
