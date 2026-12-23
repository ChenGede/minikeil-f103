import { useEffect, useRef } from 'react';
import type { Diagnostic } from '../../../shared/types';
import type { JumpTarget, OpenFile } from '../types';
import { editorTheme, monaco } from '../monaco/setup';
import { registerCCompletion } from '../monaco/cCompletion';

export interface MonacoEditorProps {
  files: OpenFile[];
  activeRel: string | null;
  diagnostics: Diagnostic[];
  /** Real-time GCC syntax diagnostics for the unsaved buffer (shown while typing). */
  liveDiagnostics: Diagnostic[];
  jump: JumpTarget | null;
  /** Code requested by the AI assistant: inserted at the cursor (or replaces the selection). */
  insert?: { text: string; nonce: number } | null;
  onInsertConsumed?: () => void;
  onChange: (rel: string, value: string) => void;
  onSave: () => void;
}

function uriFor(rel: string): monaco.Uri {
  return monaco.Uri.from({ scheme: 'minikeil', path: `/${rel}` });
}

export function MonacoEditor(props: MonacoEditorProps): React.JSX.Element {
  const { files, activeRel, diagnostics, liveDiagnostics, jump, insert, onInsertConsumed, onChange, onSave } = props;
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const modelsRef = useRef<Map<string, monaco.editor.ITextModel>>(new Map());
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const onInsertConsumedRef = useRef(onInsertConsumed);
  const activeRef = useRef(activeRel);
  onChangeRef.current = onChange;
  onSaveRef.current = onSave;
  onInsertConsumedRef.current = onInsertConsumed;
  activeRef.current = activeRel;

  // Create the editor once.
  useEffect(() => {
    if (!hostRef.current) return;
    monaco.editor.setTheme(editorTheme);
    registerCCompletion();
    const editor = monaco.editor.create(hostRef.current, {
      value: '',
      language: 'plaintext',
      theme: editorTheme,
      automaticLayout: true,
      fontSize: 14,
      lineHeight: 21,
      fontFamily: 'Consolas, "Cascadia Mono", "Courier New", monospace',
      tabSize: 4,
      insertSpaces: true,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      renderWhitespace: 'selection',
      smoothScrolling: true,
      cursorBlinking: 'smooth',
      fixedOverflowWidgets: true,
      quickSuggestions: { other: true, comments: false, strings: false },
      quickSuggestionsDelay: 120,
      suggestOnTriggerCharacters: true,
      wordBasedSuggestions: 'currentDocument',
      acceptSuggestionOnEnter: 'on',
      tabCompletion: 'on',
      snippetSuggestions: 'inline',
      suggest: { showSnippets: true, showKeywords: true, showFunctions: true, showVariables: true, showStructs: true }
    });
    editorRef.current = editor;

    const sub = editor.onDidChangeModelContent(() => {
      const model = editor.getModel();
      if (!model) return;
      const rel = model.uri.path.replace(/^\//, '');
      if (rel && activeRef.current === rel) onChangeRef.current(rel, model.getValue());
    });
    const saveCmd = editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => onSaveRef.current());

    return () => {
      sub.dispose();
      void saveCmd;
      editor.dispose();
      editorRef.current = null;
      for (const m of modelsRef.current.values()) m.dispose();
      modelsRef.current.clear();
    };
  }, []);

  // Keep Monaco models in sync with the open file buffers.
  useEffect(() => {
    const models = modelsRef.current;
    const openRels = new Set(files.map((f) => f.rel));
    for (const rel of [...models.keys()]) {
      if (!openRels.has(rel)) {
        models.get(rel)?.dispose();
        models.delete(rel);
      }
    }
    for (const f of files) {
      let model = models.get(f.rel);
      if (!model) {
        model = monaco.editor.createModel(f.content, f.language, uriFor(f.rel));
        models.set(f.rel, model);
      } else {
        if (model.getLanguageId() !== f.language) monaco.editor.setModelLanguage(model, f.language);
        if (model.getValue() !== f.content) model.setValue(f.content);
      }
    }
    // Show the active model.
    const editor = editorRef.current;
    if (editor) {
      const model = activeRel ? models.get(activeRel) ?? null : null;
      if (editor.getModel() !== model) editor.setModel(model);
    }
  }, [files, activeRel]);

  // Push compiler diagnostics as Monaco markers.
  useEffect(() => {
    for (const [rel, model] of modelsRef.current) {
      const markers = diagnostics
        .filter((d) => d.file === rel && d.line > 0)
        .map((d) => ({
          severity: d.severity === 'error' ? monaco.MarkerSeverity.Error : d.severity === 'warning' ? monaco.MarkerSeverity.Warning : monaco.MarkerSeverity.Info,
          startLineNumber: d.line,
          startColumn: Math.max(1, d.column ?? 1),
          endLineNumber: d.line,
          endColumn: Math.max(2, (d.column ?? 1) + 1),
          message: d.message,
          source: d.source
        }));
      monaco.editor.setModelMarkers(model, 'minikeil', markers);
    }
  }, [diagnostics, files]);

  // Live (GCC -fsyntax-only) diagnostics while typing, kept separate from build markers.
  useEffect(() => {
    for (const [rel, model] of modelsRef.current) {
      const markers = liveDiagnostics
        .filter((d) => d.file === rel && d.line > 0)
        .map((d) => ({
          severity: d.severity === 'error' ? monaco.MarkerSeverity.Error : d.severity === 'warning' ? monaco.MarkerSeverity.Warning : monaco.MarkerSeverity.Info,
          startLineNumber: d.line,
          startColumn: Math.max(1, d.column ?? 1),
          endLineNumber: d.line,
          endColumn: Math.max(2, (d.column ?? 1) + 1),
          message: d.message,
          source: 'gcc 实时检查'
        }));
      monaco.editor.setModelMarkers(model, 'minikeil-live', markers);
    }
  }, [liveDiagnostics, files]);

  // Jump to a diagnostic.
  useEffect(() => {
    if (!jump) return;
    const editor = editorRef.current;
    if (!editor) return;
    if (jump.rel !== activeRef.current) return;
    if (!activeRef.current) return;
    const model = modelsRef.current.get(jump.rel);
    if (!model) return;
    const line = Math.min(Math.max(1, jump.line), model.getLineCount());
    const col = Math.max(1, jump.column ?? 1);
    editor.setPosition({ lineNumber: line, column: col });
    editor.revealLineInCenter(line);
    editor.focus();
  }, [jump, activeRel]);

  // Insert code generated by the AI assistant at the cursor (or replace the selection).
  useEffect(() => {
    if (!insert) return;
    const editor = editorRef.current;
    if (!editor) return;
    const model = editor.getModel();
    if (!model) return;
    const selection = editor.getSelection();
    if (selection && !selection.isEmpty()) {
      editor.executeEdits('ai-insert', [{ range: selection, text: insert.text, forceMoveMarkers: true }]);
    } else {
      const pos = selection?.getStartPosition() ?? { lineNumber: 1, column: 1 };
      editor.executeEdits('ai-insert', [{ range: new monaco.Range(pos.lineNumber, pos.column, pos.lineNumber, pos.column), text: insert.text, forceMoveMarkers: true }]);
    }
    editor.pushUndoStop();
    const end = editor.getPosition();
    if (end) editor.revealPositionInCenterIfOutsideViewport(end);
    editor.focus();
    onInsertConsumedRef.current?.();
  }, [insert]);

  return <div className="editor-host" ref={hostRef} />;
}
