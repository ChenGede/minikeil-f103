import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../src/main/build/buildAll';
import { checkFreshness } from '../../src/main/build/manifest';
import { getDevice } from '../../src/main/core/deviceDb';
import { applyMemoryLayoutToLinkerScript } from '../../src/main/core/memoryLayout';
import { loadProjectFile, saveProjectFile } from '../../src/main/core/projectStore';
import { locateToolchainPaths, resolveExecutables } from '../../src/main/core/toolchainLocator';
import type { MemoryLayout, ProjectFile } from '../../src/shared/types';

const WORKSPACE = path.resolve(__dirname, '../../..');
const MIN_TEMPLATE = path.resolve(__dirname, '../../resources/templates/stm32f103-min');
const c8 = getDevice('STM32F103C8')!;

let exe: ReturnType<typeof resolveExecutables>;
const tempDirs: string[] = [];

async function prepareProject(): Promise<{ dir: string; mkproj: string; project: ProjectFile }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'minikeil-mem-int-'));
  tempDirs.push(dir);
  for (const item of await fs.readdir(MIN_TEMPLATE)) {
    if (item === 'project.mkproj.tpl') continue;
    await fs.cp(path.join(MIN_TEMPLATE, item), path.join(dir, item), { recursive: true });
  }
  const tpl = await fs.readFile(path.join(MIN_TEMPLATE, 'project.mkproj.tpl'), 'utf8');
  const text = tpl.replace(/\{\{NAME\}\}/g, 'memtest').replace(/\{\{DEVICE\}\}/g, 'STM32F103C8');
  const mkproj = path.join(dir, 'memtest.mkproj');
  await fs.writeFile(mkproj, text, 'utf8');
  const state = await loadProjectFile(mkproj);
  return { dir, mkproj, project: state.data };
}

async function applyLayout(dir: string, mkproj: string, project: ProjectFile, layout: MemoryLayout): Promise<ProjectFile> {
  const applied = await applyMemoryLayoutToLinkerScript(dir, project, layout);
  expect(applied.ok).toBe(true);
  expect(applied.changed).toBe(true);
  const next: ProjectFile = { ...JSON.parse(JSON.stringify(project)), memory: layout };
  await saveProjectFile(mkproj, next);
  return next;
}

beforeAll(() => {
  exe = resolveExecutables(locateToolchainPaths({ roots: [WORKSPACE] }));
}, 60000);

afterAll(async () => {
  for (const dir of tempDirs) await fs.rm(dir, { recursive: true, force: true });
});

describe('integration: custom IROM/IRAM memory layout', () => {
  it('builds a Flash image at the offset IROM and resized IRAM, while SRAM mode stays chip-default', async () => {
    const { dir, mkproj, project } = await prepareProject();

    // Baseline build with default layout (64 KiB Flash / 20 KiB RAM).
    const base = await buildAll({ projectDir: dir, project, device: c8, mode: 'flash', toolchain: exe });
    expect(base.summary.ok).toBe(true);
    expect(base.summary.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(base.summary.memory?.flashTotal).toBe(64 * 1024);
    expect(base.summary.memory?.ramTotal).toBe(20 * 1024);
    expect(base.image?.initialSp).toBe(0x20005000);

    // IROM at 0x08004000 (32 KiB), IRAM at 0x20001000 (12 KiB).
    const layout: MemoryLayout = {
      flash: { origin: 0x08004000, size: 32 * 1024 },
      ram: { origin: 0x20001000, size: 12 * 1024 }
    };
    const nextProject = await applyLayout(dir, mkproj, project, layout);
    const stale = await checkFreshness(dir, nextProject, 'flash', 'STM32F103C8');
    expect(stale.fresh).toBe(false);
    expect(stale.reason).toContain('工程配置已变更');

    const outcome = await buildAll({ projectDir: dir, project: nextProject, device: c8, mode: 'flash', toolchain: exe });
    const s = outcome.summary;
    const errors = s.diagnostics.filter((d) => d.severity === 'error');
    if (errors.length) console.log(JSON.stringify(errors.slice(0, 5), null, 2));
    expect(errors).toEqual([]);
    expect(s.ok).toBe(true);
    expect(s.memory?.flashTotal).toBe(32 * 1024);
    expect(s.memory?.ramTotal).toBe(12 * 1024);
    expect(s.memory?.flashUsed).toBeGreaterThan(200);
    expect(s.memory?.flashUsed).toBeLessThan(32 * 1024);

    const img = outcome.image!;
    expect(img.initialSp).toBe(0x20004000); // 0x20001000 + 12 KiB
    expect(img.resetHandler).toBeGreaterThanOrEqual(0x08004000);
    expect(img.resetHandler).toBeLessThan(0x0800c000);
    expect(img.resetHandler & 1).toBe(1);
    expect(img.entry).toBeGreaterThanOrEqual(0x08004000);
    expect(img.entry).toBeLessThan(0x0800c000);
    const loaded = img.segments.filter((seg) => seg.filesz > 0);
    expect(loaded.length).toBeGreaterThan(0);
    for (const seg of img.segments) {
      if (seg.filesz > 0) {
        expect(seg.lma).toBeGreaterThanOrEqual(0x08004000);
        expect(seg.lma + seg.filesz).toBeLessThanOrEqual(0x0800c000);
      }
      if (seg.memsz > 0 && seg.vma >= 0x20000000) {
        expect(seg.vma).toBeGreaterThanOrEqual(0x20001000);
        expect(seg.vma + seg.memsz).toBeLessThanOrEqual(0x20004000);
      }
    }
    expect(loaded.some((seg) => seg.lma === 0x08004000)).toBe(true);
    expect((await checkFreshness(dir, nextProject, 'flash', 'STM32F103C8')).fresh).toBe(true);

    // SRAM mode keeps using the chip-default 0x20000000 / 20 KiB layout.
    const sram = await buildAll({ projectDir: dir, project: nextProject, device: c8, mode: 'sram', toolchain: exe });
    expect(sram.summary.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(sram.summary.ok).toBe(true);
    expect(sram.summary.memory?.ramTotal).toBe(20 * 1024);
    expect(sram.image?.initialSp).toBe(0x20005000);
    for (const seg of sram.image!.segments) {
      if (seg.filesz === 0 && seg.memsz === 0) continue;
      expect(seg.vma).toBeGreaterThanOrEqual(0x20000000);
      expect(seg.vma + seg.memsz).toBeLessThanOrEqual(0x20005000);
    }
  }, 180000);

  it('rejects an invalid layout before compiling anything', async () => {
    const { dir, mkproj, project } = await prepareProject();
    const bad: ProjectFile = {
      ...JSON.parse(JSON.stringify(project)),
      memory: {
        flash: { origin: 0x08000000, size: 128 * 1024 }, // > 64 KiB physical Flash
        ram: { origin: 0x20000000, size: 20 * 1024 }
      }
    };
    await saveProjectFile(mkproj, bad);

    const outcome = await buildAll({ projectDir: dir, project: bad, device: c8, mode: 'flash', toolchain: exe });
    expect(outcome.summary.ok).toBe(false);
    expect(outcome.summary.errorCode).toBe('E_BUILD_FAILED');
    expect(outcome.summary.message).toContain('内存布局无效');
    expect(outcome.summary.diagnostics.some((d) => d.severity === 'error' && d.message.includes('超出芯片物理空间'))).toBe(true);
    await expect(fs.access(path.join(dir, 'build', 'flash', 'memtest.elf'))).rejects.toThrow();
  }, 60000);
});
