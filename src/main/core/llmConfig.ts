import type { LlmConfig, LlmPreset, LlmPublicConfig } from '../../shared/types';
import { isLocalLlmUrl } from '../../shared/llmPresets';

const PRESETS: LlmPreset[] = ['deepseek', 'qwen', 'moonshot', 'zhipu', 'openai', 'ollama', 'custom'];

export const DEFAULT_LLM_CONFIG: LlmConfig = {
  preset: 'deepseek',
  baseUrl: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat',
  apiKey: ''
};

/** Mask an API key for display; the raw key never leaves the main process. */
export function maskApiKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 10) return '••••••';
  return `${trimmed.slice(0, 3)}••••${trimmed.slice(-4)}`;
}

/** Merge a partial config onto a base config and sanitise field types/ranges. */
export function normalizeLlmConfig(patch: Partial<LlmConfig> | undefined, base: LlmConfig = DEFAULT_LLM_CONFIG): LlmConfig {
  const p = patch ?? {};
  const preset = typeof p.preset === 'string' && (PRESETS as string[]).includes(p.preset) ? (p.preset as LlmPreset) : base.preset;
  const baseUrl = typeof p.baseUrl === 'string' ? p.baseUrl.trim() : base.baseUrl;
  const model = typeof p.model === 'string' ? p.model.trim() : base.model;
  const apiKey = typeof p.apiKey === 'string' ? p.apiKey.trim() : base.apiKey;

  let temperature: number | undefined;
  const rawTemp = 'temperature' in p ? p.temperature : base.temperature;
  if (typeof rawTemp === 'number' && Number.isFinite(rawTemp)) temperature = Math.max(0, Math.min(2, rawTemp));

  let maxTokens: number | undefined;
  const rawMax = 'maxTokens' in p ? p.maxTokens : base.maxTokens;
  if (typeof rawMax === 'number' && Number.isFinite(rawMax) && rawMax > 0) {
    maxTokens = Math.max(16, Math.min(8192, Math.round(rawMax)));
  }

  const out: LlmConfig = { preset, baseUrl, model, apiKey };
  if (temperature !== undefined) out.temperature = temperature;
  if (maxTokens !== undefined) out.maxTokens = maxTokens;
  return out;
}

export function toPublicLlmConfig(cfg: LlmConfig): LlmPublicConfig {
  const out: LlmPublicConfig = {
    preset: cfg.preset,
    baseUrl: cfg.baseUrl,
    model: cfg.model,
    apiKeyHint: maskApiKey(cfg.apiKey),
    hasApiKey: cfg.apiKey.trim().length > 0
  };
  if (cfg.temperature !== undefined) out.temperature = cfg.temperature;
  if (cfg.maxTokens !== undefined) out.maxTokens = cfg.maxTokens;
  return out;
}

/** Structural validation for saving settings (API key is optional; checked at call time). */
export function validateLlmBaseConfig(cfg: LlmConfig): string | null {
  const baseUrl = cfg.baseUrl.trim();
  if (!baseUrl) return '请填写 API 地址（Base URL）';
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return 'API 地址不是合法的 URL，例如 https://api.deepseek.com/v1';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'API 地址必须以 http:// 或 https:// 开头';
  if (!cfg.model.trim()) return '请填写模型名称';
  return null;
}

/** Full readiness check before chatting (local endpoints may omit the API key). */
export function validateLlmForChat(cfg: LlmConfig): string | null {
  const structural = validateLlmBaseConfig(cfg);
  if (structural) return structural;
  if (!cfg.apiKey && !isLocalLlmUrl(cfg.baseUrl)) return '尚未配置大模型 API Key，请点击 AI 助手右上角 ⚙ 进行设置';
  return null;
}
