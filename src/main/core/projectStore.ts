import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { z } from 'zod';
import type { DownloadMode, ProjectFile, ProjectState } from '../../shared/types';
import { getDevice, listDevices } from './deviceDb';

export const PROJECT_EXT = '.mkproj';

export const DEFAULT_C_FLAGS = [
  '-std=gnu11',
  '-O2',
  '-g3',
  '-Wall',
  '-Wextra',
  '-ffunction-sections',
  '-fdata-sections',
  '-fno-common'
];

export const DEFAULT_LD_FLAGS = [
  '-Wl,--gc-sections',
  '-Wl,--print-memory-usage',
  '-Wl,--no-warn-rwx-segments',
  '-specs=nano.specs'
];

const groupSchema = z.object({
  name: z.string().min(1),
  files: z.array(z.string().min(1))
});

const pinSettingSchema = z.object({
  mode: z.enum(['reset', 'in_float', 'in_pu', 'in_pd', 'analog', 'out_pp', 'out_od', 'af_pp', 'af_od']),
  speed: z.enum(['2MHz', '10MHz', '50MHz']).optional(),
  initial: z.enum(['low', 'high']).optional(),
  label: z.string().max(64).optional(),
  signal: z.string().max(64).optional()
});

const memoryRegionSchema = z.object({
  origin: z.number().int().min(0).max(0xffffffff),
  size: z.number().int().positive()
});

const memoryLayoutSchema = z.object({
  flash: memoryRegionSchema,
  ram: memoryRegionSchema
});

export const projectSchema = z.object({
  schemaVersion: z.literal(1),
  name: z.string().min(1),
  device: z.string().min(1),
  groups: z.array(groupSchema),
  includes: z.array(z.string()),
  defines: z.array(z.string()),
  linker: z.object({
    flash: z.string().min(1),
    sram: z.string().min(1).optional()
  }),
  cFlags: z.array(z.string()),
  ldFlags: z.array(z.string()),
  output: z.object({
    name: z.string().min(1),
    dir: z.string().min(1)
  }),
  download: z.object({
    mode: z.enum(['flash', 'sram']),
    probe: z.enum(['stlink', 'jlink']),
    interface: z.literal('swd'),
    adapterSpeedKhz: z.number().int().positive(),
    sramBoot: z.enum(['debugger', 'bootpins']),
    autoBuild: z.boolean()
  }),
  pinout: z
    .object({
      pins: z.record(z.string(), pinSettingSchema)
    })
    .optional(),
  memory: memoryLayoutSchema.optional()
});

export function defaultDownloadConfig(defaultMode: DownloadMode = 'flash'): ProjectFile['download'] {
  return {
    mode: defaultMode,
    probe: 'stlink',
    interface: 'swd',
    adapterSpeedKhz: 1000,
    sramBoot: 'debugger',
    autoBuild: true
  };
}

export function createProjectFile(name: string, deviceId: string, opts: Partial<ProjectFile> = {}): ProjectFile {
  const device = getDevice(deviceId);
  if (!device) throw new Error(`未知芯片型号：${deviceId}`);
  const base: ProjectFile = {
    schemaVersion: 1,
    name,
    device: device.id,
    groups: [],
    includes: [],
    defines: [device.cmsisDefine],
    linker: { flash: 'STM32F103C8_FLASH.ld' },
    cFlags: [...DEFAULT_C_FLAGS],
    ldFlags: [...DEFAULT_LD_FLAGS],
    output: { name: 'firmware', dir: 'build' },
    download: defaultDownloadConfig()
  };
  return {
    ...base,
    ...opts,
    linker: { ...base.linker, ...(opts.linker ?? {}) },
    output: { ...base.output, ...(opts.output ?? {}) },
    download: { ...base.download, ...(opts.download ?? {}) }
  };
}

export function validateProject(input: unknown): { ok: boolean; data?: ProjectFile; problems: string[] } {
  const res = projectSchema.safeParse(input);
  if (res.success) {
    const data = res.data as ProjectFile;
    const problems: string[] = [];
    if (!getDevice(data.device)) problems.push(`未知芯片型号：${data.device}`);
    return { ok: problems.length === 0, data, problems };
  }
  const problems = res.error.issues.map((issue) => {
    const where = issue.path.length ? issue.path.join('.') : '(root)';
    return `${where}: ${issue.message}`;
  });
  return { ok: false, problems };
}

export function parseProjectText(text: string): { ok: boolean; data?: ProjectFile; problems: string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return { ok: false, problems: [`JSON 解析失败：${err instanceof Error ? err.message : String(err)}`] };
  }
  return validateProject(raw);
}

export function serializeProject(data: ProjectFile): string {
  return JSON.stringify(data, null, 2) + '\n';
}

export function projectFilePath(dir: string, name: string): string {
  return path.join(dir, `${name}${PROJECT_EXT}`);
}

export async function loadProjectFile(filePath: string): Promise<ProjectState> {
  const text = await fs.readFile(filePath, 'utf8');
  const parsed = parseProjectText(text);
  if (!parsed.data) {
    throw new Error(`工程文件无效（${path.basename(filePath)}）：\n${parsed.problems.join('\n')}`);
  }
  return {
    filePath,
    dir: path.dirname(filePath),
    data: parsed.data,
    valid: parsed.ok,
    problems: parsed.problems
  };
}

export async function saveProjectFile(filePath: string, data: ProjectFile): Promise<ProjectState> {
  const check = validateProject(data);
  if (!check.ok) throw new Error(`工程配置无效：${check.problems.join('; ')}`);
  await fs.writeFile(filePath, serializeProject(data), 'utf8');
  return {
    filePath,
    dir: path.dirname(filePath),
    data,
    valid: true,
    problems: []
  };
}

