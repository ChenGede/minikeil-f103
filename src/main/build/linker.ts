import * as path from 'node:path';
import type { Diagnostic, DownloadMode, LinkResult, MemoryUsage, ProjectFile } from '../../shared/types';
import { absOutputDir } from '../core/projectStore';
import { run, type Runner } from '../core/processRunner';
import { resolveLibraryView, stripSpecFlags, type LibraryView } from '../core/libraryView';
import { parseLdDiagnostics } from './diagnostics';

export interface LinkParams {
  projectDir: string;
  project: ProjectFile;
  mode: DownloadMode;
  gcc: string;
  objcopy: string;
  objects: string[];
  runner?: Runner;
  signal?: AbortSignal;
  onLine?: (line: string) => void;
}

export interface LinkPaths {
  dir: string;
  elf: string;
  hex: string;
  bin: string;
  map: string;
}

export function outputPaths(projectDir: string, project: ProjectFile, mode: DownloadMode): LinkPaths {
  const dir = absOutputDir(projectDir, project, mode);
  const name = project.output.name;
  return {
    dir,
    elf: path.join(dir, `${name}.elf`),
    hex: path.join(dir, `${name}.hex`),
    bin: path.join(dir, `${name}.bin`),
    map: path.join(dir, `${name}.map`)
  };
}

export function linkerScriptFor(project: ProjectFile, projectDir: string, mode: DownloadMode): string | undefined {
  const rel = mode === 'sram' ? project.linker.sram : project.linker.flash;
  return rel ? path.resolve(projectDir, rel) : undefined;
}

export function linkArgs(params: {
  project: ProjectFile;
  projectDir: string;
  mode: DownloadMode;
  objects: string[];
  out: LinkPaths;
  ldScript: string;
  libs?: LibraryView;
}): string[] {
  const { project, mode, objects, out, ldScript, libs } = params;
  // Never let the project override the map file we parse; drop any -Wl,-Map= from ldFlags.
  const cleaned = project.ldFlags.filter((f) => !/^-Wl,-Map=/.test(f));
  const base = ['-mcpu=cortex-m3', '-mthumb', `-T${ldScript}`];

  if (libs?.explicit) {
    // Explicit -nostdlib layout against the ASCII library view (see libraryView.ts).
    // Needed because GNU ld cannot open files under a non-ASCII install prefix.
    const flags = stripSpecFlags(cleaned);
    const wantsNosys = project.ldFlags.some((f) => /nosys\.specs/.test(f));
    const group = ['-Wl,--start-group', '-lgcc', libs.libcFile === 'c_nano' ? '-lc_nano' : '-lc'];
    if (libs.hasLibm) group.push('-lm');
    if (wantsNosys && libs.hasNosys) group.push('-lnosys');
    group.push('-lgcc', '-Wl,--end-group');
    const crtIn = [libs.crt.crti, libs.crt.crtbegin, libs.crt.crt0].filter((x): x is string => !!x);
    const crtOut = [libs.crt.crtend, libs.crt.crtn].filter((x): x is string => !!x);
    return [
      ...base,
      ...flags,
      '-nostdlib',
      ...crtIn,
      ...objects,
      `-L${libs.libcDir}`,
      `-L${libs.libgccDir}`,
      ...group,
      ...crtOut,
      `-Wl,-Map=${out.map}`,
      '-o',
      out.elf
    ];
  }

  return [...base, ...cleaned, `-Wl,-Map=${out.map}`, ...objects, '-o', out.elf];
}

const UNIT: Record<string, number> = { B: 1, KB: 1024, MB: 1024 * 1024 };

/** Parse `-Wl,--print-memory-usage` output:
 *  "           FLASH:         920 B        64 KB      1.40%"
 */
export function parseMemoryUsage(text: string): MemoryUsage | undefined {
  const re = /^\s*([A-Za-z0-9_]+):\s+(\d+)\s*(B|KB|MB)\s+(\d+)\s*(KB|B|MB)\s+[\d.]+%/gm;
  const regions = new Map<string, { used: number; total: number; usedText: string; totalText: string }>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const used = Number(m[2]) * UNIT[m[3]];
    const total = Number(m[4]) * UNIT[m[5]];
    regions.set(m[1].toUpperCase(), { used, total, usedText: `${m[2]} ${m[3]}`, totalText: `${m[4]} ${m[5]}` });
  }
  const flash = regions.get('FLASH') ?? regions.get('ROM');
  const ram = regions.get('RAM');
  if (!flash && !ram) return undefined;
  return {
    flashUsed: flash?.used ?? 0,
    flashTotal: flash?.total ?? 0,
    ramUsed: ram?.used ?? 0,
    ramTotal: ram?.total ?? 0,
    flashUsedText: flash?.usedText,
    flashTotalText: flash?.totalText,
    ramUsedText: ram?.usedText,
    ramTotalText: ram?.totalText
  };
}

