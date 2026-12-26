import { config } from '../config.js';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface CompleteOptions {
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  json?: boolean;
}

export interface LlmClient {
  readonly name: string;
  complete(messages: ChatMessage[], opts?: CompleteOptions): Promise<string>;
}

/**
 * Any OpenAI-compatible chat completions API: Groq, Gemini, OpenRouter, or a custom base URL.
 * JSON mode is only requested from providers known to support it; replies are parsed
 * leniently either way (parseJsonObject).
 */
export class OpenAiCompatibleClient implements LlmClient {
  readonly name: string;

  constructor(
    private readonly apiKey: string,
    private readonly model = 'llama-3.1-8b-instant',
    private readonly baseUrl = 'https://api.groq.com/openai/v1',
    private readonly opts: { provider?: string; jsonMode?: boolean } = {},
  ) {
    this.name = `${opts.provider ?? 'groq'}:${model}`;
  }

  private cooldownUntil = 0;

  async complete(messages: ChatMessage[], opts: CompleteOptions = {}): Promise<string> {
    // After a 429, fail fast until the provider's retry time instead of piling on requests.
    if (Date.now() < this.cooldownUntil) throw new Error('LLM rate limited (cooling down)');
    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
      body: JSON.stringify({
        model: this.model,
        messages,
        max_tokens: opts.maxTokens ?? 200,
        temperature: opts.temperature ?? 0,
        ...(opts.json && (this.opts.jsonMode ?? true) ? { response_format: { type: 'json_object' } } : {}),
      }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 5000),
    });
    if (res.status === 429) {
      const retry = Number(res.headers.get('retry-after'));
      this.cooldownUntil = Date.now() + (Number.isFinite(retry) && retry > 0 ? retry * 1000 : 20_000);
    }
    if (!res.ok) throw new Error(`LLM HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const content = data.choices?.[0]?.message?.content;
    if (typeof content !== 'string') throw new Error('LLM returned no content');
    return content.trim();
  }
}

let current: LlmClient | null | undefined;

/** The configured LLM, or null when no API key is set (features fall back to rules/templates). */
export function getLlm(): LlmClient | null {
  if (current === undefined) {
    const { apiKey, baseUrl, model, provider, jsonMode } = config.llm;
    current = apiKey ? new OpenAiCompatibleClient(apiKey, model, baseUrl.replace(/\/$/, ''), { provider, jsonMode }) : null;
  }
  return current;
}

/** For tests: swap in a fake model (or null for "no LLM configured"). */
export function setLlm(client: LlmClient | null) {
  current = client;
}

/** Pulls the first JSON object out of a model reply, tolerating code fences or chatter. */
export function parseJsonObject(text: string): Record<string, unknown> | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const value = JSON.parse(text.slice(start, end + 1));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/** Rejects if the promise hasn't settled in time, whatever the client does with its own timeout. */
export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
