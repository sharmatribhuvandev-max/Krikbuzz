if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET must be set in production');
}

export type LlmProvider = 'groq' | 'gemini' | 'openrouter' | 'custom';

const LLM_PRESETS: Record<Exclude<LlmProvider, 'custom'>, { baseUrl: string; model: string; jsonMode: boolean }> = {
  groq: { baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.1-8b-instant', jsonMode: true },
  gemini: { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-flash-lite-latest', jsonMode: false },
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1', model: 'meta-llama/llama-3.1-8b-instruct', jsonMode: false },
};

export function llmConfig(env: NodeJS.ProcessEnv = process.env) {
  const provider = (env.LLM_PROVIDER || (env.LLM_BASE_URL ? 'custom' : 'groq')).toLowerCase() as LlmProvider;
  const preset = provider === 'custom' ? undefined : LLM_PRESETS[provider];
  if (provider !== 'custom' && !preset) throw new Error(`LLM_PROVIDER must be one of groq, gemini, openrouter, custom`);
  const apiKey = env.LLM_API_KEY || (provider === 'groq' ? env.GROQ_API_KEY : undefined) || undefined;
  const baseUrl = env.LLM_BASE_URL || preset?.baseUrl;
  const model = env.LLM_MODEL || (provider === 'groq' ? env.GROQ_MODEL : undefined) || preset?.model;
  if (apiKey && (!baseUrl || !model)) throw new Error('LLM_PROVIDER=custom needs LLM_BASE_URL and LLM_MODEL');
  return { provider, apiKey, baseUrl: baseUrl ?? '', model: model ?? '', jsonMode: preset?.jsonMode ?? false };
}

export const config = {
  port: Number(process.env.PORT ?? 4000),
  databaseUrl:
    process.env.DATABASE_URL ?? 'postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz',
  redisUrl: process.env.REDIS_URL || undefined,
  jwtSecret: process.env.JWT_SECRET ?? 'dev-only-secret',
  adminEmails: (process.env.ADMIN_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean),
  // Any OpenAI-compatible provider: LLM_PROVIDER picks the defaults, LLM_* override them.
  // GROQ_API_KEY / GROQ_MODEL still work on their own (Groq is the default provider).
  llm: llmConfig(),
  // Set SIMULATOR=off on instances that should never bowl.
  simulatorEnabled: process.env.SIMULATOR !== 'off',
};
