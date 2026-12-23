import type { LlmErrorCode } from '../../shared/types';
import { isLocalLlmUrl } from '../../shared/llmPresets';

export class LlmError extends Error {
  readonly code: LlmErrorCode;
  readonly status?: number;

  constructor(code: LlmErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'LlmError';
    this.code = code;
    this.status = status;
  }
}

export interface LlmRequestMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface StreamChatOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: LlmRequestMessage[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  /** Whole-request timeout (ms); default 120 s. */
  timeoutMs?: number;
  onDelta?: (text: string) => void;
  /** Injectable fetch for tests. */
  fetchImpl?: typeof fetch;
}

export interface StreamChatResult {
  content: string;
  finishReason?: string;
}

/**
 * Build the chat completions endpoint from a base URL.
 * Accepts `https://host/v1`, `https://host/v1/`, or a full `…/chat/completions` URL.
 */
export function chatCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim();
  if (!trimmed) throw new LlmError('E_LLM_NOT_CONFIGURED', '请填写 API 地址（Base URL）');
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new LlmError('E_LLM_NOT_CONFIGURED', 'API 地址不是合法的 URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new LlmError('E_LLM_NOT_CONFIGURED', 'API 地址必须以 http:// 或 https:// 开头');
  }
  const path = url.pathname.replace(/\/+$/, '');
  if (!/\/chat\/completions$/i.test(path)) {
    url.pathname = `${path}/chat/completions`;
  }
  return url.toString();
}

/** Extract a human-readable message from an error response body. */
function errorDetail(bodyText: string): string {
  const text = bodyText.trim();
  if (!text) return '';
  try {
    const parsed = JSON.parse(text) as { error?: { message?: unknown } | string; message?: unknown; msg?: unknown };
    if (typeof parsed.error === 'string' && parsed.error.trim()) return parsed.error.trim();
    if (parsed.error && typeof parsed.error === 'object' && typeof parsed.error.message === 'string' && parsed.error.message.trim()) {
      return parsed.error.message.trim();
    }
    if (typeof parsed.message === 'string' && parsed.message.trim()) return parsed.message.trim();
    if (typeof parsed.msg === 'string' && parsed.msg.trim()) return parsed.msg.trim();
  } catch {
    /* not JSON */
  }
  return text.replace(/\s+/g, ' ').slice(0, 240);
}

function httpError(status: number, bodyText: string): LlmError {
  const detail = errorDetail(bodyText);
  const tail = detail ? `：${detail}` : '';
  if (status === 401 || status === 403) {
    return new LlmError('E_LLM_AUTH', `鉴权失败（HTTP ${status}）${tail || '：API Key 无效或没有权限'}`, status);
  }
  if (status === 404) {
    return new LlmError('E_LLM_HTTP', `接口不存在（HTTP 404）${tail || '：请检查 API 地址与模型名'}`, status);
  }
  if (status === 429) {
    return new LlmError('E_LLM_HTTP', `请求过于频繁或额度不足（HTTP 429）${tail}`, status);
  }
  if (status >= 500) {
    return new LlmError('E_LLM_HTTP', `大模型服务暂时不可用（HTTP ${status}）${tail}`, status);
  }
  return new LlmError('E_LLM_HTTP', `请求失败（HTTP ${status}）${tail}`, status);
}

function mapFetchError(err: unknown, outerAborted: boolean, timedOut: boolean, timeoutMs: number): LlmError {
  if (err instanceof LlmError) return err;
  if (timedOut) return new LlmError('E_LLM_TIMEOUT', `大模型响应超时（超过 ${Math.round(timeoutMs / 1000)} 秒）`);
  if (outerAborted) return new LlmError('E_LLM_CANCELLED', '已停止生成');
  const name = err instanceof Error ? err.name : '';
  if (name === 'AbortError') return new LlmError('E_LLM_TIMEOUT', `大模型响应超时（超过 ${Math.round(timeoutMs / 1000)} 秒）`);
  const msg = err instanceof Error ? err.message : String(err);
  return new LlmError('E_LLM_NETWORK', `无法连接大模型服务：${msg}`);
}

