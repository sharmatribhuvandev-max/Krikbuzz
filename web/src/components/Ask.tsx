import { useRef, useState, type FormEvent } from 'react';
import { endpoints } from '../api';
import { errorText } from './common';

export const SUGGESTIONS = ['Who is the top scorer?', "What's the score?", 'Who is the best bowler?', 'What do they need to win?', "Who's batting?"];

type Source = 'data' | 'llm' | 'refusal';
export interface QA {
  id: number;
  question: string;
  answer?: string;
  source?: Source;
  error?: string;
}

const SOURCE_LABEL: Record<Source, string> = {
  data: 'From live match data',
  llm: 'AI, checked against match data',
  refusal: "Can't answer from match data",
};

export function AskHistory({ items }: { items: QA[] }) {
  if (!items.length) {
    return <p className="empty">Ask anything about this match: scores, players, the chase. Answers come only from live data.</p>;
  }
  return (
    <ol className="qa-list" aria-live="polite">
      {[...items].reverse().map((q) => (
        <li key={q.id}>
          <p className="q">{q.question}</p>
          {q.error ? (
            <p className="error">{q.error}</p>
          ) : q.answer === undefined ? (
            <p className="a muted" aria-busy="true">Thinking…</p>
          ) : (
            <>
              <p className={`a${q.source === 'refusal' ? ' refusal' : ''}`}>{q.answer}</p>
              <span className={`tag tag-${q.source}`}>{SOURCE_LABEL[q.source!]}</span>
            </>
          )}
        </li>
      ))}
    </ol>
  );
}

export function AskPanel({ matchId }: { matchId: string }) {
  const [question, setQuestion] = useState('');
  const [items, setItems] = useState<QA[]>([]);
  const [busy, setBusy] = useState(false);
  const nextId = useRef(1);

  async function ask(q: string) {
    const text = q.trim();
    if (!text || busy) return;
    const id = nextId.current++;
    setItems((prev) => [...prev.slice(-19), { id, question: text }]);
    setQuestion('');
    setBusy(true);
    try {
      const res = await endpoints.ask(matchId, text);
      setItems((prev) => prev.map((x) => (x.id === id ? { ...x, answer: res.answer, source: res.source } : x)));
    } catch (err) {
      setItems((prev) => prev.map((x) => (x.id === id ? { ...x, error: errorText(err) } : x)));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="ask">
      <form
        className="ask-form"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void ask(question);
        }}
      >
        <label htmlFor="ask-input" className="sr-only">
          Ask about this match
        </label>
        <input
          id="ask-input"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          maxLength={300}
          placeholder="Ask the match…"
          autoComplete="off"
        />
        <button className="primary" type="submit" disabled={busy || !question.trim()}>
          Ask
        </button>
      </form>
      <div className="suggestions" aria-label="Suggested questions">
        {SUGGESTIONS.map((s) => (
          <button key={s} type="button" className="suggestion" onClick={() => void ask(s)} disabled={busy}>
            {s}
          </button>
        ))}
      </div>
      <AskHistory items={items} />
    </div>
  );
}
