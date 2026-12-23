import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { CSymbol, ProjectFile } from '../../shared/types';

/**
 * Lightweight C header symbol scanner for editor completion.
 *
 * It intentionally does not try to be a full C parser: it extracts the things
 * that make completion useful in embedded projects — function prototypes
 * (including `static inline` definitions), `#define` macros (object-like and
 * function-like), typedef names, struct/enum tags, enum constants and `extern`
 * variables. The real type checking is done by GCC in syntaxLint.ts.
 */

const C_KEYWORDS = new Set([
  'auto', 'break', 'case', 'char', 'const', 'continue', 'default', 'do', 'double', 'else', 'enum', 'extern', 'float',
  'for', 'goto', 'if', 'inline', 'int', 'long', 'register', 'restrict', 'return', 'short', 'signed', 'sizeof', 'static',
  'struct', 'switch', 'typedef', 'union', 'unsigned', 'void', 'volatile', 'while', '_Bool', '_Complex', '_Imaginary',
  '__asm', '__asm__', 'asm', '__inline', '__inline__', '__attribute__', '__attribute', '__extension__', '__typeof__',
  'typeof', 'defined', '__cplusplus'
]);

const CONTROL_WORDS = new Set(['if', 'else', 'for', 'while', 'do', 'switch', 'case', 'default', 'return', 'goto', 'sizeof']);

const MAX_FILES = 900;
const MAX_FILE_BYTES = 1024 * 1024;
const SKIP_DIRS = new Set(['build', 'out', 'node_modules', '.git', '.minikeil', '.vscode', 'obj', 'dist', '.workbuddy']);

type Token = string;

function stripComments(text: string): string {
  let out = '';
  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) {
        if (text[i] === '\n') out += '\n';
        i++;
      }
      i += 2;
      out += ' ';
    } else if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && text[i] !== '\n') i++;
    } else if (ch === '"' || ch === "'") {
      const quote = ch;
      out += ch;
      i++;
      while (i < n) {
        const c = text[i];
        if (c === '\\' && i + 1 < n) {
          out += c + text[i + 1];
          i += 2;
          continue;
        }
        if (c === quote) {
          out += c;
          i++;
          break;
        }
        if (c === '\n') break;
        out += c;
        i++;
      }
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

function tokenize(code: string): Token[] {
  const toks: Token[] = [];
  const re = /[A-Za-z_]\w*|0[xX][0-9a-fA-F]+|0[bB][01]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?[uUlLfF]*|\.\.\.|->|\+\+|--|<<=|>>=|<<|>>|<=|>=|==|!=|&&|\|\||##|[{}()\[\];,.:?~!%^&*+\-=/<>|]|\S/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code)) !== null) toks.push(m[0]);
  return toks;
}

function isIdent(tok: string | undefined): tok is string {
  return !!tok && /^[A-Za-z_]\w*$/.test(tok);
}

function isKeyword(tok: string): boolean {
  return C_KEYWORDS.has(tok) || CONTROL_WORDS.has(tok);
}

function short(text: string, max = 110): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

function findMatching(text: string, openIdx: number, open: string, close: string): number {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    if (text[i] === open) depth++;
    else if (text[i] === close) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitTopLevel(text: string, sep = ','): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of text) {
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
    if (ch === sep && depth === 0) {
      parts.push(cur);
      cur = '';
    } else cur += ch;
  }
  parts.push(cur);
  return parts.map((p) => p.trim()).filter(Boolean);
}

function splitTokenParams(toks: Token[]): Token[][] {
  const parts: Token[][] = [];
  let depth = 0;
  let cur: Token[] = [];
  for (const t of toks) {
    if (t === '(' || t === '[' || t === '{') depth++;
    else if (t === ')' || t === ']' || t === '}') depth = Math.max(0, depth - 1);
    if (t === ',' && depth === 0) {
      if (cur.length) parts.push(cur);
      cur = [];
    } else cur.push(t);
  }
  if (cur.length) parts.push(cur);
  return parts;
}

function formatTokens(toks: Token[]): string {
  let out = '';
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    const prev = toks[i - 1];
    const noSpaceBefore = [',', ')', ']', ';', '(', '['].includes(t);
    const noSpaceAfterPrev = prev === '(' || prev === '[' || prev === '*' || prev === '->' || prev === '.';
    if (i > 0 && !noSpaceBefore && !noSpaceAfterPrev) out += ' ';
    if (t === '*' && i > 0 && (isIdent(prev) || prev === ')') && !noSpaceAfterPrev) out += ' ';
    out += t;
  }
  return out.replace(/\s+/g, ' ').trim();
}

