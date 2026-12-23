import type { LlmPreset } from './types';

export interface LlmPresetSpec {
  id: LlmPreset;
  label: string;
  /** Default OpenAI-compatible base URL (without /chat/completions). */
  baseUrl: string;
  /** Suggested model names; the model field is still editable. */
  models: string[];
  /** Extra hint shown in the settings dialog. */
  note?: string;
}

export const LLM_PRESETS: LlmPresetSpec[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    note: '在 platform.deepseek.com 创建 API Key。'
  },
  {
    id: 'qwen',
    label: '通义千问（DashScope 兼容模式）',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: ['qwen-plus', 'qwen-turbo', 'qwen-max', 'qwen2.5-coder-32b-instruct'],
    note: '阿里云百炼 / DashScope 提供的 OpenAI 兼容接口。'
  },
  {
    id: 'moonshot',
    label: 'Moonshot（Kimi）',
    baseUrl: 'https://api.moonshot.cn/v1',
    models: ['moonshot-v1-8k', 'moonshot-v1-32k'],
    note: '在 platform.moonshot.cn 创建 API Key。'
  },
  {
    id: 'zhipu',
    label: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    models: ['glm-4-flash', 'glm-4-plus', 'glm-4-air'],
    note: '智谱开放平台的 OpenAI 兼容接口。'
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini'],
    note: '如使用第三方中转/代理，请选择“自定义”并填写对应地址。'
  },
  {
    id: 'ollama',
    label: 'Ollama（本机模型）',
    baseUrl: 'http://127.0.0.1:11434/v1',
    models: ['qwen2.5-coder:7b', 'qwen2.5-coder:1.5b', 'llama3.1:8b'],
    note: '本机地址无需 API Key，模型名需与 `ollama list` 中的名称一致。'
  },
  {
    id: 'custom',
    label: '自定义（OpenAI 兼容接口）',
    baseUrl: '',
    models: [],
    note: '填写任意兼容 /chat/completions 的服务地址与模型名；完整接口地址（以 /chat/completions 结尾）也支持。'
  }
];

export function findPreset(id: string): LlmPresetSpec | undefined {
  return LLM_PRESETS.find((p) => p.id === id);
}

/** Whether a base URL points to this machine (such services usually need no API key). */
export function isLocalLlmUrl(url: string): boolean {
  try {
    const host = new URL(url.trim()).hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]' || host.endsWith('.localhost');
  } catch {
    return false;
  }
}