function choiceText(choice: unknown): { text: string; finishReason?: string } {
  if (!choice || typeof choice !== 'object') return { text: '' };
  const c = choice as {
    delta?: { content?: unknown };
    message?: { content?: unknown };
    finish_reason?: unknown;
  };
  const raw = c.delta && typeof c.delta === 'object' ? c.delta.content : c.message?.content;
  let text = '';
  if (typeof raw === 'string') text = raw;
  else if (Array.isArray(raw)) {
    // Some providers return content parts: [{ type: 'text', text: '…' }]
    text = raw
      .map((part) => (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string' ? (part as { text: string }).text : ''))
      .join('');
  }
  const finishReason = typeof c.finish_reason === 'string' && c.finish_reason ? c.finish_reason : undefined;
  return { text, finishReason };
}

function payloadError(obj: unknown): string | null {
  if (!obj || typeof obj !== 'object') return null;
  const e = (obj as { error?: unknown }).error;
  if (!e) return null;
  if (typeof e === 'string') return e;
  if (typeof e === 'object') {
    const m = (e as { message?: unknown }).message;
    if (typeof m === 'string' && m.trim()) return m.trim();
    return JSON.stringify(e).slice(0, 240);
  }
  return '大模型返回错误';
}

/**
 * Call an OpenAI-compatible `/chat/completions` endpoint with streaming SSE.
 * Falls back to plain JSON responses (some gateways ignore `stream: true`).
 */
export async function streamChatCompletion(opts: StreamChatOptions): Promise<StreamChatResult> {
  const url = chatCompletionsUrl(opts.baseUrl);
  const model = opts.model.trim();
  if (!model) throw new LlmError('E_LLM_NOT_CONFIGURED', '请填写模型名称');
  const apiKey = opts.apiKey.trim();
  if (!apiKey && !isLocalLlmUrl(opts.baseUrl)) {
    throw new LlmError('E_LLM_NOT_CONFIGURED', '尚未配置大模型 API Key，请先完成设置');
  }

  const timeoutMs = opts.timeoutMs ?? 120_000;
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, timeoutMs);
  const outerAborted = (): boolean => Boolean(opts.signal?.aborted);
  const onOuterAbort = (): void => ctrl.abort();
  if (opts.signal) {
    if (opts.signal.aborted) ctrl.abort();
    else opts.signal.addEventListener('abort', onOuterAbort, { once: true });
  }
  const cleanup = (): void => {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onOuterAbort);
  };

  const doFetch = opts.fetchImpl ?? fetch;
  const body: Record<string, unknown> = { model, messages: opts.messages, stream: true };
  if (opts.temperature !== undefined) body.temperature = opts.temperature;
  if (opts.maxTokens !== undefined) body.max_tokens = opts.maxTokens;

  try {
    let res: Response;
    try {
      res = await doFetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream, application/json',
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {})
        },
        body: JSON.stringify(body),
        signal: ctrl.signal
      });
    } catch (err) {
      throw mapFetchError(err, outerAborted(), timedOut, timeoutMs);
    }

    if (!res.ok) {
      let text = '';
      try {
        text = await res.text();
      } catch {
        /* ignore body read errors */
      }
      throw httpError(res.status, text);
    }

    let content = '';
    let finishReason: string | undefined;
    const emit = (text: string): void => {
      if (!text) return;
      content += text;
      opts.onDelta?.(text);
    };

    const contentType = (res.headers?.get?.('content-type') ?? '').toLowerCase();
    const isSse = contentType.includes('text/event-stream');

    const consumeJson = (raw: string): void => {
      let obj: unknown;
      try {
        obj = JSON.parse(raw);
      } catch {
        throw new LlmError('E_LLM_BAD_RESPONSE', '大模型返回了无法解析的内容');
      }
      const perr = payloadError(obj);
      if (perr) throw new LlmError('E_LLM_HTTP', perr);
      const choices = (obj as { choices?: unknown }).choices;
      const choice = Array.isArray(choices) ? choices[0] : undefined;
      const parsed = choiceText(choice);
      if (parsed.finishReason) finishReason = parsed.finishReason;
      emit(parsed.text);
    };

    if (!isSse) {
      const raw = await res.text();
      consumeJson(raw);
    } else if (!res.body) {
      const raw = await res.text();
      // A gateway may still answer non-SSE JSON while claiming text/event-stream.
      if (raw.trimStart().startsWith('data:')) {
        for (const line of raw.split(/\r?\n/)) {
          const t = line.trim();
          if (!t.startsWith('data:')) continue;
          const payload = t.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          consumeJson(payload);
        }
      } else {
        consumeJson(raw);
      }
    } else {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let sawData = false;
      const handleLine = (line: string): boolean => {
        const trimmed = line.replace(/\r$/, '').trim();
        if (!trimmed || trimmed.startsWith(':')) return false;
        if (!trimmed.startsWith('data:')) return false;
        sawData = true;
        const payload = trimmed.slice(5).trim();
        if (!payload) return false;
        if (payload === '[DONE]') return true;
        let obj: unknown;
        try {
          obj = JSON.parse(payload);
        } catch {
          // Ignore malformed keep-alive chunks, but fail if nothing usable ever arrives.
          return false;
        }
        const perr = payloadError(obj);
        if (perr) throw new LlmError('E_LLM_HTTP', perr);
        const choices = (obj as { choices?: unknown }).choices;
        const choice = Array.isArray(choices) ? choices[0] : undefined;
        const parsed = choiceText(choice);
        if (parsed.finishReason) finishReason = parsed.finishReason;
        emit(parsed.text);
        return false;
      };

      try {
        let done = false;
        while (!done) {
          const step = await reader.read();
          if (step.done) break;
          buffer += decoder.decode(step.value, { stream: true });
          let idx = buffer.indexOf('\n');
          while (idx >= 0) {
            const line = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 1);
            if (handleLine(line)) {
              done = true;
              break;
            }
            idx = buffer.indexOf('\n');
          }
        }
        buffer += decoder.decode();
        if (!done && buffer.trim()) handleLine(buffer);
        if (done) {
          try {
            await reader.cancel();
          } catch {
            /* ignore */
          }
        }
      } catch (err) {
        if (err instanceof LlmError) throw err;
        throw mapFetchError(err, outerAborted(), timedOut, timeoutMs);
      }
      if (!sawData) throw new LlmError('E_LLM_BAD_RESPONSE', '大模型返回了空响应');
    }

    if (!content.trim()) {
      throw new LlmError('E_LLM_BAD_RESPONSE', '大模型返回了空内容');
    }
    return { content, finishReason };
  } finally {
    cleanup();
  }
}
