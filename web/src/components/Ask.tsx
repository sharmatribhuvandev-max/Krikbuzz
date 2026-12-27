import { useRef, useState, type FormEvent } from 'react';
import { endpoints } from '../api';
import { pickVoice, savedVoice, saveVoice, speak, useVoiceInput, useVoices } from '../voice';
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

  const voice = useVoiceInput((text) => void ask(text, true));

  async function ask(q: string, byVoice = false) {
    const text = q.trim();
    if (!text || busy) return;
    const id = nextId.current++;
    setItems((prev) => [...prev.slice(-19), { id, question: text }]);
    setQuestion('');
    setBusy(true);
    try {
      const res = await endpoints.ask(matchId, text);
      setItems((prev) => prev.map((x) => (x.id === id ? { ...x, answer: res.answer, source: res.source } : x)));
      if (byVoice) speak(res.answer); // asked out loud, answered out loud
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
        {voice.supported && (
          <button
            type="button"
            className={`mic${voice.listening ? ' listening' : ''}`}
            onClick={voice.listening ? voice.stop : voice.start}
            disabled={busy}
            aria-pressed={voice.listening}
            aria-label={voice.listening ? 'Stop listening' : 'Ask by voice'}
            title={voice.listening ? 'Stop listening' : 'Ask by voice'}
          >
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
              <path
                fill="currentColor"
                d="M12 14a3 3 0 0 0 3-3V5a3 3 0 1 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2Z"
              />
            </svg>
          </button>
        )}
        <button className="primary" type="submit" disabled={busy || !question.trim()}>
          Ask
        </button>
      </form>
      <p className="voice-status" role="status" aria-live="polite">
        {voice.listening ? 'Listening… ask your question.' : voice.error}
      </p>
      {voice.supported && <AnswerVoice />}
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

/** Which voice reads answers aloud: automatic (a male voice where available) or the fan's pick. */
function AnswerVoice() {
  const voices = useVoices();
  const [choice, setChoice] = useState<string | null>(() => savedVoice());
  if (voices.length === 0) return null;
  const auto = pickVoice(voices).voice;
  return (
    <div className="answer-voice">
      <label htmlFor="answer-voice">Answer voice</label>
      <select
        id="answer-voice"
        value={choice ?? ''}
        onChange={(e) => {
          const name = e.target.value || null;
          setChoice(name);
          saveVoice(name);
          speak('Hello! I will read your answers in this voice.');
        }}
      >
        <option value="">Automatic{auto ? ` (${auto.name})` : ''}</option>
        {voices.map((v) => (
          <option key={v.voiceURI || v.name} value={v.name}>
            {v.name} · {v.lang}
          </option>
        ))}
      </select>
    </div>
  );
}