function isGuardLike(name: string, value: string): boolean {
  if (value !== '') return false;
  return /_H_?$/.test(name) || /_HPP_?$/.test(name) || name === '__cplusplus' || /^__[A-Z0-9_]+__$/.test(name);
}

function paramPlaceholder(name: string, fallback: string): string {
  return isIdent(name) && !isKeyword(name) ? name : fallback;
}

/** Build an insert snippet for a function-like declaration from its parameter token groups. */
function buildParamSnippet(groups: Token[][]): { insert: string; display: string } {
  if (groups.length === 0) return { insert: '', display: '' };
  if (groups.length === 1 && groups[0].length === 1 && groups[0][0] === 'void') return { insert: '', display: 'void' };
  const placeholders: string[] = [];
  const displays: string[] = [];
  groups.forEach((g, idx) => {
    const text = formatTokens(g);
    displays.push(text);
    if (g.length === 1 && g[0] === '...') {
      placeholders.push(`\${${idx + 1}:...}`);
      return;
    }
    // Parameter name is the last identifier token (ignoring trailing [] and ...).
    let name = '';
    for (let k = g.length - 1; k >= 0; k--) {
      if (isIdent(g[k]) && !isKeyword(g[k])) {
        name = g[k];
        break;
      }
    }
    placeholders.push(`\${${idx + 1}:${paramPlaceholder(name, '')}}`);
  });
  return { insert: placeholders.join(', '), display: displays.join(', ') };
}

function parseMacros(noComments: string): CSymbol[] {
  const out: CSymbol[] = [];
  const joined = noComments.replace(/\\\r?\n/g, ' ');
  for (const rawLine of joined.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('#')) continue;
    const m = /^#\s*define\s+([A-Za-z_]\w*)(\()?/.exec(line);
    if (!m) continue;
    const name = m[1];
    if (isKeyword(name)) continue;
    if (m[2] === '(') {
      const openIdx = m[0].length - 1;
      const closeIdx = findMatching(line, openIdx, '(', ')');
      if (closeIdx < 0) continue;
      const paramsRaw = line.slice(openIdx + 1, closeIdx).trim();
      const value = line.slice(closeIdx + 1).trim();
      const groups = (paramsRaw ? splitTopLevel(paramsRaw) : []).map((p) => tokenize(p));
      const snippet = buildParamSnippet(groups);
      out.push({
        name,
        kind: 'macro',
        signature: short(`#define ${name}(${paramsRaw || '...'})${value ? ` ${value}` : ''}`, 160),
        insertText: `${name}(${snippet.insert})`,
        detail: value ? short(value, 60) : undefined
      });
    } else {
      const value = line.slice(m[0].length).trim();
      if (isGuardLike(name, value)) continue;
      out.push({
        name,
        kind: 'macro',
        signature: short(`#define ${name}${value ? ` ${value}` : ''}`, 160),
        detail: value ? short(value, 60) : undefined
      });
    }
  }
  return out;
}

function looksLikeFunctionHeader(decl: Token[]): boolean {
  if (decl.length < 3) return false;
  // Must end with ')' (attributes after the parameter list are uncommon in this position; ignore).
  let end = decl.length - 1;
  while (end >= 0 && decl[end] === ')') break;
  if (end < 0 || decl[end] !== ')') return false;
  // Find the '(' matching the last ')'.
  let depth = 0;
  let open = -1;
  for (let k = end; k >= 0; k--) {
    if (decl[k] === ')') depth++;
    else if (decl[k] === '(') {
      depth--;
      if (depth === 0) {
        open = k;
        break;
      }
    }
  }
  if (open <= 0) return false;
  const before = decl.slice(0, open);
  if (before.includes('=')) return false;
  const name = before[before.length - 1];
  if (!isIdent(name) || isKeyword(name)) return false;
  // Require a return type token before the name.
  return before.slice(0, -1).some((t) => isIdent(t) && !CONTROL_WORDS.has(t));
}

function functionFromHeader(decl: Token[]): CSymbol | null {
  let end = decl.length - 1;
  if (decl[end] !== ')') return null;
  let depth = 0;
  let open = -1;
  for (let k = end; k >= 0; k--) {
    if (decl[k] === ')') depth++;
    else if (decl[k] === '(') {
      depth--;
      if (depth === 0) {
        open = k;
        break;
      }
    }
  }
  if (open <= 0) return null;
  const before = decl.slice(0, open);
  const name = before[before.length - 1];
  if (!isIdent(name) || isKeyword(name)) return null;
  const ret = formatTokens(before.slice(0, -1));
  const paramToks = decl.slice(open + 1, end);
  const groups = splitTokenParams(paramToks);
  const snippet = buildParamSnippet(groups);
  return {
    name,
    kind: 'function',
    signature: short(`${ret} ${name}(${snippet.display})`, 160),
    insertText: `${name}(${snippet.insert})`,
    detail: ret
  };
}

