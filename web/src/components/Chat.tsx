import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, endpoints } from '../api';
import { useAuth } from '../auth';
import type { FeedStatus } from '../live';
import type { ChatMessage, User } from '../types';
import { errorText, SignInPrompt, type Subscribe } from './common';

const MAX = 280;

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export function ChatLog(p: { messages: ChatMessage[]; me: User | null; onDelete?: (id: number) => void }) {
  if (!p.messages.length) return <p className="empty">No messages yet. Say hello! 👋</p>;
  return (
    <ol className="chat-list">
      {p.messages.map((m) => (
        <li key={m.id} className={m.userId === p.me?.id ? 'mine' : undefined}>
          <div className="chat-meta">
            <strong>{m.userId === p.me?.id ? 'You' : m.name}</strong>
            <time dateTime={m.createdAt}>{time(m.createdAt)}</time>
            {p.onDelete && (
              <button className="link-inline" onClick={() => p.onDelete!(m.id)} aria-label={`Delete message from ${m.name}`}>
                Delete
              </button>
            )}
          </div>
          <p>{m.text}</p>
        </li>
      ))}
    </ol>
  );
}

const mergeById = (a: ChatMessage[], b: ChatMessage[]) => {
  const map = new Map(a.map((m) => [m.id, m]));
  for (const m of b) map.set(m.id, m);
  return [...map.values()].sort((x, y) => x.id - y.id).slice(-200);
};

export function ChatPanel(p: {
  matchId: string;
  subscribe: Subscribe;
  status: FeedStatus;
  onUnread?: (n: number) => void;
}) {
  const { user } = useAuth();
  const [messages, setMessages] = useState<ChatMessage[] | null>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const nearBottom = useRef(true);

  const load = useCallback(async () => {
    try {
      const res = await endpoints.chat(p.matchId);
      setMessages((prev) => mergeById(prev ?? [], res.messages));
    } catch (err) {
      setError(errorText(err));
    }
  }, [p.matchId]);

  // Initial load, and again after a reconnect: chat isn't replayed over the socket.
  useEffect(() => {
    if (p.status === 'live' || messages === null) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.status, load]);

  useEffect(
    () =>
      p.subscribe((msg) => {
        if (msg.type === 'chat') {
          const m = msg.message as ChatMessage;
          setMessages((prev) => mergeById(prev ?? [], [m]));
          if (m.userId !== user?.id) p.onUnread?.(1);
        } else if (msg.type === 'chat_deleted') {
          setMessages((prev) => (prev ?? []).filter((m) => m.id !== msg.id));
        }
      }),
    [p.subscribe, user, p.onUnread],
  );

  // Stick to the newest message unless the fan has scrolled up to read.
  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && nearBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  async function send(e: FormEvent) {
    e.preventDefault();
    const body = text.trim();
    if (!body) return;
    setSending(true);
    setError(null);
    try {
      const res = await endpoints.sendChat(p.matchId, body);
      setMessages((prev) => mergeById(prev ?? [], [res.message]));
      setText('');
      nearBottom.current = true;
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 422
          ? `Not sent: ${err.message.replace(/^Message blocked by moderation: /, 'blocked for ')}. Keep it friendly!`
          : errorText(err),
      );
    } finally {
      setSending(false);
    }
  }

  async function remove(id: number) {
    try {
      await endpoints.deleteChat(p.matchId, id);
      setMessages((prev) => (prev ?? []).filter((m) => m.id !== id));
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <div className="chat">
      <div
        className="chat-scroll"
        ref={listRef}
        role="log"
        aria-label="Fan chat messages"
        aria-live="polite"
        tabIndex={0}
        onScroll={(e) => {
          const el = e.currentTarget;
          nearBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        }}
      >
        {messages === null ? (
          <p className="muted" aria-busy="true">Loading chat…</p>
        ) : (
          <ChatLog messages={messages} me={user} onDelete={user?.role === 'admin' ? remove : undefined} />
        )}
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {user ? (
        <form className="chat-form" onSubmit={send}>
          <label className="sr-only" htmlFor="chat-input">
            Message
          </label>
          <input
            id="chat-input"
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={MAX}
            placeholder="Cheer, groan, banter…"
            autoComplete="off"
            aria-describedby="chat-count"
          />
          <span id="chat-count" className={`count${text.length > MAX - 20 ? ' warn' : ''}`} aria-live="polite">
            {MAX - text.length}
          </span>
          <button className="primary" type="submit" disabled={sending || !text.trim()}>
            Send
          </button>
        </form>
      ) : (
        <SignInPrompt action="join the chat" />
      )}
    </div>
  );
}