export async function linkImage(params: LinkParams): Promise<LinkResult> {
  const { projectDir, project, mode, gcc, objcopy, objects, runner = run, signal, onLine } = params;
  const out = outputPaths(projectDir, project, mode);
  const ldScript = linkerScriptFor(project, projectDir, mode);

  if (!ldScript) {
    const diagnostics: Diagnostic[] = [
      {
        file: '',
        line: 0,
        severity: 'error',
        message: mode === 'sram' ? '工程未配置 SRAM 链接脚本（linker.sram）' : '工程未配置 Flash 链接脚本（linker.flash）',
        source: 'driver'
      }
    ];
    return { ok: false, diagnostics, rawLog: '', durationMs: 0 };
  }
  if (objects.length === 0) {
    const diagnostics: Diagnostic[] = [{ file: '', line: 0, severity: 'error', message: '没有可链接的目标文件', source: 'driver' }];
    return { ok: false, diagnostics, rawLog: '', durationMs: 0 };
  }

  const started = Date.now();
  onLine?.(`[ld ] ${project.output.name}.elf (${mode})`);
  const libs = await resolveLibraryView(gcc, runner);
  const linkRes = await runner(gcc, linkArgs({ project, projectDir, mode, objects, out, ldScript, libs }), {
    cwd: projectDir,
    signal,
    timeoutMs: 120000,
    onStderr: (c) => {
      for (const l of c.split(/\r?\n/)) if (l.trim()) onLine?.(l);
    },
    onStdout: (c) => {
      for (const l of c.split(/\r?\n/)) if (l.trim()) onLine?.(l);
    }
  });

  const rawLog = [linkRes.stdout, linkRes.stderr].filter(Boolean).join('\n');
  const diagnostics: Diagnostic[] = [];
  // ld diagnostics can land on either stream.
  diagnostics.push(...parseLdDiagnostics(linkRes.stderr, projectDir));
  const outDiag = parseLdDiagnostics(linkRes.stdout, projectDir);
  for (const d of outDiag) {
    if (!diagnostics.some((x) => x.message === d.message && x.file === d.file)) diagnostics.push(d);
  }
  const memory = parseMemoryUsage(linkRes.stdout + '\n' + linkRes.stderr);

  if (linkRes.cancelled) {
    return { ok: false, diagnostics, rawLog, durationMs: Date.now() - started };
  }
  if (linkRes.spawnError) {
    diagnostics.push({ file: '', line: 0, severity: 'error', message: `无法启动链接器：${linkRes.spawnError}`, source: 'driver' });
  } else if (linkRes.timedOut) {
    diagnostics.push({ file: '', line: 0, severity: 'error', message: '链接超时（120s）', source: 'driver' });
  } else if (linkRes.code !== 0) {
    if (diagnostics.every((d) => d.severity !== 'error')) {
      diagnostics.push({ file: '', line: 0, severity: 'error', message: `链接失败（退出码 ${linkRes.code}）`, source: 'driver' });
    }
    return { ok: false, diagnostics, memory, rawLog, durationMs: Date.now() - started };
  }

  // ELF -> HEX / BIN
  for (const [fmt, target] of [
    ['ihex', out.hex],
    ['binary', out.bin]
  ] as const) {
    const r = await runner(objcopy, ['-O', fmt, out.elf, target], { cwd: projectDir, timeoutMs: 60000, signal });
    if (r.code !== 0 || r.cancelled) {
      diagnostics.push({
        file: '',
        line: 0,
        severity: 'error',
        message: `objcopy -O ${fmt} 失败：${(r.stderr || r.spawnError || '').trim().slice(0, 300)}`,
        source: 'driver'
      });
      return { ok: false, diagnostics, memory, rawLog: rawLog + '\n' + r.stderr, durationMs: Date.now() - started };
    }
  }

  return {
    ok: true,
    elf: out.elf,
    hex: out.hex,
    bin: out.bin,
    map: out.map,
    diagnostics,
    memory,
    rawLog,
    durationMs: Date.now() - started
  };
}
