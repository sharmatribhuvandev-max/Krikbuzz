import { EventEmitter } from 'node:events';
import type { Ball } from './cricket/types.js';

/** Anything a match broadcasts to its fans. Balls carry a seq and are delivered strictly in order. */
export type MatchEvent =
  | { kind: 'ball'; matchId: string; ball: Ball }
  | { kind: 'message'; matchId: string; message: { type: string } & Record<string, unknown> };

/**
 * In-process event bus. Producers (simulator, chat, predictions) publish here; the fan-out
 * layer forwards events to the WebSocket hub, through Redis when several instances run.
 */
export class MatchEvents extends EventEmitter {
  publish(event: MatchEvent) {
    this.emit('event', event);
  }
  subscribe(listener: (event: MatchEvent) => void) {
    this.on('event', listener);
    return () => this.off('event', listener);
  }

  emitBall(matchId: string, ball: Ball) {
    this.publish({ kind: 'ball', matchId, ball });
  }
  /** Convenience for tests and in-process consumers that only care about balls. */
  onBall(listener: (matchId: string, ball: Ball) => void) {
    return this.subscribe((e) => {
      if (e.kind === 'ball') listener(e.matchId, e.ball);
    });
  }
}

export const matchEvents = new MatchEvents();
matchEvents.setMaxListeners(0);