/** Resolve a project-relative path to an absolute one (rejects escapes outside the project dir). */
export function resolveInside(projectDir: string, rel: string): string {
  const abs = path.resolve(projectDir, rel);
  const relBack = path.relative(projectDir, abs);
  if (relBack.startsWith('..') || path.isAbsolute(relBack)) {
    throw new Error(`路径越出工程目录：${rel}`);
  }
  return abs;
}

export function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

/** Project-relative POSIX path when `abs` is inside `root`; otherwise the original path (POSIX). */
export function toProjectRelative(root: string, abs: string): string {
  const rel = path.relative(root, abs);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return toPosix(rel);
  return toPosix(abs);
}

export function listSources(data: ProjectFile): string[] {
  return data.groups.flatMap((g) => g.files);
}

export function absOutputDir(projectDir: string, data: ProjectFile, mode: DownloadMode): string {
  return path.resolve(projectDir, data.output.dir, mode);
}

const SKIP_DIRS = new Set(['build', 'out', 'node_modules', 'Drivers', '.git', '.vscode', '.workbuddy', 'obj']);

async function walkSources(dir: string, base: string, out: string[]): Promise<void> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const e of entries) {
    const abs = path.join(dir, e.name);
    const rel = toPosix(path.relative(base, abs));
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      await walkSources(abs, base, out);
    } else if (/\.(c|cc|cpp|s|S)$/.test(e.name)) {
      out.push(rel);
    }
  }
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

function guessDeviceFromProject(sources: string[], ldText: string | null): string {
  const startup = sources.find((s) => /startup.*\.s$/i.test(s));
  if (startup) {
    const lower = startup.toLowerCase();
    if (lower.includes('xb')) return 'STM32F103C8';
    if (lower.includes('xe')) return 'STM32F103RE';
    if (lower.includes('x6')) return 'STM32F103C6';
  }
  if (ldText) {
    const m = /FLASH\s*\([^)]*\)\s*:\s*ORIGIN\s*=\s*0x08000000\s*,\s*LENGTH\s*=\s*(\d+)\s*K/i.exec(ldText);
    if (m) {
      const kb = Number(m[1]);
      const map: Record<number, string> = { 16: 'STM32F103C4', 32: 'STM32F103C6', 64: 'STM32F103C8', 128: 'STM32F103CB', 256: 'STM32F103RC', 384: 'STM32F103RD', 512: 'STM32F103RE' };
      if (map[kb]) return map[kb];
    }
  }
  return 'STM32F103C8';
}

/**
 * Build a `.mkproj` description from an existing Cube-style directory
 * (Core/Src, Core/Startup, Drivers/CMSIS, *.ld) without modifying anything.
 */
export async function importCubeProject(dir: string, opts: { name?: string; device?: string; defaultMode?: DownloadMode } = {}): Promise<ProjectFile> {
  const files: string[] = [];
  await walkSources(dir, dir, files);
  if (files.length === 0) throw new Error('该目录下没有找到 .c/.cpp/.s 源文件');

  const includes: string[] = [];
  const includeCandidates = ['Core/Inc', 'Drivers/CMSIS/Device/ST/STM32F1xx/Include', 'Drivers/CMSIS/Include', 'Inc', 'User/Inc'];
  for (const rel of includeCandidates) {
    if (await exists(path.join(dir, rel))) includes.push(rel);
  }

  const entries = await fs.readdir(dir, { withFileTypes: true });
  const ldFiles = entries.filter((e) => e.isFile() && /\.ld$/i.test(e.name)).map((e) => e.name).sort();
  let flashLd = ldFiles.find((f) => /flash/i.test(f)) ?? ldFiles[0];
  let sramLd = ldFiles.find((f) => /sram|ram/i.test(f));
  if (!flashLd) throw new Error('该目录下没有找到链接脚本（*.ld）');
  if (sramLd === flashLd) sramLd = undefined;

  const ldText = await fs.readFile(path.join(dir, flashLd), 'utf8').catch(() => null);
  const deviceId = opts.device ?? guessDeviceFromProject(files, ldText);
  const device = getDevice(deviceId);
  if (!device) throw new Error(`无法识别芯片型号：${deviceId}`);

  const name = opts.name ?? path.basename(dir).replace(/[^A-Za-z0-9_-]/g, '_') ?? 'project';

  let outName = 'firmware';
  try {
    const buildFiles = await fs.readdir(path.join(dir, 'build'));
    const elf = buildFiles.find((f) => f.endsWith('.elf'));
    if (elf) outName = elf.replace(/\.elf$/i, '');
  } catch {
    // no build dir yet
  }

  // Group by parent directory (e.g. Core/Src, Core/Startup).
  const groupMap = new Map<string, string[]>();
  for (const f of files) {
    const parent = toPosix(path.dirname(f));
    const key = parent === '.' ? 'Source' : parent;
    if (!groupMap.has(key)) groupMap.set(key, []);
    groupMap.get(key)!.push(f);
  }

  const ldFlags = [...DEFAULT_LD_FLAGS];
  if (ldText && /\.data\s*:/.test(ldText) && !/-specs=nosys\.specs/.test(ldFlags.join(' '))) {
    // Keep the template default: nosys.specs is only added by users who need libc stdio.
  }

  const base = createProjectFile(name, device.id, {
    groups: [...groupMap.entries()].map(([gname, gfiles]) => ({ name: gname, files: gfiles })),
    includes,
    linker: { flash: flashLd, ...(sramLd ? { sram: sramLd } : {}) },
    ldFlags,
    output: { name: outName, dir: 'build' },
    download: { ...(defaultDownloadConfig(opts.defaultMode ?? 'flash')) }
  });
  return base;
}

export function deviceChoices(): string[] {
  return listDevices().map((d) => d.id);
}
