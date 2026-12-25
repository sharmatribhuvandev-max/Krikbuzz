import { Redis } from 'ioredis';

export interface LimitResult {
  allowed: boolean;
  /** Milliseconds until the next message would be accepted (0 when allowed). */
  retryAfterMs: number;
}

export interface RateLimiter {
  hit(key: string): Promise<LimitResult>;
}

/** Sliding-window limit for one instance: at most `limit` hits in any `windowMs`. */
export class MemoryRateLimiter implements RateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  async hit(key: string): Promise<LimitResult> {
    const t = this.now();
    const recent = (this.hits.get(key) ?? []).filter((x) => x > t - this.windowMs);
    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      return { allowed: false, retryAfterMs: recent[0] + this.windowMs - t };
    }
    recent.push(t);
    this.hits.set(key, recent);
    if (this.hits.size > 10_000) this.prune(t);
    return { allowed: true, retryAfterMs: 0 };
  }

  private prune(t: number) {
    for (const [k, v] of this.hits) if (!v.some((x) => x > t - this.windowMs)) this.hits.delete(k);
  }
}

// Atomic sliding window on a sorted set: drop old hits, count, then add or refuse.
const SLIDING_WINDOW_LUA = `
local key, now, window, limit, member = KEYS[1], tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3]), ARGV[4]
redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window)
local count = redis.call('ZCARD', key)
if count >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  return {0, tonumber(oldest[2]) + window - now}
end
redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window)
return {1, 0}`;

/** The same limit shared by every instance through Redis. */
export class RedisRateLimiter implements RateLimiter {
  private seq = 0;

  constructor(
    private readonly redis: Redis,
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly prefix = 'krikbuzz:rl:',
  ) {}

  async hit(key: string): Promise<LimitResult> {
    const now = Date.now();
    const member = `${now}-${process.pid}-${this.seq++}`;
    const [ok, retry] = (await this.redis.eval(
      SLIDING_WINDOW_LUA,
      1,
      this.prefix + key,
      now,
      this.windowMs,
      this.limit,
      member,
    )) as [number, number];
    return { allowed: ok === 1, retryAfterMs: Math.max(0, retry) };
  }
}

export const CHAT_LIMIT = 5;
export const CHAT_WINDOW_MS = 10_000;

/**
 * Uses Redis when configured so the limit holds across instances; if Redis errors,
 * falls back to the local limiter rather than letting every message through.
 */
export function createLimiter(limit: number, windowMs: number, redisUrl?: string, prefix = 'krikbuzz:rl:'): RateLimiter {
  const local = new MemoryRateLimiter(limit, windowMs);
  if (!redisUrl) return local;
  const redis = new Redis(redisUrl, { maxRetriesPerRequest: 1 });
  redis.on('error', (err) => console.error('[rate-limit] redis:', err.message));
  const shared = new RedisRateLimiter(redis, limit, windowMs, prefix);
  return {
    async hit(key) {
      try {
        return await shared.hit(key);
      } catch {
        return local.hit(key);
      }
    },
  };
}

export const createChatLimiter = (redisUrl?: string) => createLimiter(CHAT_LIMIT, CHAT_WINDOW_MS, redisUrl, 'krikbuzz:rl:chat:');
