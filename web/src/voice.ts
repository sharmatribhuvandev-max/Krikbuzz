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

/** The parts of a SpeechSynthesisVoice used to choose one. */
export interface VoiceInfo {
  name: string;
  lang: string;
  voiceURI?: string;
}

/**
 * Browsers don't say which voices are male, so this goes by well-known voice names:
 * desktop ("Google UK English Male", Microsoft Ravi/David/Mark…), Apple (Rishi, Daniel,
 * Alex…) and Android's Google TTS ids for male English voices.
 */
const MALE = /\b(male|ravi|hemant|prabhat|rishi|daniel|alex|aaron|arthur|fred|david|mark|george|guy|james|ryan|thomas|oliver)\b|en-in-x-(end|ene)|en-gb-x-(rjs|gbd|gbg)|en-us-x-(iol|iom|tpd)|en-au-x-(aub|aud)/i;
const FEMALE = /\bfemale\b/i;

export const isLikelyMale = (v: VoiceInfo) => {
  const id = `${v.name} ${v.voiceURI ?? ''}`;
  return MALE.test(id) && !FEMALE.test(id);
};

/** Indian English first, then the other Englishes. */
const langRank = (lang: string) => {
  const l = lang.toLowerCase().replace('_', '-');
  if (l === 'en-in') return 0;
  if (l === 'en-gb') return 1;
  if (l === 'en-us') return 2;
  return l.startsWith('en') ? 3 : 9;
};

export const englishVoices = <V extends VoiceInfo>(voices: V[]) =>
  voices.filter((v) => langRank(v.lang) < 9).sort((a, b) => langRank(a.lang) - langRank(b.lang) || a.name.localeCompare(b.name));

/**
 * The voice for answers: the fan's choice if this device has it, otherwise the best male
 * English voice. `deepen` asks for a lower pitch when no male voice exists here.
 */
export function pickVoice<V extends VoiceInfo>(voices: V[], preferred?: string | null): { voice: V | null; deepen: boolean } {
  const english = englishVoices(voices);
  const chosen = preferred ? voices.find((v) => v.name === preferred) : undefined;
  if (chosen) return { voice: chosen, deepen: false };
  const male = english.find(isLikelyMale);
  if (male) return { voice: male, deepen: false };
  return { voice: english[0] ?? null, deepen: true };
}

const VOICE_KEY = 'krikbuzz.voice';
export const savedVoice = () => {
  try {
    return localStorage.getItem(VOICE_KEY);
  } catch {
    return null;
  }
};
export const saveVoice = (name: string | null) => {
  try {
    if (name) localStorage.setItem(VOICE_KEY, name);
    else localStorage.removeItem(VOICE_KEY);
  } catch {
    // private mode: the choice just isn't remembered
  }
};

const synthesis = () => (globalThis as { speechSynthesis?: SpeechSynthesis }).speechSynthesis;

/** The device's English voices; the list loads asynchronously in most browsers. */
export function useVoices(): SpeechSynthesisVoice[] {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  useEffect(() => {
    const synth = synthesis();
    if (!synth) return;
    const load = () => setVoices(englishVoices(synth.getVoices()));
    load();
    synth.addEventListener?.('voiceschanged', load);
    return () => synth.removeEventListener?.('voiceschanged', load);
  }, []);
  return voices;
}

/** Reads an answer aloud (for questions asked by voice), in a male voice where the device has one. */
export function speak(text: string) {
  const synth = synthesis();
  if (!synth || typeof SpeechSynthesisUtterance === 'undefined') return;
  synth.cancel();
  const u = new SpeechSynthesisUtterance(text);
  const { voice, deepen } = pickVoice(synth.getVoices(), savedVoice());
  if (voice) {
    u.voice = voice;
    u.lang = voice.lang;
  } else {
    u.lang = 'en-IN';
  }
  if (deepen) u.pitch = 0.8; // no male voice on this device: at least a deeper one
  synth.speak(u);
}
