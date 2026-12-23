import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { BuildSummary, Diagnostic, DownloadMode, ImageInfo, ProjectFile, ProjectManifest } from '../../shared/types';
import type { DeviceProfile } from '../core/deviceDb';
import { absOutputDir, listSources, toProjectRelative } from '../core/projectStore';
import type { Runner } from '../core/processRunner';
import type { ResolvedExecutables } from '../core/toolchainLocator';
import { inspectImage } from './artifacts';
import { validateMemoryLayout } from '../../shared/memoryLayout';
import { compileFile, objectFileName, objectAbsPath } from './compiler';
import { checkFlashImage, checkSramImage } from '../download/imageCheck';
import { linkImage, outputPaths } from './linker';
import { configHash, manifestPath } from './manifest';

export interface BuildAllParams {
  projectDir: string;
  project: ProjectFile;
  device: DeviceProfile;
  mode: DownloadMode;
  toolchain: ResolvedExecutables;
  signal?: AbortSignal;
  onLine?: (line: string) => void;
  runner?: Runner;
}

export interface BuildAllOutcome {
  summary: BuildSummary;
  manifest?: ProjectManifest;
  image?: ImageInfo;
}

/** Assign unique object names so two sources with the same basename never collide. */
export function uniqueObjectNames(sources: string[]): Map<string, string> {
  const used = new Set<string>();
  const map = new Map<string, string>();
  for (const src of sources) {
    const base = objectFileName(src);
    let name = base;
    let i = 2;
    while (used.has(name.toLowerCase())) {
      name = base.replace(/\.o$/, `-${i}.o`);
      i++;
    }
    used.add(name.toLowerCase());
    map.set(src, name);
  }
  return map;
}

export async function buildAll(params: BuildAllParams): Promise<BuildAllOutcome> {
  const { projectDir, project, device, mode, toolchain, signal, onLine, runner } = params;
  const started = Date.now();
  const diagnostics: Diagnostic[] = [];
  const out = outputPaths(projectDir, project, mode);
  const fail = (message: string, errorCode: BuildSummary['errorCode']): BuildAllOutcome => ({
    summary: { ok: false, mode, diagnostics, durationMs: Date.now() - started, errorCode, message }
  });

  try {
    await fs.mkdir(path.join(out.dir, 'obj'), { recursive: true });
  } catch (err) {
    return fail(`无法创建输出目录：${err instanceof Error ? err.message : String(err)}`, 'E_BUILD_FAILED');
  }

  const sources = listSources(project);
  if (sources.length === 0) {
    diagnostics.push({ file: '', line: 0, severity: 'error', message: '工程中没有源文件', source: 'driver' });
    return fail('工程中没有源文件', 'E_BUILD_FAILED');
  }

  if (project.memory) {
    const memProblems = validateMemoryLayout(project.memory, device);
    if (memProblems.length) {
      const message = `内存布局无效：${memProblems.join('；')}`;
      diagnostics.push({ file: '', line: 0, severity: 'error', message, source: 'driver' });
      return fail(message, 'E_BUILD_FAILED');
    }
  }

  const names = uniqueObjectNames(sources);
  const objects: string[] = [];

  // 1. Compile every source (stop at the first file that fails, like the reference build script).
  for (const srcRel of sources) {
    if (signal?.aborted) return fail('构建已取消', 'E_CANCELLED');
    const objAbs = path.join(out.dir, 'obj', names.get(srcRel)!);
    const res = await compileFile({
      projectDir,
      project,
      device,
      mode,
      gcc: toolchain.gcc,
      srcRel,
      objAbs,
      runner,
      signal,
      onLine
    });
    diagnostics.push(...res.diagnostics);
    if (!res.ok) {
      if (signal?.aborted) return fail('构建已取消', 'E_CANCELLED');
      const first = res.diagnostics.find((d) => d.severity === 'error');
      return fail(first ? `编译失败：${first.file || srcRel}${first.line ? `:${first.line}` : ''} ${first.message}` : `编译失败：${srcRel}`, 'E_BUILD_FAILED');
    }
    objects.push(objAbs);
  }

  // 2. Link.
  const link = await linkImage({
    projectDir,
    project,
    mode,
    gcc: toolchain.gcc,
    objcopy: toolchain.objcopy,
    objects,
    runner,
    signal,
    onLine
  });
  diagnostics.push(...link.diagnostics);
  if (!link.ok || !link.elf || !link.bin) {
    if (signal?.aborted) return fail('构建已取消', 'E_CANCELLED');
    const first = link.diagnostics.find((d) => d.severity === 'error');
    return {
      summary: {
        ok: false,
        mode,
        diagnostics,
        memory: link.memory,
        durationMs: Date.now() - started,
        errorCode: 'E_BUILD_FAILED',
        message: first ? `链接失败：${first.message}` : '链接失败'
      }
    };
  }

  // 3. Inspect the ELF and validate it against the target chip.
  const image = await inspectImage({ elfPath: link.elf, readelf: toolchain.readelf, objdump: toolchain.objdump }, runner);
  if (!image) {
    diagnostics.push({ file: '', line: 0, severity: 'error', message: '无法解析 ELF 产物（readelf/objdump 失败）', source: 'driver' });
    return fail('无法解析 ELF 产物', 'E_BUILD_FAILED');
  }
  const rangeCheck = mode === 'sram' ? checkSramImage(image, device) : checkFlashImage(image, device, project.memory);
  if (!rangeCheck.ok) {
    diagnostics.push({ file: '', line: 0, severity: 'error', message: rangeCheck.message, source: 'driver' });
    return {
      summary: {
        ok: false,
        mode,
        diagnostics,
        memory: link.memory,
        durationMs: Date.now() - started,
        errorCode: rangeCheck.code,
        message: rangeCheck.message
      }
    };
  }

  // 4. Write build/<mode>/manifest.json.
  const binStat = await fs.stat(link.bin);
  const manifest: ProjectManifest & { configHash: string } = {
    mode,
    elf: toProjectRelative(projectDir, link.elf),
    bin: toProjectRelative(projectDir, link.bin),
    hex: link.hex ? toProjectRelative(projectDir, link.hex) : undefined,
    size: binStat.size,
    sha256: await sha256File(link.bin),
    device: device.id,
    linkerScript: (mode === 'sram' ? project.linker.sram : project.linker.flash) ?? '',
    builtAt: new Date().toISOString(),
    configHash: configHash(project, mode)
  };
  await fs.writeFile(manifestPath(projectDir, project, mode), JSON.stringify(manifest, null, 2), 'utf8');

  return {
    summary: {
      ok: true,
      mode,
      diagnostics,
      memory: link.memory,
      elf: link.elf,
      hex: link.hex,
      bin: link.bin,
      map: link.map,
      durationMs: Date.now() - started
    },
    manifest,
    image
  };
}

async function sha256File(file: string): Promise<string> {
  const { createHash } = await import('node:crypto');
  const data = await fs.readFile(file);
  return createHash('sha256').update(data).digest('hex');
}

export { objectAbsPath, absOutputDir };