function tokensHas(decl: Token[], word: string): boolean {
  return decl.includes(word);
}

function parseTypedefBlock(decl: Token[], inner: Token[] | null, trailing: Token[], out: CSymbol[]): void {
  const hasEnum = tokensHas(decl, 'enum');
  const hasStruct = tokensHas(decl, 'struct');
  const hasUnion = tokensHas(decl, 'union');
  const aliasKind: CSymbol['kind'] = hasEnum ? 'enum' : hasStruct || hasUnion ? 'struct' : 'type';

  if (hasEnum && inner && inner.length) {
    const chunks = splitTokenParams(inner);
    for (const chunk of chunks) {
      if (!chunk.length) continue;
      const name = chunk[0];
      if (!isIdent(name) || isKeyword(name)) continue;
      const eq = chunk.indexOf('=');
      const value = eq >= 0 ? formatTokens(chunk.slice(eq + 1)) : undefined;
      out.push({ name, kind: 'enumerator', signature: shortcutEnum(name, value), detail: value });
    }
  }

  // Trailing declarators can be "Foo", "Foo, *PFoo" or comma separated. For anonymous
  // struct/enum definitions introduced by typedef the first chunk is the alias.
  const chunks = splitTokenParams(trailing);
  for (const chunk of chunks) {
    let alias = '';
    for (const t of chunk) {
      if (t === '[') break;
      if (isIdent(t) && !isKeyword(t)) {
        alias = t;
        break;
      }
    }
    if (!alias) continue;
    const tag = hasStruct ? 'struct' : hasUnion ? 'union' : hasEnum ? 'enum' : 'typedef';
    out.push({ name: alias, kind: aliasKind, signature: short(`${tag} ${alias}`, 80), detail: tag });
  }
}

function shortcutEnum(name: string, value?: string): string {
  return value ? `enum ${name} = ${short(value, 40)}` : `enum ${name}`;
}

function parseTypedefPlain(decl: Token[], out: CSymbol[]): void {
  // decl[0] === 'typedef'. Function pointer typedefs: "typedef void (*cb)(int);"
  const toks = decl.slice(1);
  const chunks = splitTokenParams(toks);
  for (const chunk of chunks) {
    if (chunk.includes('(')) {
      // Function pointer: find identifier right after '*' inside the first '(' ... ')'
      const star = chunk.indexOf('*');
      if (star >= 0) {
        const alias = chunk.slice(star + 1).find((t) => isIdent(t) && !isKeyword(t));
        if (alias) out.push({ name: alias, kind: 'type', signature: short(`typedef ... ${alias}`, 80), detail: 'typedef' });
      }
      continue;
    }
    let alias = '';
    for (const t of chunk) {
      if (t === '[') break;
      if (isIdent(t) && !isKeyword(t)) alias = t;
    }
    if (alias) out.push({ name: alias, kind: 'type', signature: short(`typedef ${formatTokens(chunk)}`, 100), detail: 'typedef' });
  }
}

