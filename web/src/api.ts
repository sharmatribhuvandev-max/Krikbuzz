import type { Ball, Bucket, ChatMessage, InningsSummary, LeaderboardEntry, MatchInfo, OverRef, Prediction, Scoreboard, User } from './types';

const TOKEN_KEY = 'krikbuzz.token';
const USER_KEY = 'krikbuzz.user';

/** Same origin in production; override for a separately hosted API. */
export const API_BASE: string = (globalThis as { KRIKBUZZ_API?: string }).KRIKBUZZ_API ?? '';

export function wsBase(): string {
  const origin = API_BASE || window.location.origin;
  return origin.replace(/^http/, 'ws');
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
    readonly retryAfter?: number,
  ) {
    super(message);
  }
}

export const session = {
  token: () => localStorage.getItem(TOKEN_KEY),
  user: (): User | null => {
    try {
      return JSON.parse(localStorage.getItem(USER_KEY) ?? 'null');
    } catch {
      return null;
    }
  },
  save(token: string, user: User) {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(USER_KEY, JSON.stringify(user));
  },
  clear() {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
  },
};

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  const token = session.token();
  if (token) headers.authorization = `Bearer ${token}`;
  if (init.body !== undefined) headers['content-type'] = 'application/json';

  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api${path}`, {
      method: init.method ?? 'GET',
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    throw new ApiError(0, "Can't reach Krikbuzz. Check your connection.");
  }
  if (res.status === 401 && token) session.clear();
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const retry = Number(res.headers.get('retry-after'));
    throw new ApiError(res.status, data.error ?? `Request failed (${res.status})`, data.code, retry || undefined);
  }
  return data as T;
}

export const endpoints = {
  signup: (body: { email: string; password: string; name: string }) =>
    api<{ token: string; user: User }>('/auth/signup', { method: 'POST', body }),
  login: (body: { email: string; password: string }) =>
    api<{ token: string; user: User }>('/auth/login', { method: 'POST', body }),
  match: (id: string) => api<{ match: MatchInfo; scoreboard: Scoreboard }>(`/matches/${encodeURIComponent(id)}`),
  currentGameBalls: (id: string) => api<{ balls: Ball[] }>(`/matches/${encodeURIComponent(id)}/balls?game=current`),
  ballsSince: (id: string, since: number) =>
    api<{ balls: Ball[] }>(`/matches/${encodeURIComponent(id)}/balls?since=${since}`),

  predictions: (id: string) =>
    api<{ open: OverRef | null; predictions: Prediction[] }>(`/matches/${encodeURIComponent(id)}/predictions`),
  predict: (id: string, body: { innings: number; over: number; bucket: Bucket }) =>
    api<{ prediction: Prediction }>(`/matches/${encodeURIComponent(id)}/predictions`, { method: 'POST', body }),
  pushKey: () => api<{ publicKey: string }>('/push/key'),
  pushSubscribe: (id: string, subscription: PushSubscriptionJSON) =>
    api<{ subscribed: boolean }>(`/matches/${encodeURIComponent(id)}/push`, { method: 'POST', body: { subscription } }),
  pushUnsubscribe: (id: string, endpoint: string) =>
    api<void>(`/matches/${encodeURIComponent(id)}/push`, { method: 'DELETE', body: { endpoint } }),

  summaries: (id: string, game?: number) =>
    api<{ game: number; summaries: InningsSummary[] }>(
      `/matches/${encodeURIComponent(id)}/summaries${game ? `?game=${game}` : ''}`,
    ),

  leaderboard: (id: string) =>
    api<{ leaderboard: LeaderboardEntry[]; me?: LeaderboardEntry | null }>(`/matches/${encodeURIComponent(id)}/leaderboard`),

  chat: (id: string) => api<{ messages: ChatMessage[] }>(`/matches/${encodeURIComponent(id)}/chat?limit=50`),
  sendChat: (id: string, text: string) =>
    api<{ message: ChatMessage }>(`/matches/${encodeURIComponent(id)}/chat`, { method: 'POST', body: { text } }),
  deleteChat: (id: string, messageId: number) =>
    api<void>(`/matches/${encodeURIComponent(id)}/chat/${messageId}`, { method: 'DELETE' }),

  ask: (id: string, question: string) =>
    api<{ answer: string; source: 'data' | 'llm' | 'refusal' }>(`/matches/${encodeURIComponent(id)}/ask`, {
      method: 'POST',
      body: { question },
    }),
  simulate: (id: string, action: 'step' | 'start' | 'pause') =>
    api<{ simulation: { running: boolean; intervalMs: number } }>(`/matches/${encodeURIComponent(id)}/simulate`, {
      method: 'POST',
      body: { action },
    }),
};
