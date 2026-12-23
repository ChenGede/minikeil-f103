import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { DownloadMode, ProjectFile, ProjectManifest } from '../../shared/types';
import { absOutputDir, listSources, toPosix } from '../core/projectStore';

export function manifestPath(projectDir: string, project: ProjectFile, mode: DownloadMode): string {
  return path.join(absOutputDir(projectDir, project, mode), 'manifest.json');
}

export function configHash(project: ProjectFile, mode: DownloadMode): string {
  const relevant = {
    mode,
    device: project.device,
    groups: project.groups,
    includes: project.includes,
    defines: project.defines,
    linker: project.linker,
    cFlags: project.cFlags,
    ldFlags: project.ldFlags,
    output: project.output,
    memory: project.memory
  };
  return createHash('sha256').update(JSON.stringify(relevant)).digest('hex');
}

export async function fileSha256(file: string): Promise<string> {
  const data = await fs.readFile(file);
  return createHash('sha256').update(data).digest('hex');
}

export async function readManifest(projectDir: string, project: ProjectFile, mode: DownloadMode): Promise<ProjectManifest | undefined> {
  try {
    const text = await fs.readFile(manifestPath(projectDir, project, mode), 'utf8');
    return JSON.parse(text) as ProjectManifest & { configHash?: string };
  } catch {
    return undefined;
  }
}

export interface Freshness {
  fresh: boolean;
  reason?: string;
  manifest?: ProjectManifest;
}

/** True when build/<mode>/manifest.json matches the current sources, config and files on disk. */
export async function checkFreshness(projectDir: string, project: ProjectFile, mode: DownloadMode, deviceId: string): Promise<Freshness> {
  const manifest = (await readManifest(projectDir, project, mode)) as (ProjectManifest & { configHash?: string }) | undefined;
  if (!manifest) return { fresh: false, reason: '尚未构建' };
  if (manifest.mode !== mode) return { fresh: false, reason: '产物不是当前下载模式的' };
  if (manifest.device !== deviceId) return { fresh: false, reason: '芯片型号已变更' };
  if (manifest.configHash && manifest.configHash !== configHash(project, mode)) return { fresh: false, reason: '工程配置已变更' };

  const elfAbs = path.resolve(projectDir, manifest.elf);
  const binAbs = manifest.bin ? path.resolve(projectDir, manifest.bin) : undefined;
  let elfStat;
  try {
    elfStat = await fs.stat(elfAbs);
  } catch {
    return { fresh: false, reason: '映像文件缺失' };
  }
  if (binAbs) {
    try {
      const st = await fs.stat(binAbs);
      if (st.size !== manifest.size) return { fresh: false, reason: '产物大小不一致' };
      if ((await fileSha256(binAbs)) !== manifest.sha256) return { fresh: false, reason: '产物校验和不一致' };
    } catch {
      return { fresh: false, reason: '二进制产物缺失' };
    }
  }

  // Sources and linker script must not be newer than the ELF.
  const watched = [
    ...listSources(project).map((rel) => path.resolve(projectDir, rel)),
    project.linker.flash ? path.resolve(projectDir, project.linker.flash) : '',
    project.linker.sram ? path.resolve(projectDir, project.linker.sram) : ''
  ].filter(Boolean);
  for (const f of watched) {
    try {
      const st = await fs.stat(f);
      if (st.mtimeMs > elfStat.mtimeMs + 1) return { fresh: false, reason: `源文件已修改：${toPosix(path.relative(projectDir, f))}` };
    } catch {
      return { fresh: false, reason: '源文件缺失' };
    }
  }
  return { fresh: true, manifest };
}