/** Parse one header text into completion symbols. */
export function parseHeaderSymbols(text: string): CSymbol[] {
  const out: CSymbol[] = [];
  const noComments = stripComments(text);
  out.push(...parseMacros(noComments));

  const joined = noComments.replace(/\\\r?\n/g, ' ');
  // Drop the transparent `extern "C" {` wrapper: its closing `}` is harmless at top level.
  const body = joined
    .replace(/^\s*#.*$/gm, '')
    .replace(/extern\s*"C"\s*\{/g, ' ')
    .replace(/"(?:\\.|[^"\\])*"/g, '""');
  const toks = tokenize(body);

  let i = 0;
  while (i < toks.length) {
    if (toks[i] === '}' || toks[i] === ';') {
      i++;
      continue;
    }
    const decl: Token[] = [];
    let j = i;
    let paren = 0;
    while (j < toks.length) {
      const t = toks[j];
      if (t === '(') paren++;
      else if (t === ')') paren = Math.max(0, paren - 1);
      if (paren === 0 && (t === ';' || t === '{' || t === '}')) break;
      decl.push(t);
      j++;
    }
    if (j >= toks.length) {
      if (decl.length) handleTopDecl(decl, out);
      break;
    }
    const term = toks[j];
    if (term === '{') {
      // Collect balanced inner tokens.
      let d = 1;
      let k = j + 1;
      const inner: Token[] = [];
      while (k < toks.length && d > 0) {
        if (toks[k] === '{') {
          d++;
          inner.push('{');
        } else if (toks[k] === '}') {
          d--;
          if (d > 0) inner.push('}');
        } else inner.push(toks[k]);
        k++;
      }
      const isTypedef = decl.includes('typedef');
      const isTagged = !isTypedef && !looksLikeFunctionHeader(decl) && (decl.includes('struct') || decl.includes('union') || decl.includes('enum'));
      if (isTypedef || isTagged) {
        const trailing: Token[] = [];
        while (k < toks.length && toks[k] !== ';' && toks[k] !== '}') {
          trailing.push(toks[k]);
          k++;
        }
        if (toks[k] === ';') k++;
        if (isTypedef) {
          parseTypedefBlock(decl, inner, trailing, out);
        } else {
          const tag = decl.includes('enum') ? 'enum' : decl.includes('union') ? 'union' : 'struct';
          const names = trailing.filter((t) => isIdent(t) && !isKeyword(t));
          if (tag === 'enum') {
            const chunks = splitTokenParams(inner);
            for (const chunk of chunks) {
              if (!chunk.length) continue;
              const name = chunk[0];
              if (!isIdent(name) || isKeyword(name)) continue;
              const eq = chunk.indexOf('=');
              const value = eq >= 0 ? formatTokens(chunk.slice(eq + 1)) : undefined;
              out.push({ name, kind: 'enumerator', signature: shortcutEnum(name, value), detail: value });
            }
          }
          for (const name of names.slice(0, 1)) {
            if (!isKeyword(name)) out.push({ name, kind: tag === 'enum' ? 'enum' : 'struct', signature: `${tag} ${name}`, detail: tag });
          }
        }
      } else if (looksLikeFunctionHeader(decl)) {
        const fn = functionFromHeader(decl);
        if (fn) out.push(fn);
      }
      i = k;
      continue;
    }
    // terminator ';' (or stray '}' — do not consume '}' so the outer loop eats it).
    if (decl.length) handleTopDecl(decl, out);
    i = term === '}' ? j : j + 1;
  }

  return dedupe(out);
}

function handleTopDecl(decl: Token[], out: CSymbol[]): void {
  if (!decl.length) return;
  if (decl[0] === 'typedef') {
    parseTypedefPlain(decl, out);
    return;
  }
  if (looksLikeFunctionHeader(decl)) {
    const fn = functionFromHeader(decl);
    if (fn) out.push(fn);
    return;
  }
  if (decl.includes('extern')) {
    // extern variable: last non-keyword identifier before '[' / '=' / end.
    let name = '';
    for (const t of decl) {
      if (t === '[' || t === '=') break;
      if (isIdent(t) && !isKeyword(t)) name = t;
    }
    if (name) {
      const body = decl.filter((t) => t !== 'extern');
      out.push({ name, kind: 'variable', signature: short(formatTokens(body), 120), detail: 'extern' });
    }
  }
}

function dedupe(list: CSymbol[]): CSymbol[] {
  const map = new Map<string, CSymbol>();
  for (const s of list) {
    if (!s.name || C_KEYWORDS.has(s.name)) continue;
    const prev = map.get(s.name);
    if (!prev) {
      map.set(s.name, s);
      continue;
    }
    // Prefer callable/type symbols over macros or enumerators with the same name.
    const rank: Record<CSymbol['kind'], number> = { function: 5, type: 4, struct: 3, enum: 3, variable: 2, enumerator: 1, macro: 0 };
    if (rank[s.kind] > rank[prev.kind]) map.set(s.name, s);
  }
  return [...map.values()];
}

async function walkHeaders(dir: string, seen: Set<string>, out: string[]): Promise<void> {
  if (out.length >= MAX_FILES) return;
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const e of entries) {
    if (out.length >= MAX_FILES) return;
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      await walkHeaders(abs, seen, out);
    } else if (e.isFile() && /\.(h|hh|hpp)$/i.test(e.name)) {
      const key = abs.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(abs);
      }
    }
  }
}

/** Collect completions symbols from all headers inside the project directory. */
export async function collectProjectSymbols(projectDir: string, project: ProjectFile): Promise<CSymbol[]> {
  const seen = new Set<string>();
  const files: string[] = [];
  for (const inc of project.includes) {
    const abs = path.resolve(projectDir, inc);
    const rel = path.relative(projectDir, abs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
    await walkHeaders(abs, seen, files);
  }
  await walkHeaders(projectDir, seen, files);

  const merged = new Map<string, CSymbol>();
  for (const file of files) {
    let stat;
    try {
      stat = await fs.stat(file);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) continue;
    let text: string;
    try {
      text = await fs.readFile(file, 'utf8');
    } catch {
      continue;
    }
    for (const s of parseHeaderSymbols(text)) {
      if (!merged.has(s.name)) merged.set(s.name, s);
    }
  }
  return [...merged.values()];
}
