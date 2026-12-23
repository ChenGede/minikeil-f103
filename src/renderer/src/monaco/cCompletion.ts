import type { CSymbol } from '../../../shared/types';
import { monaco } from './setup';

/**
 * C/C++ completion for the editor:
 *  - project symbols parsed from the headers (functions, macros, typedefs, enums, extern variables)
 *  - C keywords, common stdint/stddef names and a handful of snippets
 * Microsoft's Monaco C tokenizer has no language service, so this provider is the
 * "intellisense" layer; the real compiler (GCC) supplies live diagnostics separately.
 */

let projectSymbols: CSymbol[] = [];

export function setCompletionSymbols(list: CSymbol[]): void {
  projectSymbols = Array.isArray(list) ? list : [];
}

type ItemSeed = Omit<monaco.languages.CompletionItem, 'range'>;

const C_KEYWORDS = [
  'auto', 'break', 'case', 'const', 'continue', 'default', 'do', 'else', 'enum', 'extern', 'for', 'goto', 'if',
  'inline', 'register', 'restrict', 'return', 'sizeof', 'static', 'struct', 'switch', 'typedef', 'union', 'volatile',
  'while', 'unsigned', 'signed', 'void', 'char', 'short', 'int', 'long', 'float', 'double', '_Bool'
];

const BUILTIN_TYPES = [
  'uint8_t', 'uint16_t', 'uint32_t', 'uint64_t', 'int8_t', 'int16_t', 'int32_t', 'int64_t', 'size_t', 'bool',
  'true', 'false', 'NULL'
];

const SNIPPETS: { label: string; detail: string; insert: string }[] = [
  { label: 'for', detail: 'for 循环', insert: 'for (${1:i} = 0; ${1:i} < ${2:count}; ${1:i}++) {\n\t$0\n}' },
  { label: 'while', detail: 'while 循环', insert: 'while (${1:condition}) {\n\t$0\n}' },
  { label: 'if', detail: 'if 语句', insert: 'if (${1:condition}) {\n\t$0\n}' },
  { label: 'else if', detail: 'else if 分支', insert: 'else if (${1:condition}) {\n\t$0\n}' },
  { label: 'else', detail: 'else 分支', insert: 'else {\n\t$0\n}' },
  { label: 'switch', detail: 'switch 分支', insert: 'switch (${1:value}) {\n\tcase ${2:0}:\n\t\t$0\n\t\tbreak;\n\tdefault:\n\t\tbreak;\n}' },
  { label: 'do', detail: 'do-while 循环', insert: 'do {\n\t$0\n} while (${1:condition});' },
  { label: 'include', detail: '#include 头文件', insert: '#include "${1:header.h}"' },
  { label: 'header-guard', detail: '头文件防重复包含宏', insert: '#ifndef ${1:__FILE_H}\n#define ${1:__FILE_H}\n\n$0\n\n#endif' },
  { label: 'main', detail: 'main 函数框架', insert: 'int main(void)\n{\n\t$0\n\n\tfor (;;) {\n\t}\n}' }
];

const KIND_MAP: Record<CSymbol['kind'], monaco.languages.CompletionItemKind> = {
  function: monaco.languages.CompletionItemKind.Function,
  macro: monaco.languages.CompletionItemKind.Constant,
  type: monaco.languages.CompletionItemKind.Struct,
  struct: monaco.languages.CompletionItemKind.Struct,
  enum: monaco.languages.CompletionItemKind.Enum,
  enumerator: monaco.languages.CompletionItemKind.EnumMember,
  variable: monaco.languages.CompletionItemKind.Variable
};

const SORT_PREFIX: Record<CSymbol['kind'], string> = {
  function: '0',
  type: '0',
  struct: '0',
  enum: '0',
  enumerator: '1',
  macro: '2',
  variable: '2'
};

const KIND_LABEL: Record<CSymbol['kind'], string> = {
  function: '函数',
  macro: '宏',
  type: '类型',
  struct: '结构体',
  enum: '枚举',
  enumerator: '枚举值',
  variable: '变量'
};

function symbolSeed(sym: CSymbol): ItemSeed {
  const isSnippet = !!sym.insertText && sym.insertText.includes('${');
  const doc = sym.signature ? `${sym.signature}\n来自工程头文件` : `${KIND_LABEL[sym.kind]} ${sym.name}`;
  return {
    label: sym.name,
    kind: KIND_MAP[sym.kind],
    detail: sym.signature ?? KIND_LABEL[sym.kind],
    documentation: doc,
    insertText: sym.insertText ?? sym.name,
    insertTextRules: isSnippet ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
    sortText: `${SORT_PREFIX[sym.kind]}${sym.name}`,
    filterText: sym.name
  };
}

function staticSeeds(): ItemSeed[] {
  const seeds: ItemSeed[] = [];
  for (const name of BUILTIN_TYPES) {
    seeds.push({
      label: name,
      kind: monaco.languages.CompletionItemKind.TypeParameter,
      detail: 'C 标准类型/常量',
      insertText: name,
      sortText: `3${name}`
    });
  }
  for (const name of C_KEYWORDS) {
    // Keywords that also have a snippet (for/while/if/else/switch/do) are offered once, as a snippet.
    if (SNIPPETS.some((s) => s.label === name || s.label.startsWith(`${name} `))) continue;
    seeds.push({
      label: name,
      kind: monaco.languages.CompletionItemKind.Keyword,
      detail: 'C 关键字',
      insertText: name,
      sortText: `4${name}`
    });
  }
  for (const s of SNIPPETS) {
    seeds.push({
      label: s.label,
      kind: monaco.languages.CompletionItemKind.Snippet,
      detail: s.detail,
      documentation: s.detail,
      insertText: s.insert,
      insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
      sortText: `5${s.label}`,
      filterText: s.label
    });
  }
  return seeds;
}

const STATIC_SEEDS: ItemSeed[] = staticSeeds();

function item(seed: ItemSeed, range: monaco.IRange): monaco.languages.CompletionItem {
  return { ...seed, range };
}

export function completionSeeds(): ItemSeed[] {
  const symbolSeeds = projectSymbols.map(symbolSeed);
  const names = new Set(projectSymbols.map((s) => s.name));
  return [
    ...symbolSeeds,
    ...STATIC_SEEDS.filter((s) => {
      if (s.kind === monaco.languages.CompletionItemKind.Snippet) return true;
      const label = typeof s.label === 'string' ? s.label : s.label.label;
      return !names.has(label);
    })
  ];
}

export function registerCCompletion(): void {
  const provider: monaco.languages.CompletionItemProvider = {
    provideCompletionItems(model, position) {
      const word = model.getWordUntilPosition(position);
      const range: monaco.IRange = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn
      };
      const linePrefix = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
      const inComment = /\/\*[\s\S]*$/.test(model.getValueInRange({ startLineNumber: 1, startColumn: 1, endLineNumber: position.lineNumber, endColumn: position.column })) && !/\*\//.test(linePrefix);
      const seeds = completionSeeds();
      return {
        suggestions: seeds
          .filter((s) => !(inComment && s.kind !== monaco.languages.CompletionItemKind.Snippet))
          .map((s) => item(s, range))
      };
    }
  };
  monaco.languages.registerCompletionItemProvider('c', provider);
  monaco.languages.registerCompletionItemProvider('cpp', provider);
}
