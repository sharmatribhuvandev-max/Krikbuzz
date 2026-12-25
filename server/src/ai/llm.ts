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

/** Groq's OpenAI-compatible chat completions API. */
export class GroqClient implements LlmClient {
  readonly name: string;

  constructor(
    private readonly apiKey: string,
    private readonly model = 'llama-3.1-8b-instant',
    private readonly baseUrl = 'https://api.groq.com/openai/v1',
  ) {
    this.name = `groq:${model}`;
  }

  async complete(messages: ChatMessage[], opts: CompleteOptions = {}): Promise<string> {
    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
      body: JSON.stringify({
        model: this.model,
        messages,
        max_tokens: opts.maxTokens ?? 200,
        temperature: opts.temperature ?? 0,
        ...(opts.json ? { response_format: { type: 'json_object' } } : {}),
      }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 5000),
    });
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
    current = config.groqApiKey ? new GroqClient(config.groqApiKey, config.groqModel) : null;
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
