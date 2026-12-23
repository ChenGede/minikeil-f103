import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import * as monaco from 'monaco-editor';

// Only the core editor worker is needed: C syntax highlighting uses the
// built-in Monarch tokenizer (no language service worker).
(self as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = {
  getWorker(): Worker {
    return new EditorWorker();
  }
};

export const editorTheme = 'minikeil-light';

monaco.editor.defineTheme(editorTheme, {
  base: 'vs',
  inherit: true,
  rules: [
    { token: 'comment', foreground: '3f8f3f', fontStyle: 'italic' },
    { token: 'keyword', foreground: '0000c0', fontStyle: 'bold' },
    { token: 'number', foreground: 'c05000' },
    { token: 'string', foreground: 'a31515' },
    { token: 'predefined', foreground: '7f3fbf' }
  ],
  colors: {
    'editor.background': '#ffffff',
    'editor.lineHighlightBackground': '#f0f5ff',
    'editorLineNumber.foreground': '#9aa3ad',
    'editorGutter.background': '#f6f7f9'
  }
});

export function languageOf(rel: string): string {
  const lower = rel.toLowerCase();
  if (/\.(c|h)$/.test(lower)) return 'c';
  if (/\.(cpp|cc|cxx|hpp)$/.test(lower)) return 'cpp';
  return 'plaintext';
}

export { monaco };
