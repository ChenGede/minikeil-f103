import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Diagnostic, LlmChatMessage, LlmContextPayload, LlmPublicConfig } from '../../../shared/types';
import { isLocalLlmUrl } from '../../../shared/llmPresets';
import type { OpenFile, ProjectState, ToastMsg } from '../types';
import { api, errText } from '../types';
import { AiSettingsDialog } from './AiSettingsDialog';

export interface AssistantPanelProps {
  open: boolean;
  onClose: () => void;
  project: ProjectState;
  activeFile: OpenFile | null;
  diagnostics: Diagnostic[];
  buildLines: string[];
  /** Incremented by the menu "AI 助手设置…" to open the settings dialog from outside. */
  settingsNonce: number;
  onInsertCode: (code: string) => void;
  onToast: (kind: ToastMsg['kind'], text: string) => void;
}

interface ChatEntry {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  pending?: boolean;
  error?: boolean;
  stopped?: boolean;
}

interface ContentPart {
  kind: 'text' | 'code';
  lang?: string;
  content: string;
}

let idSeq = 0;
function nextId(prefix: string): string {
  idSeq += 1;
  return `${prefix}-${Date.now().toString(36)}-${idSeq}`;
}

/** Split assistant markdown-ish text into plain text and ``` fenced code blocks (unclosed fences included). */
export function splitAssistantContent(text: string): ContentPart[] {
  const parts: ContentPart[] = [];
  const fence = /```([A-Za-z0-9_+#.-]*)[ \t]*\r?\n?([\s\S]*?)(?:```|$)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = fence.exec(text))) {
    if (m.index > last) parts.push({ kind: 'text', content: text.slice(last, m.index) });
    const lang = m[1] || '';
    const code = m[2].replace(/\r?\n$/, '');
    parts.push({ kind: 'code', lang, content: code });
    last = fence.lastIndex;
  }
  if (last < text.length) parts.push({ kind: 'text', content: text.slice(last) });
  const cleaned: ContentPart[] = [];
  for (const p of parts) {
    if (p.kind === 'text') {
      const t = p.content.replace(/^\n+|\n+$/g, '');
      if (t) cleaned.push({ kind: 'text', content: t });
    } else {
      cleaned.push(p);
    }
  }
  return cleaned;
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to textarea fallback */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

const QUICK_PROMPTS: { label: string; prompt: string; needsFile?: boolean }[] = [
  { label: '解释当前文件', prompt: '请解释当前打开的源文件的主要功能、关键流程和需要注意的地方。', needsFile: true },
  { label: '排查潜在问题', prompt: '请检查当前打开的源文件是否存在潜在 bug、未初始化变量、阻塞延时或中断安全问题，并给出修改建议。', needsFile: true },
  { label: '分析构建错误', prompt: '请根据上下文中的构建输出和诊断信息，分析报错原因并给出具体修复步骤。' }
];

function buildContextPayload(
  project: ProjectState,
  file: OpenFile | null,
  diagnostics: Diagnostic[],
  buildLines: string[]
): LlmContextPayload {
  const payload: LlmContextPayload = { projectName: project.data.name, device: project.data.device };
  if (file) payload.file = { rel: file.rel, content: file.content };
  const diags = diagnostics.filter((d) => d.severity === 'error' || d.severity === 'warning').slice(0, 20);
  if (diags.length > 0) {
    payload.diagnostics = diags;
    const tail = buildLines.slice(-60);
    if (tail.length > 0) payload.buildLogTail = tail;
  }
  return payload;
}

