import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../src/main/build/buildAll';
import { checkFreshness } from '../../src/main/build/manifest';
import { loadProjectFile } from '../../src/main/core/projectStore';
import { getDevice } from '../../src/main/core/deviceDb';
import { locateToolchainPaths, resolveExecutables } from '../../src/main/core/toolchainLocator';
import type { ProjectFile, ProjectState } from '../../src/shared/types';

const WORKSPACE = path.resolve(__dirname, '../../..');
const SAMPLE = path.resolve(__dirname, '../../samples/stm32-pc13');

let tmp = '';
let state: ProjectState;
let project: ProjectFile;
let exe: ReturnType<typeof resolveExecutables>;

beforeAll(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'minikeil-build-'));
  for (const item of ['Core', 'Drivers', 'STM32F103C8_FLASH.ld', 'STM32F103C8_SRAM.ld', 'stm32-pc13.mkproj']) {
    await fs.cp(path.join(SAMPLE, item), path.join(tmp, item), { recursive: true });
  }
  state = await loadProjectFile(path.join(tmp, 'stm32-pc13.mkproj'));
  project = state.data;
  const paths = locateToolchainPaths({ roots: [WORKSPACE, path.resolve(WORKSPACE, 'stm32编译器软件案例')] });
  exe = resolveExecutables(paths);
}, 60000);

afterAll(async () => {
  if (tmp) await fs.rm(tmp, { recursive: true, force: true });
});

describe('integration: real arm-none-eabi-gcc build of the sample project', () => {
  it('builds the Flash variant end to end and writes manifest', async () => {
    const outcome = await buildAll({
      projectDir: tmp,
      project,
      device: getDevice(project.device)!,
      mode: 'flash',
      toolchain: exe
    });
    const s = outcome.summary;
    expect(s.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(s.ok).toBe(true);
    expect(s.elf).toBe(path.join(tmp, 'build', 'flash', 'pc13.elf'));
    expect(s.memory?.flashTotal).toBe(64 * 1024);
    expect(s.memory?.ramTotal).toBe(20 * 1024);
    expect(s.memory?.flashUsed).toBeGreaterThan(500);
    expect(s.memory?.flashUsed).toBeLessThan(4096);
    expect(outcome.image?.initialSp).toBe(0x20005000);
    expect((outcome.image!.resetHandler & 1) === 1).toBe(true);
    expect(outcome.manifest?.mode).toBe('flash');
    for (const f of [s.elf!, s.hex!, s.bin!, s.map!]) await fs.access(f);
    expect((await checkFreshness(tmp, project, 'flash', project.device)).fresh).toBe(true);
  }, 120000);

  it('builds the SRAM variant: all segments inside 20 KiB RAM', async () => {
    const outcome = await buildAll({
      projectDir: tmp,
      project,
      device: getDevice(project.device)!,
      mode: 'sram',
      toolchain: exe
    });
    expect(outcome.summary.ok).toBe(true);
    const img = outcome.image!;
    for (const seg of img.segments) {
      if (seg.filesz === 0 && seg.memsz === 0) continue;
      expect(seg.vma).toBeGreaterThanOrEqual(0x20000000);
      expect(seg.vma + seg.memsz).toBeLessThanOrEqual(0x20005000);
      if (seg.filesz > 0) expect(seg.lma).toBeGreaterThanOrEqual(0x20000000);
    }
    expect(img.initialSp).toBe(0x20005000);
    expect(img.resetHandler).toBeGreaterThanOrEqual(0x20000000);
    expect(img.resetHandler).toBeLessThan(0x20005000);
    expect((img.resetHandler & 1) === 1).toBe(true);
    expect(outcome.manifest?.mode).toBe('sram');
    // Flash and SRAM outputs live in separate directories and do not clobber each other
    await fs.access(path.join(tmp, 'build', 'flash', 'pc13.elf'));
    await fs.access(path.join(tmp, 'build', 'sram', 'pc13.bin'));
    expect((await checkFreshness(tmp, project, 'sram', project.device)).fresh).toBe(true);
  }, 120000);

  it('reports gcc diagnostics with file/line for a syntax error and fails the build', async () => {
    const mainC = path.join(tmp, 'Core', 'Src', 'main.c');
    const original = await fs.readFile(mainC, 'utf8');
    await fs.writeFile(mainC, original.replace('int main(void)\n{', 'int main(void)\n{\n    int broken = ;\n'), 'utf8');
    const outcome = await buildAll({
      projectDir: tmp,
      project,
      device: getDevice(project.device)!,
      mode: 'flash',
      toolchain: exe
    });
    await fs.writeFile(mainC, original, 'utf8');
    expect(outcome.summary.ok).toBe(false);
    expect(outcome.summary.errorCode).toBe('E_BUILD_FAILED');
    const err = outcome.summary.diagnostics.find((d) => d.severity === 'error' && d.file === 'Core/Src/main.c');
    expect(err).toBeDefined();
    expect(err!.line).toBeGreaterThan(0);
  }, 120000);

  it('detects staleness after a source file changes', async () => {
    const mainC = path.join(tmp, 'Core', 'Src', 'main.c');
    const st = await fs.stat(mainC);
    await fs.utimes(mainC, new Date(), new Date(st.mtimeMs + 5000));
    const fresh = await checkFreshness(tmp, project, 'flash', project.device);
    expect(fresh.fresh).toBe(false);
    expect(fresh.reason).toContain('main.c');
  });
});
