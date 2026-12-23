import type { LlmChatMessage, LlmContextPayload } from '../../shared/types';
import type { LlmRequestMessage } from './llmClient';

export const MAX_HISTORY_MESSAGES = 12;
export const MAX_MESSAGE_CHARS = 12_000;
export const MAX_FILE_CHARS = 8_000;
export const MAX_LOG_CHARS = 2_400;
export const MAX_DIAGNOSTICS = 15;

const SYSTEM_PROMPT = `你是 MiniKeil-F103 内置的 STM32F103 嵌入式开发助手，精通 C 语言、STM32F10x 标准外设库（StdPeriph V3.5.0）、CMSIS 与寄存器级开发。
回答要求：
1. 使用简体中文，先给结论，再给必要的解释，避免空话。
2. 需要代码时给出完整、可直接编译的 C 代码片段，放在 \`\`\`c 代码块中；优先沿用工程当前的库风格（标准库或寄存器）。
3. 涉及引脚或外设时注意 STM32F103 的实际限制（例如 PA13/PA14 默认 SWD、PC13 驱动能力弱、PB3/PB4/PA15 默认 JTAG）。
4. 构建或语法报错时，指出出错文件与行号、原因和修改方法。
5. 不确定或信息不足时直接说明，不要编造寄存器、函数或 API。`;

/** Truncate long text from the middle, keeping enough head and tail to stay useful. */
export function truncateMiddle(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const headLen = Math.floor(maxChars * 0.65);
  const tailLen = Math.max(0, maxChars - headLen - 48);
  const omitted = text.length - headLen - tailLen;
  return `${text.slice(0, headLen)}\n/* …（已截断 ${omitted} 个字符）… */\n${text.slice(text.length - tailLen)}`;
}

/** Build the context appendix included in the system message. */
export function buildContextBlock(context: LlmContextPayload | undefined): string {
  if (!context) return '';
  const blocks: string[] = [];
  if (context.projectName || context.device) {
    blocks.push(`工程：${context.projectName ?? '未命名'}（目标芯片 ${context.device ?? '未知'}）`);
  }
  if (context.file && context.file.rel) {
    const content = truncateMiddle(context.file.content ?? '', MAX_FILE_CHARS);
    blocks.push(`当前打开的文件：${context.file.rel}\n\`\`\`c\n${content}\n\`\`\``);
  }
  const diags = (context.diagnostics ?? []).filter((d) => d.severity === 'error' || d.severity === 'warning');
  if (diags.length > 0) {
    const lines = diags
      .slice(0, MAX_DIAGNOSTICS)
      .map((d) => `${d.file || '?'}:${d.line || '?'}${d.column ? `:${d.column}` : ''}: ${d.severity}: ${d.message}`);
    const extra = diags.length > MAX_DIAGNOSTICS ? `\n… 其余 ${diags.length - MAX_DIAGNOSTICS} 条省略` : '';
    blocks.push(`当前构建/诊断信息（共 ${diags.length} 条，显示前 ${Math.min(MAX_DIAGNOSTICS, diags.length)} 条）：\n${lines.join('\n')}${extra}`);
  }
  const logTail = (context.buildLogTail ?? []).join('\n').trim();
  if (logTail) {
    const clipped = logTail.length > MAX_LOG_CHARS ? `…\n${logTail.slice(logTail.length - MAX_LOG_CHARS)}` : logTail;
    blocks.push(`最近构建输出（末尾）：\n\`\`\`\n${clipped}\n\`\`\``);
  }
  return blocks.length > 0 ? `\n\n【当前工程上下文】\n${blocks.join('\n\n')}` : '';
}

/**
 * Turn chat history + optional project context into OpenAI-style messages.
 * Keeps only the last MAX_HISTORY_MESSAGES user/assistant turns and drops empty entries.
 */
export function buildChatMessages(input: { history: LlmChatMessage[]; context?: LlmContextPayload }): LlmRequestMessage[] {
  const system = `${SYSTEM_PROMPT}${buildContextBlock(input.context)}`;
  const cleaned: LlmRequestMessage[] = (input.history ?? [])
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim().length > 0)
    .slice(-MAX_HISTORY_MESSAGES)
    .map((m) => ({
      role: m.role,
      content: m.content.length > MAX_MESSAGE_CHARS ? truncateMiddle(m.content, MAX_MESSAGE_CHARS) : m.content.trim()
    }));
  // Merge consecutive same-role turns (e.g. after a failed/stopped reply is dropped)
  // because some OpenAI-compatible providers expect alternating user/assistant messages.
  const history: LlmRequestMessage[] = [];
  for (const m of cleaned) {
    const prev = history[history.length - 1];
    if (prev && prev.role === m.role) prev.content = `${prev.content}\n\n${m.content}`;
    else history.push({ ...m });
  }
  return [{ role: 'system', content: system }, ...history];
}
