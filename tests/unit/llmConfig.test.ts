import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LLM_CONFIG,
  maskApiKey,
  normalizeLlmConfig,
  toPublicLlmConfig,
  validateLlmBaseConfig,
  validateLlmForChat
} from '../../src/main/core/llmConfig';

describe('unit: llmConfig', () => {
  it('normalizes defaults and trims fields', () => {
    const cfg = normalizeLlmConfig({ baseUrl: '  https://api.deepseek.com/v1  ', model: ' deepseek-chat ', apiKey: ' sk-test ' });
    expect(cfg.baseUrl).toBe('https://api.deepseek.com/v1');
    expect(cfg.model).toBe('deepseek-chat');
    expect(cfg.apiKey).toBe('sk-test');
    expect(cfg.preset).toBe(DEFAULT_LLM_CONFIG.preset);
    expect(cfg.temperature).toBeUndefined();
    expect(cfg.maxTokens).toBeUndefined();
  });

  it('clamps temperature and maxTokens and ignores invalid presets', () => {
    const hot = normalizeLlmConfig({ preset: 'deepseek', temperature: 9, maxTokens: 99999 });
    expect(hot.temperature).toBe(2);
    expect(hot.maxTokens).toBe(8192);
    const cold = normalizeLlmConfig({ temperature: -3, maxTokens: 1 });
    expect(cold.temperature).toBe(0);
    expect(cold.maxTokens).toBe(16);
    const bogus = normalizeLlmConfig({ preset: 'not-a-preset' as never, temperature: Number.NaN, maxTokens: Number.NaN });
    expect(bogus.preset).toBe('deepseek');
    expect(bogus.temperature).toBeUndefined();
    expect(bogus.maxTokens).toBeUndefined();
  });

  it('masks API keys and keeps the raw key out of the public config', () => {
    expect(maskApiKey('')).toBe('');
    expect(maskApiKey('short')).toBe('••••••');
    expect(maskApiKey('sk-1234567890abcd')).toBe('sk-••••abcd');
    const pub = toPublicLlmConfig({ ...DEFAULT_LLM_CONFIG, apiKey: 'sk-1234567890abcd', temperature: 0.3, maxTokens: 1024 });
    expect(pub.hasApiKey).toBe(true);
    expect(pub.apiKeyHint).toBe('sk-••••abcd');
    expect(pub.temperature).toBe(0.3);
    expect(pub.maxTokens).toBe(1024);
    expect(JSON.stringify(pub)).not.toContain('1234567890');
    expect('apiKey' in pub).toBe(false);
  });

  it('validates base config and chat readiness', () => {
    expect(validateLlmBaseConfig({ ...DEFAULT_LLM_CONFIG, baseUrl: '' })).toContain('API 地址');
    expect(validateLlmBaseConfig({ ...DEFAULT_LLM_CONFIG, baseUrl: 'not a url' })).toContain('URL');
    expect(validateLlmBaseConfig({ ...DEFAULT_LLM_CONFIG, baseUrl: 'ftp://example.com/v1' })).toContain('http');
    expect(validateLlmBaseConfig({ ...DEFAULT_LLM_CONFIG, model: '  ' })).toContain('模型名称');
    expect(validateLlmBaseConfig({ ...DEFAULT_LLM_CONFIG })).toBeNull();

    const remote = { ...DEFAULT_LLM_CONFIG, baseUrl: 'https://api.deepseek.com/v1', apiKey: '' };
    expect(validateLlmForChat(remote)).toContain('API Key');
    expect(validateLlmForChat({ ...remote, apiKey: 'sk-abcdefgh1234' })).toBeNull();
    // Local endpoints (Ollama etc.) work without a key.
    expect(validateLlmForChat({ ...DEFAULT_LLM_CONFIG, baseUrl: 'http://127.0.0.1:11434/v1', apiKey: '' })).toBeNull();
    expect(validateLlmForChat({ ...DEFAULT_LLM_CONFIG, baseUrl: 'http://localhost:8000/v1', apiKey: '' })).toBeNull();
  });
});
