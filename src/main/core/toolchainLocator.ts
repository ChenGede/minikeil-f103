import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ToolchainInfo } from '../../shared/types';
import { run, type Runner } from './processRunner';

export interface ToolchainOverride {
  gccBinDir?: string;
  openocdExe?: string;
  openocdScriptsDir?: string;
}

export interface ToolchainPaths {
  gccBinDir?: string;
  openocdExe?: string;
  openocdScriptsDir?: string;
}

export interface ResolvedExecutables {
  gccBinDir: string;
  gcc: string;
  objcopy: string;
  size: string;
  readelf: string;
  objdump: string;
  openocdExe: string;
  openocdScriptsDir: string;
}

const EXE = process.platform === 'win32' ? '.exe' : '';

function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function pathDirs(env: NodeJS.ProcessEnv): string[] {
  const raw = env.PATH ?? env.Path ?? '';
  return raw.split(path.delimiter).filter(Boolean);
}

export function findScriptsDir(openocdExe: string): string | undefined {
  const exeDir = path.dirname(openocdExe);
  const candidates = [
    path.join(exeDir, 'openocd', 'scripts'),
    path.join(exeDir, '..', 'openocd', 'scripts'),
    path.join(exeDir, '..', 'share', 'openocd', 'scripts'),
    path.join(exeDir, 'scripts'),
    path.join(exeDir, '..', 'scripts')
  ];
  for (const c of candidates) {
    if (isFile(path.join(c, 'target', 'stm32f1x.cfg'))) return path.resolve(c);
  }
  return undefined;
}

/** Candidate search for the GNU Arm toolchain bin directory. */
export function findGccBinDir(input: { roots: string[]; override?: ToolchainOverride; env?: NodeJS.ProcessEnv }): string | undefined {
  const env = input.env ?? process.env;
  const cands: string[] = [];
  if (input.override?.gccBinDir) cands.push(input.override.gccBinDir);
  if (env.STM32_GCC_BIN) cands.push(env.STM32_GCC_BIN);
  for (const dir of pathDirs(env)) {
    if (isFile(path.join(dir, `arm-none-eabi-gcc${EXE}`))) cands.push(dir);
  }
  for (const root of input.roots) {
    cands.push(path.join(root, '.tools', 'gcc', 'bin'));
    cands.push(path.join(root, 'tools', 'gcc', 'bin'));
    // look one level down (e.g. <workspace>/stm32编译器软件案例/.tools/gcc/bin)
    try {
      for (const e of fs.readdirSync(root, { withFileTypes: true })) {
        if (e.isDirectory()) cands.push(path.join(root, e.name, '.tools', 'gcc', 'bin'));
      }
    } catch {
      // ignore unreadable root
    }
  }
  for (const c of cands) {
    if (c && isFile(path.join(c, `arm-none-eabi-gcc${EXE}`))) return path.resolve(c);
  }
  return undefined;
}

/** Candidate search for openocd.exe. */
export function findOpenOcdExe(input: { roots: string[]; override?: ToolchainOverride; env?: NodeJS.ProcessEnv }): string | undefined {
  const env = input.env ?? process.env;
  const cands: string[] = [];
  if (input.override?.openocdExe) {
    const o = input.override.openocdExe;
    cands.push(isDir(o) ? path.join(o, `openocd${EXE}`) : o);
  }
  if (env.OPENOCD_BIN) {
    const o = env.OPENOCD_BIN;
    cands.push(isDir(o) ? path.join(o, `openocd${EXE}`) : o);
  }
  for (const dir of pathDirs(env)) {
    if (isFile(path.join(dir, `openocd${EXE}`))) cands.push(path.join(dir, `openocd${EXE}`));
  }
  for (const root of input.roots) {
    cands.push(path.join(root, '.tools', 'xpack-openocd', 'bin', `openocd${EXE}`));
    cands.push(path.join(root, 'tools', 'openocd', 'bin', `openocd${EXE}`));
    try {
      for (const e of fs.readdirSync(root, { withFileTypes: true })) {
        if (e.isDirectory()) cands.push(path.join(root, e.name, '.tools', 'xpack-openocd', 'bin', `openocd${EXE}`));
      }
    } catch {
      // ignore
    }
  }
  for (const c of cands) {
    if (c && isFile(c)) return path.resolve(c);
  }
  return undefined;
}