function CodeBlock(props: { lang?: string; code: string; onInsert: (code: string) => void; onToast: (kind: ToastMsg['kind'], text: string) => void }): React.JSX.Element {
  const { lang, code, onInsert, onToast } = props;
  const copy = async (): Promise<void> => {
    const ok = await copyToClipboard(code);
    onToast(ok ? 'success' : 'error', ok ? '代码已复制到剪贴板' : '复制失败，请手动选择文本复制');
  };
  return (
    <div className="ai-code">
      <div className="ai-code-head">
        <span className="ai-code-lang">{lang || 'code'}</span>
        <span className="ai-code-actions">
          <button type="button" className="ai-code-btn" title="插入到当前编辑器光标处" onClick={() => onInsert(code)}>
            插入编辑器
          </button>
          <button type="button" className="ai-code-btn" onClick={() => void copy()}>
            复制
          </button>
        </span>
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function AssistantPanel(props: AssistantPanelProps): React.JSX.Element {
  const { open, onClose, project, activeFile, diagnostics, buildLines, settingsNonce, onInsertCode, onToast } = props;

  const [config, setConfig] = useState<LlmPublicConfig | null>(null);
  const [messages, setMessages] = useState<ChatEntry[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [includeContext, setIncludeContext] = useState<boolean>(() => localStorage.getItem('mk:aiContext') !== '0');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsVersion, setSettingsVersion] = useState(0);

  const chatRef = useRef<HTMLDivElement>(null);
  const streamIdRef = useRef<string | null>(null);
  const streamTextRef = useRef('');
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const messagesRef = useRef<ChatEntry[]>([]);
  messagesRef.current = messages;
  const prevNonceRef = useRef(settingsNonce);

  const refreshConfig = useCallback(async (): Promise<void> => {
    try {
      setConfig(await api.llm.getConfig());
    } catch {
      /* keep previous config; chat will report errors */
    }
  }, []);

  useEffect(() => {
    void refreshConfig();
  }, [refreshConfig]);

  useEffect(() => {
    if (settingsNonce !== prevNonceRef.current) {
      prevNonceRef.current = settingsNonce;
      setSettingsOpen(true);
    }
  }, [settingsNonce]);

  // Streamed answer chunks from the main process.
  useEffect(() => {
    const off = api.onEvent((evt) => {
      if (evt.type !== 'llm-delta') return;
      if (evt.id !== streamIdRef.current) return;
      streamTextRef.current += evt.text;
      const text = streamTextRef.current;
      setMessages((prev) => prev.map((m) => (m.id === evt.id ? { ...m, content: text } : m)));
    });
    return () => off();
  }, []);

  // Keep the newest message in view.
  useEffect(() => {
    const el = chatRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, open]);

  const needsKey = config ? !config.hasApiKey && !isLocalLlmUrl(config.baseUrl) : false;

  const send = useCallback(
    async (preset?: string): Promise<void> => {
      const text = (preset ?? input).trim();
      if (!text || busy) return;
      if (!config || (!config.hasApiKey && !isLocalLlmUrl(config.baseUrl))) {
        setSettingsOpen(true);
        onToast('info', '请先配置大模型 API Key');
        return;
      }
      const userMsg: ChatEntry = { id: nextId('u'), role: 'user', content: text };
      const reqId = nextId('a');
      const placeholder: ChatEntry = { id: reqId, role: 'assistant', content: '', pending: true };
      const history: LlmChatMessage[] = [
        ...messagesRef.current
          .filter((m) => !m.pending && !m.error && m.content.trim().length > 0)
          .map((m) => ({ role: m.role, content: m.content })),
        { role: 'user', content: text }
      ];
      setMessages((prev) => [...prev, userMsg, placeholder]);
      setInput('');
      setBusy(true);
      streamIdRef.current = reqId;
      streamTextRef.current = '';
      const context = includeContext ? buildContextPayload(project, activeFile, diagnostics, buildLines) : undefined;
      try {
        const res = await api.llm.chat({ id: reqId, messages: history, context });
        if (res.ok) {
          const finalText = res.content ?? streamTextRef.current;
          setMessages((prev) => prev.map((m) => (m.id === reqId ? { ...m, content: finalText, pending: false } : m)));
        } else if (res.errorCode === 'E_LLM_CANCELLED') {
          setMessages((prev) => prev.map((m) => (m.id === reqId ? { ...m, content: m.content || streamTextRef.current, pending: false, stopped: true } : m)));
        } else {
          const errTextMsg = res.error ?? '请求失败';
          setMessages((prev) =>
            prev.map((m) =>
              m.id === reqId
                ? { ...m, pending: false, error: true, content: m.content ? `${m.content}\n\n［请求出错］${errTextMsg}` : errTextMsg }
                : m
            )
          );
          onToast('error', `大模型请求失败：${errTextMsg}`);
        }
      } catch (err) {
        const msg = errText(err);
        setMessages((prev) => prev.map((m) => (m.id === reqId ? { ...m, pending: false, error: true, content: msg } : m)));
        onToast('error', `大模型请求失败：${msg}`);
      } finally {
        if (streamIdRef.current === reqId) streamIdRef.current = null;
        setBusy(false);
      }
    },
    [activeFile, buildLines, busy, config, diagnostics, includeContext, input, onToast, project]
  );

  const stop = useCallback(async (): Promise<void> => {
    try {
      await api.llm.cancel();
    } catch {
      /* ignore */
    }
  }, []);

  const clearChat = useCallback(async (): Promise<void> => {
    if (busy) await stop();
    setMessages([]);
  }, [busy, stop]);

  const toggleContext = (checked: boolean): void => {
    setIncludeContext(checked);
    localStorage.setItem('mk:aiContext', checked ? '1' : '0');
  };

  const contextLabel = includeContext ? `已附带：${activeFile ? activeFile.rel : `${project.data.name}（未打开文件）`}` : '不携带工程上下文';
  const modelLabel = config?.model || '未配置';

  return (
    <>
      <aside className={`assistant-panel${open ? '' : ' hidden'}`} aria-label="AI 助手">
        <div className="assistant-head">
          <div className="assistant-title">
            <span className="assistant-spark">✦</span>
            <span>AI 助手</span>
            <span className="assistant-model" title={config?.baseUrl ?? ''}>
              {modelLabel}
            </span>
          </div>
          <div className="assistant-head-actions">
            <button type="button" className="mini-btn" title="大模型设置（API 地址 / 模型 / Key）" onClick={() => setSettingsOpen(true)}>
              ⚙
            </button>
            <button type="button" className="mini-btn" title="清空对话" disabled={busy || messages.length === 0} onClick={() => void clearChat()}>
              ⌫
            </button>
            <button type="button" className="mini-btn" title="关闭 AI 助手" onClick={onClose}>
              ×
            </button>
          </div>
        </div>

        {needsKey && (
          <div className="assistant-notice">
            <span>尚未配置大模型 API Key，无法发起对话。</span>
            <button type="button" className="link-btn" onClick={() => setSettingsOpen(true)}>
              配置模型…
            </button>
          </div>
        )}

        <div className="assistant-chat" ref={chatRef}>
          {messages.length === 0 ? (
            <div className="assistant-empty">
              <div className="assistant-empty-icon">✦</div>
              <div className="assistant-empty-title">STM32F103 开发助手</div>
              <div className="assistant-empty-sub">
                可以问我外设寄存器、标准库用法、引脚配置或编译报错原因。开启“携带上下文”后会附带当前工程、打开的源文件（最多约 8000 字符）以及构建诊断。
              </div>
              <div className="assistant-empty-tip">示例：“用标准库写一段 PB12 低电平触发有源蜂鸣器嘀嘀嘀响的代码”</div>
            </div>
          ) : (
            messages.map((m) => (
              <div key={m.id} className={`ai-msg ${m.role}${m.error ? ' error' : ''}`}>
                <div className="ai-msg-role">
                  {m.role === 'user' ? '我' : 'AI 助手'}
                  {m.stopped ? ' · 已停止' : ''}
                </div>
                {m.role === 'user' ? (
                  <div className="ai-msg-body ai-user-text">{m.content}</div>
                ) : (
                  <div className="ai-msg-body">
                    {m.pending && !m.content ? (
                      <div className="ai-thinking">
                        <span className="ai-dot" />
                        <span className="ai-dot" />
                        <span className="ai-dot" />
                        正在思考…
                      </div>
                    ) : (
                      <>
                        {splitAssistantContent(m.content).map((p, i) =>
                          p.kind === 'code' ? (
                            <CodeBlock key={i} lang={p.lang} code={p.content} onInsert={onInsertCode} onToast={onToast} />
                          ) : (
                            <div key={i} className="ai-text">
                              {p.content}
                            </div>
                          )
                        )}
                        {m.pending && <span className="ai-cursor" />}
                        {m.stopped && <div className="ai-stopped">已停止生成</div>}
                      </>
                    )}
                  </div>
                )}
              </div>
            ))
          )}
        </div>

        <div className="assistant-quick">
          {QUICK_PROMPTS.map((q) => (
            <button
              key={q.label}
              type="button"
              className="ai-quick-btn"
              disabled={busy || (q.needsFile && !activeFile)}
              title={q.needsFile && !activeFile ? '请先在编辑器中打开一个源文件' : q.prompt}
              onClick={() => void send(q.prompt)}
            >
              {q.label}
            </button>
          ))}
        </div>

        <div className="assistant-compose">
          <textarea
            ref={inputRef}
            className="assistant-input"
            value={input}
            rows={3}
            placeholder={needsKey ? '请先点击右上角 ⚙ 配置大模型 API Key…' : '输入问题，Enter 发送，Shift+Enter 换行…'}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
          />
          <div className="assistant-compose-bar">
            <label className="assistant-ctx" title={contextLabel}>
              <input type="checkbox" checked={includeContext} onChange={(e) => toggleContext(e.target.checked)} />
              <span className="assistant-ctx-text">{contextLabel}</span>
            </label>
            {busy ? (
              <button type="button" className="small-btn danger" onClick={() => void stop()}>
                停止
              </button>
            ) : (
              <button type="button" className="small-btn primary" disabled={!input.trim()} onClick={() => void send()}>
                发送
              </button>
            )}
          </div>
        </div>
      </aside>

      {settingsOpen && config && (
        <AiSettingsDialog
          key={settingsVersion}
          config={config}
          onCancel={() => setSettingsOpen(false)}
          onSaved={(next) => {
            setConfig(next);
            setSettingsOpen(false);
            setSettingsVersion((v) => v + 1);
          }}
          onToast={onToast}
        />
      )}
    </>
  );
}
