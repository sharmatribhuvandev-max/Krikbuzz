import { useCallback, useEffect, useRef, useState } from 'react';

/** The bits of the Web Speech API we use (Chrome/Edge/Safari prefix it as webkitSpeechRecognition). */
interface Recognition {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((ev: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  abort(): void;
}
type RecognitionCtor = new () => Recognition;

export function speechRecognition(win: object = globalThis): RecognitionCtor | null {
  const w = win as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function voiceErrorText(code: string): string {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone access is blocked. Allow it in your browser settings to ask by voice.';
    case 'no-speech':
      return "Didn't catch that. Tap the mic and try again.";
    case 'audio-capture':
      return 'No microphone found.';
    case 'network':
      return 'Voice needs a connection. Type your question instead.';
    default:
      return "Voice didn't work this time. Type your question instead.";
  }
}

/** Speech to text for one question at a time; `listening` drives the mic button state. */
export function useVoiceInput(onText: (text: string) => void) {
  const Ctor = speechRecognition();
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rec = useRef<Recognition | null>(null);
  const onTextRef = useRef(onText);
  onTextRef.current = onText;

  useEffect(() => () => rec.current?.abort(), []);

  const start = useCallback(() => {
    if (!Ctor || listening) return;
    const r = new Ctor();
    r.lang = 'en-IN';
    r.interimResults = false;
    r.maxAlternatives = 1;
    r.onresult = (ev) => {
      const text = ev.results[0]?.[0]?.transcript?.trim();
      if (text) onTextRef.current(text);
    };
    r.onerror = (ev) => {
      if (ev.error !== 'aborted') setError(voiceErrorText(ev.error));
    };
    r.onend = () => setListening(false);
    rec.current = r;
    setError(null);
    setListening(true);
    try {
      r.start();
    } catch {
      setListening(false);
    }
  }, [Ctor, listening]);

  const stop = useCallback(() => rec.current?.abort(), []);
  return { supported: Ctor !== null, listening, error, start, stop };
}

/** Reads an answer aloud (for questions asked by voice). */
export function speak(text: string) {
  const synth = (globalThis as { speechSynthesis?: SpeechSynthesis }).speechSynthesis;
  if (!synth || typeof SpeechSynthesisUtterance === 'undefined') return;
  synth.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'en-IN';
  synth.speak(u);
}