export function locateToolchainPaths(input: { roots: string[]; override?: ToolchainOverride; env?: NodeJS.ProcessEnv }): ToolchainPaths {
  const gccBinDir = findGccBinDir(input);
  const openocdExe = findOpenOcdExe(input);
  let openocdScriptsDir = input.override?.openocdScriptsDir;
  if (!openocdScriptsDir && openocdExe) openocdScriptsDir = findScriptsDir(openocdExe);
  return { gccBinDir, openocdExe, openocdScriptsDir };
}

export function resolveExecutables(paths: ToolchainPaths): ResolvedExecutables {
  const missing: string[] = [];
  if (!paths.gccBinDir) missing.push('arm-none-eabi-gcc');
  if (!paths.openocdExe) missing.push('openocd');
  if (!paths.openocdScriptsDir) missing.push('openocd scripts (target/stm32f1x.cfg)');
  if (missing.length) throw new Error(`工具链未就绪，缺少：${missing.join('、')}`);
  const gccBinDir = paths.gccBinDir!;
  return {
    gccBinDir,
    gcc: path.join(gccBinDir, `arm-none-eabi-gcc${EXE}`),
    objcopy: path.join(gccBinDir, `arm-none-eabi-objcopy${EXE}`),
    size: path.join(gccBinDir, `arm-none-eabi-size${EXE}`),
    readelf: path.join(gccBinDir, `arm-none-eabi-readelf${EXE}`),
    objdump: path.join(gccBinDir, `arm-none-eabi-objdump${EXE}`),
    openocdExe: paths.openocdExe!,
    openocdScriptsDir: paths.openocdScriptsDir!
  };
}

/** Detect toolchain paths and versions (never throws). */
export async function detectToolchain(
  input: { roots: string[]; override?: ToolchainOverride; env?: NodeJS.ProcessEnv },
  runner: Runner = run
): Promise<ToolchainInfo> {
  const paths = locateToolchainPaths(input);
  const problems: string[] = [];
  const info: ToolchainInfo = { ok: false, ...paths, problems };

  if (!paths.gccBinDir) {
    problems.push('未找到 arm-none-eabi-gcc（可设置 STM32_GCC_BIN 或在设置中指定）');
  } else {
    const r = await runner(path.join(paths.gccBinDir, `arm-none-eabi-gcc${EXE}`), ['--version'], { timeoutMs: 15000 });
    if (r.code === 0) {
      const first = (r.stdout || r.stderr).split(/\r?\n/)[0]?.trim();
      info.gccVersion = first;
      if (!/xPack|GNU Arm|arm-none-eabi/i.test(first ?? '')) problems.push(`gcc 版本异常：${first}`);
    } else {
      problems.push(`无法运行 arm-none-eabi-gcc：${r.spawnError ?? r.stderr.slice(0, 200)}`);
    }
  }

  if (!paths.openocdExe) {
    problems.push('未找到 openocd（可设置 OPENOCD_BIN 或在设置中指定）');
  } else {
    const r = await runner(paths.openocdExe, ['--version'], { timeoutMs: 15000 });
    if (r.code === 0) {
      const ver = (r.stdout || r.stderr).split(/\r?\n/).find((l) => /Open On-Chip Debugger|OpenOCD/i.test(l));
      info.openocdVersion = ver?.trim();
    } else {
      problems.push(`无法运行 openocd：${r.spawnError ?? r.stderr.slice(0, 200)}`);
    }
    if (!paths.openocdScriptsDir) problems.push('未找到 OpenOCD 脚本目录（缺少 target/stm32f1x.cfg）');
  }

  info.ok = problems.length === 0;
  return info;
}
