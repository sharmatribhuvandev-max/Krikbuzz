import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import { OpenAiCompatibleClient } from '../src/ai/llm.js';
import { llmConfig } from '../src/config.js';

describe('LLM provider config', () => {
  it('defaults to Groq and still honours GROQ_API_KEY / GROQ_MODEL', () => {
    assert.deepEqual(llmConfig({}), {
      provider: 'groq', apiKey: undefined, baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.1-8b-instant', jsonMode: true,
    });
    const c = llmConfig({ GROQ_API_KEY: 'gsk_x', GROQ_MODEL: 'llama-3.3-70b-versatile' });
    assert.equal(c.apiKey, 'gsk_x');
    assert.equal(c.model, 'llama-3.3-70b-versatile');
  });

  it('switches provider with LLM_PROVIDER and LLM_API_KEY', () => {
    const gemini = llmConfig({ LLM_PROVIDER: 'gemini', LLM_API_KEY: 'AIza_x' });
    assert.equal(gemini.baseUrl, 'https://generativelanguage.googleapis.com/v1beta/openai');
    assert.equal(gemini.model, 'gemini-flash-lite-latest');
    assert.equal(gemini.jsonMode, false);
    const router = llmConfig({ LLM_PROVIDER: 'OpenRouter', LLM_API_KEY: 'sk-or-x', LLM_MODEL: 'some/model:free' });
    assert.equal(router.baseUrl, 'https://openrouter.ai/api/v1');
    assert.equal(router.model, 'some/model:free');
    // A Groq key is not sent to another provider by accident.
    assert.equal(llmConfig({ LLM_PROVIDER: 'gemini', GROQ_API_KEY: 'gsk_x' }).apiKey, undefined);
  });

  it('supports any OpenAI-compatible endpoint, and rejects half-configured ones', () => {
    const custom = llmConfig({ LLM_BASE_URL: 'https://llm.internal/v1', LLM_MODEL: 'm', LLM_API_KEY: 'k' });
    assert.equal(custom.provider, 'custom');
    assert.equal(custom.baseUrl, 'https://llm.internal/v1');
    assert.throws(() => llmConfig({ LLM_PROVIDER: 'custom', LLM_API_KEY: 'k' }), /LLM_BASE_URL/);
    assert.throws(() => llmConfig({ LLM_PROVIDER: 'nope' }), /LLM_PROVIDER/);
  });
});

describe('OpenAI-compatible client', () => {
  afterEach(() => mock.restoreAll());

  const capture = () => {
    const calls: { url: string; init: RequestInit }[] = [];
    mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ choices: [{ message: { content: ' {"ok":true} ' } }] }), { status: 200 });
    });
    return calls;
  };

  it('calls <base>/chat/completions with the key and returns the trimmed reply', async () => {
    const calls = capture();
    const llm = new OpenAiCompatibleClient('secret', 'gemini-flash-lite-latest', 'https://g.example/v1beta/openai', { provider: 'gemini', jsonMode: false });
    assert.equal(llm.name, 'gemini:gemini-flash-lite-latest');
    assert.equal(await llm.complete([{ role: 'user', content: 'hi' }], { json: true }), '{"ok":true}');
    assert.equal(calls[0].url, 'https://g.example/v1beta/openai/chat/completions');
    assert.equal((calls[0].init.headers as Record<string, string>).authorization, 'Bearer secret');
    const body = JSON.parse(String(calls[0].init.body));
    assert.equal(body.model, 'gemini-flash-lite-latest');
    assert.equal(body.response_format, undefined, 'no JSON mode for providers without it');
  });

  it('asks for JSON mode where the provider supports it', async () => {
    const calls = capture();
    await new OpenAiCompatibleClient('k', 'llama-3.1-8b-instant').complete([{ role: 'user', content: 'x' }], { json: true });
    assert.deepEqual(JSON.parse(String(calls[0].init.body)).response_format, { type: 'json_object' });
  });
});
