import { useState } from 'react';
import type { LlmConfigPatch, LlmPreset, LlmPublicConfig, LlmTestResult } from '../../../shared/types';
import { LLM_PRESETS, isLocalLlmUrl } from '../../../shared/llmPresets';
import type { ToastMsg } from '../types';
import { api, errText } from '../types';

export interface AiSettingsDialogProps {
  config: LlmPublicConfig;
  onCancel: () => void;
  onSaved: (next: LlmPublicConfig) => void;
  onToast: (kind: ToastMsg['kind'], text: string) => void;
}

function parseOptionalNumber(text: string): number | undefined {
  const t = text.trim();
  if (!t) return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
}

export function AiSettingsDialog({ config, onCancel, onSaved, onToast }: AiSettingsDialogProps): React.JSX.Element {
  const [preset, setPreset] = useState<LlmPreset>(config.preset);
  const [baseUrl, setBaseUrl] = useState(config.baseUrl);
  const [model, setModel] = useState(config.model);
  const [apiKey, setApiKey] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [temperature, setTemperature] = useState(config.temperature !== undefined ? String(config.temperature) : '');
  const [maxTokens, setMaxTokens] = useState(config.maxTokens !== undefined ? String(config.maxTokens) : '');
  const [error, setError] = useState('');
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<LlmTestResult | null>(null);

  const spec = LLM_PRESETS.find((p) => p.id === preset);
  const localUrl = isLocalLlmUrl(baseUrl);
  const keyWillExist = clearKey ? Boolean(apiKey.trim()) : Boolean(apiKey.trim() || config.hasApiKey);

  const onPresetChange = (id: LlmPreset): void => {
    setPreset(id);
    setTestResult(null);
    const next = LLM_PRESETS.find((p) => p.id === id);
    if (!next) return;
    if (next.baseUrl) setBaseUrl(next.baseUrl);
    if (next.models.length > 0) setModel(next.models[0]);
  };

  const validateDraft = (): string => {
    if (!baseUrl.trim()) return '请填写 API 地址（Base URL）';
    try {
      const u = new URL(baseUrl.trim());
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'API 地址必须以 http:// 或 https:// 开头';
    } catch {
      return 'API 地址不是合法的 URL';
    }
    if (!model.trim()) return '请填写模型名称';
    if (temperature.trim()) {
      const t = Number(temperature);
      if (!Number.isFinite(t) || t < 0 || t > 2) return '温度需为 0–2 之间的数字';
    }
    if (maxTokens.trim()) {
      const n = Number(maxTokens);
      if (!Number.isFinite(n) || n < 16 || n > 8192) return '最大输出 tokens 需为 16–8192 之间的数字';
    }
    return '';
  };

  const buildPatch = (): LlmConfigPatch => {
    const patch: LlmConfigPatch = {
      preset,
      baseUrl: baseUrl.trim(),
      model: model.trim(),
      temperature: parseOptionalNumber(temperature),
      maxTokens: parseOptionalNumber(maxTokens)
    };
    if (apiKey.trim()) patch.apiKey = apiKey.trim();
    else if (clearKey) patch.clearApiKey = true;
    return patch;
  };

  const runTest = async (): Promise<void> => {
    const problem = validateDraft();
    if (problem) {
      setError(problem);
      return;
    }
    setError('');
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.llm.test(buildPatch());
      setTestResult(res);
      if (res.ok) onToast('success', `连接成功（${res.latencyMs} ms）`);
      else onToast('error', `连接失败：${res.error ?? '未知错误'}`);
    } catch (err) {
      const msg = errText(err);
      setTestResult({ ok: false, error: msg, latencyMs: 0 });
      onToast('error', `连接失败：${msg}`);
    } finally {
      setTesting(false);
    }
  };

  const save = async (): Promise<void> => {
    const problem = validateDraft();
    if (problem) {
      setError(problem);
      return;
    }
    setError('');
    setSaving(true);
    try {
      const next = await api.llm.setConfig(buildPatch());
      onSaved(next);
      onToast('success', '大模型设置已保存');
    } catch (err) {
      setError(errText(err));
      setSaving(false);
    }
  };

  return (
    <div className="modal-mask" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="modal modal-wide ai-settings-modal" role="dialog" aria-label="AI 助手设置">
        <div className="modal-head">
          <h3>AI 助手设置</h3>
          <button type="button" className="modal-x" onClick={onCancel}>
            ×
          </button>
        </div>
        <div className="modal-body">
          <div className="opt-section">模型服务（OpenAI 兼容接口）</div>
          <div className="ai-form-grid">
            <label className="field">
              <span className="field-label">服务预设</span>
              <select className="text-input" value={preset} onChange={(e) => onPresetChange(e.target.value as LlmPreset)}>
                {LLM_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
              <span className="field-hint">{spec?.note ?? '选择预设会自动填入 API 地址与推荐模型，仍可手动修改。'}</span>
            </label>

            <label className="field">
              <span className="field-label">API 地址（Base URL）</span>
              <input
                className="text-input"
                value={baseUrl}
                onChange={(e) => {
                  setBaseUrl(e.target.value);
                  setTestResult(null);
                }}
                placeholder="https://api.deepseek.com/v1"
                spellCheck={false}
              />
              <span className="field-hint">通常以 /v1 结尾，程序会自动追加 /chat/completions；也可直接粘贴完整接口地址。</span>
            </label>

            <label className="field">
              <span className="field-label">模型名称</span>
              <input
                className="text-input"
                value={model}
                list="ai-model-options"
                onChange={(e) => {
                  setModel(e.target.value);
                  setTestResult(null);
                }}
                placeholder="deepseek-chat"
                spellCheck={false}
              />
              <datalist id="ai-model-options">
                {(spec?.models ?? []).map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
              <span className="field-hint">需与服务端可用模型一致；例如 deepseek-chat、qwen-plus、gpt-4o-mini。</span>
            </label>
          </div>

          <div className="opt-section">API Key</div>
          <div className="ai-key-row">
            <input
              className="text-input"
              type="password"
              value={apiKey}
              autoComplete="off"
              onChange={(e) => {
                setApiKey(e.target.value);
                if (e.target.value.trim()) setClearKey(false);
                setTestResult(null);
              }}
              placeholder={config.hasApiKey ? `已保存：${config.apiKeyHint}（留空则保持不变）` : '粘贴 API Key，例如 sk-…'}
            />
            {config.hasApiKey && (
              <label className="check ai-clear-key">
                <input
                  type="checkbox"
                  checked={clearKey}
                  onChange={(e) => {
                    setClearKey(e.target.checked);
                    setTestResult(null);
                  }}
                />
                清除已保存的 Key
              </label>
            )}
          </div>
          <span className="field-hint">
            {localUrl
              ? '当前为本机地址（localhost），通常不需要 API Key，可直接测试连接。'
              : keyWillExist
                ? 'API Key 仅保存在本机用户目录的 config.json，不会写入工程文件；界面只显示掩码。'
                : '尚未提供 API Key；保存后请填写 Key 再测试连接。API Key 只保存在本机 config.json。'}
          </span>

          <div className="opt-section">生成参数（可选）</div>
          <div className="ai-form-grid ai-form-grid-2">
            <label className="field">
              <span className="field-label">温度 temperature</span>
              <input
                className="text-input"
                type="number"
                min={0}
                max={2}
                step={0.1}
                value={temperature}
                onChange={(e) => setTemperature(e.target.value)}
                placeholder="留空使用模型默认"
              />
              <span className="field-hint">0–2，越大越发散；写代码建议 0.1–0.4。</span>
            </label>
            <label className="field">
              <span className="field-label">最大输出 tokens</span>
              <input
                className="text-input"
                type="number"
                min={16}
                max={8192}
                step={1}
                value={maxTokens}
                onChange={(e) => setMaxTokens(e.target.value)}
                placeholder="留空使用模型默认"
              />
              <span className="field-hint">16–8192，仅限制单次回答长度。</span>
            </label>
          </div>

          {testResult && (
            <div className={`ai-test-result ${testResult.ok ? 'ok' : 'fail'}`}>
              {testResult.ok
                ? `✓ 连接成功（${testResult.latencyMs} ms）：${testResult.reply || '模型已回复'}`
                : `✕ 连接失败（${testResult.latencyMs} ms）：${testResult.error ?? '未知错误'}`}
            </div>
          )}
          {error && <div className="form-error">{error}</div>}
        </div>
        <div className="modal-foot ai-modal-foot">
          <button type="button" className="small-btn" onClick={() => void runTest()} disabled={testing || saving}>
            {testing ? '测试中…' : '测试连接'}
          </button>
          <div className="tool-spacer" />
          <button type="button" className="small-btn" onClick={onCancel} disabled={saving}>
            取消
          </button>
          <button type="button" className="small-btn primary" onClick={() => void save()} disabled={saving}>
            {saving ? '正在保存…' : '保存'}
          </button>
        </div>
      </div>
    </div>
  );
}
