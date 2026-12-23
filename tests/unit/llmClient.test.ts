import { describe, expect, it } from 'vitest';
import { LlmError, chatCompletionsUrl, streamChatCompletion } from '../../src/main/core/llmClient';

function sseResponse(chunks: string[], init: { splitMidLine?: boolean } = {}): Response {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  if (init.splitMidLine) {
    // Split the whole payload at awkward byte boundaries to exercise line buffering.
    const full = chunks.join('');
    for (let i = 0; i < full.length; i += 5) parts.push(encoder.encode(full.slice(i, i + 5)));
  } else {
    for (const c of chunks) parts.push(encoder.encode(c));
  }
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const p of parts) controller.enqueue(p);
      controller.close();
    }
  });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const BASE = { baseUrl: 'https://api.example.com/v1', apiKey: 'sk-test-123456', model: 'mock-model' };
const MESSAGES = [{ role: 'user' as const, content: '你好' }];

describe('unit: llmClient', () => {
  it('builds chat completion URLs from base or full endpoints', () => {
    expect(chatCompletionsUrl('https://api.deepseek.com/v1')).toBe('https://api.deepseek.com/v1/chat/completions');
    expect(chatCompletionsUrl('https://api.deepseek.com/v1/')).toBe('https://api.deepseek.com/v1/chat/completions');
    expect(chatCompletionsUrl('https://api.deepseek.com/v1/chat/completions')).toBe('https://api.deepseek.com/v1/chat/completions');
    expect(chatCompletionsUrl('http://127.0.0.1:11434/v1')).toBe('http://127.0.0.1:11434/v1/chat/completions');
    expect(() => chatCompletionsUrl('')).toThrow(LlmError);
    expect(() => chatCompletionsUrl('ftp://example.com/v1')).toThrow(/http/);
  });

  it('streams SSE deltas across chunk boundaries and sends the right request', async () => {
    let seenUrl = '';
    let seenInit: RequestInit | undefined;
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      seenUrl = String(url);
      seenInit = init;
      return sseResponse(
        [
          'data: {"choices":[{"delta":{"content":"你"}}]}\n\n',
          ': keep-alive\n\n',
          'data: {"choices":[{"delta":{"content":"好"},"finish_reason":"stop"}]}\n\n',
          'data: [DONE]\n\n'
        ],
        { splitMidLine: true }
      );
    }) as typeof fetch;

    const deltas: string[] = [];
    const res = await streamChatCompletion({
      ...BASE,
      messages: MESSAGES,
      temperature: 0.3,
      maxTokens: 256,
      onDelta: (t) => deltas.push(t),
      fetchImpl: fakeFetch
    });
    expect(res.content).toBe('你好');
    expect(res.finishReason).toBe('stop');
    expect(deltas).toEqual(['你', '好']);
    expect(seenUrl).toBe('https://api.example.com/v1/chat/completions');
    const headers = seenInit?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer sk-test-123456');
    expect(headers['Content-Type']).toBe('application/json');
    const body = JSON.parse(String(seenInit?.body)) as Record<string, unknown>;
    expect(body).toMatchObject({ model: 'mock-model', messages: MESSAGES, stream: true, temperature: 0.3, max_tokens: 256 });
  });

  it('falls back to non-stream JSON responses', async () => {
    const fakeFetch = (async () =>
      jsonResponse({ choices: [{ message: { role: 'assistant', content: 'pong' }, finish_reason: 'stop' }] })) as typeof fetch;
    const deltas: string[] = [];
    const res = await streamChatCompletion({ ...BASE, messages: MESSAGES, onDelta: (t) => deltas.push(t), fetchImpl: fakeFetch });
    expect(res.content).toBe('pong');
    expect(deltas).toEqual(['pong']);
  });

  it('accepts an SSE stream that ends without [DONE]', async () => {
    const fakeFetch = (async () =>
      sseResponse(['data: {"choices":[{"delta":{"content":"部分"}}]}\n', 'data: {"choices":[{"delta":{"content":"答案"}}]}\n'])) as typeof fetch;
    const res = await streamChatCompletion({ ...BASE, messages: MESSAGES, fetchImpl: fakeFetch });
    expect(res.content).toBe('部分答案');
  });

  it('maps HTTP errors to friendly LlmError codes', async () => {
    const authFetch = (async () => jsonResponse({ error: { message: 'Invalid API key' } }, 401)) as typeof fetch;
    await expect(streamChatCompletion({ ...BASE, messages: MESSAGES, fetchImpl: authFetch })).rejects.toMatchObject({
      code: 'E_LLM_AUTH',
      message: expect.stringContaining('Invalid API key')
    });

    const notFound = (async () => jsonResponse({ error: { message: 'model not found' } }, 404)) as typeof fetch;
    await expect(streamChatCompletion({ ...BASE, messages: MESSAGES, fetchImpl: notFound })).rejects.toMatchObject({
      code: 'E_LLM_HTTP',
      status: 404,
      message: expect.stringContaining('model not found')
    });

    const rateLimited = (async () => new Response('rate limit body', { status: 429 })) as typeof fetch;
    await expect(streamChatCompletion({ ...BASE, messages: MESSAGES, fetchImpl: rateLimited })).rejects.toMatchObject({
      code: 'E_LLM_HTTP',
      status: 429,
      message: expect.stringContaining('429')
    });
  });

  it('maps network failures, timeouts and cancellation', async () => {
    const netFail = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    await expect(streamChatCompletion({ ...BASE, messages: MESSAGES, fetchImpl: netFail })).rejects.toMatchObject({
      code: 'E_LLM_NETWORK',
      message: expect.stringContaining('fetch failed')
    });

    const hanging = ((_url: string | URL | Request, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        const signal = init?.signal;
        const abort = (): void => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        if (signal?.aborted) abort();
        else signal?.addEventListener('abort', abort);
      })) as typeof fetch;
    await expect(streamChatCompletion({ ...BASE, messages: MESSAGES, fetchImpl: hanging, timeoutMs: 30 })).rejects.toMatchObject({
      code: 'E_LLM_TIMEOUT'
    });

    const ac = new AbortController();
    const pending = streamChatCompletion({ ...BASE, messages: MESSAGES, fetchImpl: hanging, signal: ac.signal, timeoutMs: 5000 });
    ac.abort();
    await expect(pending).rejects.toMatchObject({ code: 'E_LLM_CANCELLED' });
  });

  it('rejects missing keys for remote endpoints but allows local ones', async () => {
    let called = 0;
    const fakeFetch = (async () => {
      called += 1;
      return jsonResponse({ choices: [{ message: { content: 'local ok' } }] });
    }) as typeof fetch;
    await expect(
      streamChatCompletion({ baseUrl: 'https://api.example.com/v1', apiKey: '', model: 'm', messages: MESSAGES, fetchImpl: fakeFetch })
    ).rejects.toMatchObject({ code: 'E_LLM_NOT_CONFIGURED' });
    expect(called).toBe(0);

    const res = await streamChatCompletion({
      baseUrl: 'http://127.0.0.1:11434/v1',
      apiKey: '',
      model: 'qwen2.5-coder:7b',
      messages: MESSAGES,
      fetchImpl: fakeFetch
    });
    expect(res.content).toBe('local ok');
    expect(called).toBe(1);
  });

  it('reports malformed or empty responses', async () => {
    const badJson = (async () => new Response('not-json', { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch;
    await expect(streamChatCompletion({ ...BASE, messages: MESSAGES, fetchImpl: badJson })).rejects.toMatchObject({
      code: 'E_LLM_BAD_RESPONSE'
    });

    const empty = (async () => sseResponse(['data: [DONE]\n\n'])) as typeof fetch;
    await expect(streamChatCompletion({ ...BASE, messages: MESSAGES, fetchImpl: empty })).rejects.toMatchObject({
      code: 'E_LLM_BAD_RESPONSE'
    });
  });
});
