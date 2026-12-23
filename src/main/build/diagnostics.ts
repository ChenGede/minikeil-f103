import * as path from 'node:path';
import type { Diagnostic, Severity } from '../../shared/types';
import { toPosix } from '../core/projectStore';

function normalizeFile(file: string, projectDir?: string): string {
  const clean = file.trim().replace(/^\.\//, '');
  if (projectDir && path.isAbsolute(clean)) {
    const rel = path.relative(projectDir, clean);
    if (rel && !rel.startsWith('..')) return toPosix(rel);
  }
  return toPosix(clean);
}

function severityOf(raw: string): Severity {
  const s = raw.toLowerCase();
  if (s === 'warning') return 'warning';
  if (s === 'note') return 'note';
  return 'error';
}

// file:line[:col]: (fatal error|error|warning|note): message
const GCC_LINE = /^(.+?):(\d+)(?::(\d+))?:\s*(fatal error|error|warning|note)\s*:\s*(.+?)\s*$/i;

// cc1.exe / gcc.exe errors without a source position, e.g. "arm-none-eabi-gcc.exe: error: foo.c: No such file"
const TOOL_LINE = /^([A-Za-z0-9_.-]+(?:\.exe)?):\s*(fatal error|error|warning)\s*:\s*(.+?)\s*$/i;

/** Parse arm-none-eabi-gcc / cc1 / gas diagnostics. */
export function parseGccDiagnostics(text: string, projectDir?: string): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line) continue;
    const m = GCC_LINE.exec(line);
    if (m) {
      out.push({
        file: normalizeFile(m[1], projectDir),
        line: Number(m[2]),
        column: m[3] ? Number(m[3]) : undefined,
        severity: severityOf(m[4]),
        message: m[5],
        source: 'gcc'
      });
      continue;
    }
    const t = TOOL_LINE.exec(line);
    if (t) {
      out.push({
        file: '',
        line: 0,
        severity: severityOf(t[2]),
        message: `${t[1]}: ${t[3]}`,
        source: 'gcc'
      });
    }
  }
  return out;
}

/** Parse GNU ld / collect2 diagnostics. */
export function parseLdDiagnostics(text: string, projectDir?: string): Diagnostic[] {
  const out: Diagnostic[] = [];
  let contextFile = '';
  let contextLine = 0;

  const push = (message: string, file = contextFile, line = contextLine): void => {
    out.push({ file: normalizeFile(file, projectDir), line, severity: 'error', message, source: 'ld' });
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    // "C:\...\ld.exe: build/flash/obj/main.c.o: in function `main':"
    const fnCtx = /(?:^|:\s)(\S.*?): in function [`'](.+?)':?$/.exec(line);
    if (fnCtx) {
      contextFile = fnCtx[1].replace(/^ld(\.exe)?:\s*/i, '');
      contextLine = 0;
      continue;
    }
    // "main.c:(.text.main+0x12): undefined reference to `foo'"
    const locCtx = /^(.+?):\((\.[^)]+)\):\s*(.*)$/.exec(line);
    if (locCtx) {
      const body = locCtx[3];
      contextFile = locCtx[1];
      const undef = /undefined reference to [`']([^'`]+)[`']/.exec(body);
      if (undef) push(`undefined reference to \`${undef[1]}'`, contextFile);
      else if (body) push(body, contextFile);
      continue;
    }

    const undef = /undefined reference to [`']([^'`]+)[`']/.exec(line);
    if (undef) {
      push(`undefined reference to \`${undef[1]}'`);
      continue;
    }
    const multi = /multiple definition of [`']([^'`]+)[`']/.exec(line);
    if (multi) {
      push(`multiple definition of \`${multi[1]}'`);
      continue;
    }
    const overflow = /region [`']([^'`]+)[`'] overflowed by (\d+) bytes/.exec(line);
    if (overflow) {
      push(`区域 ${overflow[1]} 溢出 ${overflow[2]} 字节`);
      continue;
    }
    const willNotFit = /section [`']([^'`]+)[`'] will not fit in region [`']([^'`]+)[`']/.exec(line);
    if (willNotFit) {
      push(`段 ${willNotFit[1]} 无法放入区域 ${willNotFit[2]}`);
      continue;
    }
    const cannotFind = /cannot find -l(\S+)/.exec(line);
    if (cannotFind) {
      push(`找不到库：-l${cannotFind[1]}`);
      continue;
    }
    const cannotOpen = /cannot open linker script file ([^:]+)/i.exec(line);
    if (cannotOpen) {
      push(`无法打开链接脚本：${cannotOpen[1].trim()}`);
      continue;
    }
    const trunc = /relocation truncated to fit: (.+)$/.exec(line);
    if (trunc) {
      push(`重定位被截断：${trunc[1]}`);
      continue;
    }
    if (/^(?:.*[\\/])?(?:ld|collect2)(?:\.exe)?:\s*(.+)$/i.test(line) && /error|failed/i.test(line)) {
      const msg = line.replace(/^.*?(?:ld|collect2)(?:\.exe)?:\s*/i, '');
      push(msg);
    }
  }
  return out;
}

/** Format a diagnostic the way an IDE problem line reads. */
export function formatDiagnostic(d: Diagnostic): string {
  const loc = d.file ? `${d.file}${d.line ? `:${d.line}` : ''}${d.column ? `:${d.column}` : ''}` : '链接器';
  return `${loc}: ${d.severity}: ${d.message}`;
}
