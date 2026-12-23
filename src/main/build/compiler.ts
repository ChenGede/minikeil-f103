import * as path from 'node:path';
import type { CompileResult, Diagnostic, DownloadMode, ProjectFile } from '../../shared/types';
import type { DeviceProfile } from '../core/deviceDb';
import { absOutputDir, toPosix } from '../core/projectStore';
import { run, type Runner } from '../core/processRunner';
import { parseGccDiagnostics } from './diagnostics';

export interface CompileParams {
  projectDir: string;
  project: ProjectFile;
  device: DeviceProfile;
  mode: DownloadMode;
  gcc: string;
  srcRel: string;
  objAbs: string;
  runner?: Runner;
  signal?: AbortSignal;
  onLine?: (line: string) => void;
}

export function isAsmSource(srcRel: string): boolean {
  return /\.(s|S)$/.test(srcRel);
}

/** Compiler-side -D flags for a build mode (SRAM adds the vector-table relocation defines). */
export function defineFlags(project: ProjectFile, device: DeviceProfile, mode: DownloadMode): string[] {
  const defines = new Set<string>([device.cmsisDefine, ...project.defines]);
  if (mode === 'sram') {
    defines.add('USER_VECT_TAB_ADDRESS');
    defines.add('VECT_TAB_SRAM');
  }
  return [...defines].map((d) => `-D${d}`);
}

export function includeFlags(project: ProjectFile, projectDir: string): string[] {
  return project.includes.map((rel) => `-I${path.resolve(projectDir, rel)}`);
}

/** Deterministic object file name for a source file (e.g. Core/Src/main.c -> main.c.o). */
export function objectFileName(srcRel: string): string {
  const base = path.posix.basename(toPosix(srcRel)).replace(/[^\w.+-]/g, '_');
  return `${base}.o`;
}

export function compileArgs(params: {
  project: ProjectFile;
  device: DeviceProfile;
  mode: DownloadMode;
  projectDir: string;
  srcAbs: string;
  objAbs: string;
}): string[] {
  const { project, device, mode, projectDir, srcAbs, objAbs } = params;
  const common = ['-mcpu=cortex-m3', '-mthumb', ...defineFlags(project, device, mode), ...includeFlags(project, projectDir)];
  const flags = isAsmSource(srcAbs) ? ['-g3', '-x', 'assembler-with-cpp'] : project.cFlags;
  return [...common, ...flags, '-c', srcAbs, '-o', objAbs];
}

export function objectAbsPath(projectDir: string, project: ProjectFile, mode: DownloadMode, srcRel: string): string {
  return path.join(absOutputDir(projectDir, project, mode), 'obj', objectFileName(srcRel));
}

export async function compileFile(params: CompileParams): Promise<CompileResult> {
  const { projectDir, project, device, mode, gcc, srcRel, objAbs, runner = run, signal, onLine } = params;
  const srcAbs = path.resolve(projectDir, srcRel);
  const args = compileArgs({ project, device, mode, projectDir, srcAbs, objAbs });
  onLine?.(`[gcc] ${toPosix(srcRel)}`);
  const res = await runner(gcc, args, {
    cwd: projectDir,
    signal,
    timeoutMs: 120000,
    onStderr: (chunk) => {
      for (const line of chunk.split(/\r?\n/)) if (line.trim()) onLine?.(line);
    },
    onStdout: (chunk) => {
      for (const line of chunk.split(/\r?\n/)) if (line.trim()) onLine?.(line);
    }
  });

  const rawLog = [res.stdout, res.stderr].filter(Boolean).join('\n');
  const diagnostics: Diagnostic[] = parseGccDiagnostics(rawLog, projectDir);
  if (res.cancelled) {
    return { ok: false, diagnostics, rawLog, durationMs: res.durationMs };
  }
  if (res.spawnError) {
    diagnostics.push({ file: '', line: 0, severity: 'error', message: `无法启动编译器：${res.spawnError}`, source: 'driver' });
  } else if (res.timedOut) {
    diagnostics.push({ file: '', line: 0, severity: 'error', message: '编译超时（120s）', source: 'driver' });
  } else if (res.code !== 0 && diagnostics.every((d) => d.severity !== 'error')) {
    diagnostics.push({ file: toPosix(srcRel), line: 0, severity: 'error', message: `编译器以退出码 ${res.code} 结束`, source: 'driver' });
  }
  const ok = !res.cancelled && !res.timedOut && !res.spawnError && res.code === 0;
  return { ok, objectPath: ok ? objAbs : undefined, diagnostics, rawLog, durationMs: res.durationMs };
}
