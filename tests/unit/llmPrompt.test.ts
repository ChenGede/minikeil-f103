import { describe, expect, it } from 'vitest';
import {
  MAX_DIAGNOSTICS,
  MAX_FILE_CHARS,
  MAX_HISTORY_MESSAGES,
  buildChatMessages,
  buildContextBlock,
  truncateMiddle
} from '../../src/main/core/llmPrompt';
import type { LlmChatMessage, LlmContextPayload } from '../../src/shared/types';

describe('unit: llmPrompt', () => {
  it('truncates long text from the middle', () => {
    expect(truncateMiddle('short', 100)).toBe('short');
    const long = 'A'.repeat(500) + 'B'.repeat(500);
    const cut = truncateMiddle(long, 200);
    expect(cut.length).toBeLessThan(260);
    expect(cut.startsWith('AAA')).toBe(true);
    expect(cut.endsWith('BBB')).toBe(true);
    expect(cut).toContain('已截断');
  });

  it('builds a system prompt with project, file, diagnostics and build log context', () => {
    const context: LlmContextPayload = {
      projectName: 'PasswordBox',
      device: 'STM32F103C8',
      file: { rel: 'USER/main.c', content: 'int main(void) { return 0; }' },
      diagnostics: [
        { file: 'USER/main.c', line: 12, column: 3, severity: 'error', message: 'expected ;', source: 'gcc' },
        { file: 'USER/main.c', line: 2, severity: 'note', message: 'ignored note', source: 'gcc' },
        { file: 'USER/main.c', line: 20, severity: 'warning', message: 'unused variable', source: 'gcc' }
      ],
      buildLogTail: ['line1', 'line2']
    };
    const messages = buildChatMessages({ history: [{ role: 'user', content: '帮我看看哪错了' }], context });
    expect(messages).toHaveLength(2);
    expect(messages[0].role).toBe('system');
    const sys = messages[0].content;
    expect(sys).toContain('STM32F103');
    expect(sys).toContain('PasswordBox');
    expect(sys).toContain('USER/main.c');
    expect(sys).toContain('int main(void)');
    expect(sys).toContain('USER/main.c:12:3: error: expected ;');
    expect(sys).toContain('USER/main.c:20: warning: unused variable');
    expect(sys).not.toContain('ignored note');
    expect(sys).toContain('line1');
    expect(messages[1]).toEqual({ role: 'user', content: '帮我看看哪错了' });
  });

  it('omits the context section when no context is supplied', () => {
    const messages = buildChatMessages({ history: [{ role: 'user', content: 'hi' }] });
    expect(messages[0].content).not.toContain('当前工程上下文');
    expect(buildContextBlock(undefined)).toBe('');
  });

  it('caps diagnostics and truncates long files', () => {
    const many = Array.from({ length: MAX_DIAGNOSTICS + 5 }, (_, i) => ({
      file: 'Core/Src/main.c',
      line: i + 1,
      severity: 'error' as const,
      message: `err ${i}`,
      source: 'gcc' as const
    }));
    const block = buildContextBlock({
      file: { rel: 'Core/Src/main.c', content: 'x'.repeat(MAX_FILE_CHARS * 2) },
      diagnostics: many
    });
    expect(block).toContain(`共 ${many.length} 条，显示前 ${MAX_DIAGNOSTICS} 条`);
    expect(block).toContain(`其余 ${many.length - MAX_DIAGNOSTICS} 条省略`);
    expect(block).not.toContain(`err ${MAX_DIAGNOSTICS}`);
    expect(block).toContain('已截断');
  });

  it('keeps only the last user/assistant turns and drops empty entries', () => {
    const history: LlmChatMessage[] = [];
    for (let i = 0; i < 20; i++) history.push({ role: i % 2 === 0 ? 'user' : 'assistant', content: `msg-${i}` });
    history.splice(3, 0, { role: 'user', content: '   ' });
    const messages = buildChatMessages({ history });
    const turns = messages.slice(1);
    expect(turns).toHaveLength(MAX_HISTORY_MESSAGES);
    expect(turns[0].content).toBe('msg-8');
    expect(turns[turns.length - 1].content).toBe('msg-19');
    expect(turns.some((m) => m.role === 'system')).toBe(false);
    expect(turns.every((m) => m.content.trim().length > 0)).toBe(true);
  });

  it('merges consecutive same-role turns and keeps context out of history', () => {
    const messages = buildChatMessages({
      history: [
        { role: 'user', content: '第一问' },
        { role: 'user', content: '第二问' },
        { role: 'assistant', content: '回答' },
        { role: 'user', content: '第三问' }
      ]
    });
    expect(messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
    expect(messages[1].content).toBe('第一问\n\n第二问');
  });
});
