import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { DownloadMode, LintResult, ProjectFile } from '../../shared/types';
import type { DeviceProfile } from '../core/deviceDb';
import { absOutputDir, resolveInside, toPosix } from '../core/projectStore';
import { run, type Runner } from '../core/processRunner';
import { defineFlags, includeFlags } from './compiler';
import { parseGccDiagnostics } from './diagnostics';

export interface SyntaxLintParams {
  projectDir: string;
  project: ProjectFile;
  device: DeviceProfile;
  mode: DownloadMode;
  gcc: string;
  /** Project-relative path of the file being edited. */
  rel: string;
  /** Unsaved editor buffer (may differ from the copy on disk). */
  content: string;
  runner?: Runner;
  signal?: AbortSignal;
  timeoutMs?: number;
}

const LINTABLE = /\.(c|cc|cpp|cxx)$/i;
const LINT_TIMEOUT_MS = 8000;

export function canLintFile(rel: string): boolean {
  return LINTABLE.test(rel);
}

/**
 * Run `gcc -fsyntax-only` on an unsaved buffer for live editor diagnostics.
 *
 * The buffer is mirrored under the build directory (ASCII/relative inside the project) so
 * the real compiler flags, macros and include paths are used without touching user files.
 * Relative includes still resolve because the original file's directory is appended to `-I`.
 */
export async function syntaxLint(params: SyntaxLintParams): Promise<LintResult> {
  const started = Date.now();
  const { projectDir, project, device, mode, gcc, rel, content, runner = run, signal, timeoutMs } = params;
  if (!canLintFile(rel)) return { diagnostics: [], cancelled: false, durationMs: 0 };

  const srcAbs = resolveInside(projectDir, rel);
  const lintRoot = path.join(absOutputDir(projectDir, project, mode), '.lint');
  const tmpAbs = path.join(lintRoot, rel);
  const tmpRel = toPosix(path.relative(projectDir, tmpAbs));

  try {
    await fs.mkdir(path.dirname(tmpAbs), { recursive: true });
    await fs.writeFile(tmpAbs, content, 'utf8');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { diagnostics: [], cancelled: false, durationMs: Date.now() - started, error: `无法写入临时检查文件：${msg}` };
  }

  const cflags = project.cFlags.filter((f) => !/^-g/.test(f) && f !== '-c' && f !== '-S' && f !== '-E');
  const args = [
    '-mcpu=cortex-m3',
    '-mthumb',
    ...defineFlags(project, device, mode),
    ...includeFlags(project, projectDir),
    `-I${path.dirname(srcAbs)}`,
    ...cflags,
    '-fsyntax-only',
    tmpRel
  ];

  const res = await runner(gcc, args, {
    cwd: projectDir,
    signal,
    timeoutMs: timeoutMs ?? LINT_TIMEOUT_MS
  });

  if (res.cancelled || signal?.aborted) {
    return { diagnostics: [], cancelled: true, durationMs: Date.now() - started };
  }

  const rawLog = [res.stdout, res.stderr].filter(Boolean).join('\n');
  const diagnostics = parseGccDiagnostics(rawLog, projectDir).map((d) => ({ ...d }));
  for (const d of diagnostics) {
    if (d.file === tmpRel) d.file = toPosix(rel);
  }
  // Errors/notes that point at the temp path in a slightly different spelling (e.g. absolute path).
  const tmpAbsPosix = toPosix(tmpAbs);
  for (const d of diagnostics) {
    if (d.file === tmpAbsPosix) d.file = toPosix(rel);
  }

  if (res.spawnError) {
    return { diagnostics: [], cancelled: false, durationMs: Date.now() - started, error: `无法启动编译器：${res.spawnError}` };
  }
  if (res.timedOut) {
    return { diagnostics: [], cancelled: false, durationMs: Date.now() - started };
  }
  return { diagnostics, cancelled: false, durationMs: Date.now() - started };
}
