import { EventEmitter } from 'node:events';
import type { Ball } from './cricket/types.js';

/**
 * In-process event bus. The simulator publishes stored balls here; the WebSocket hub
 * (and, across instances, the Redis bridge) subscribes.
 */
class MatchEvents extends EventEmitter {
  emitBall(matchId: string, ball: Ball) {
    this.emit('ball', matchId, ball);
  }
  onBall(listener: (matchId: string, ball: Ball) => void) {
    this.on('ball', listener);
    return () => this.off('ball', listener);
  }
}

export const matchEvents = new MatchEvents();
matchEvents.setMaxListeners(0);
