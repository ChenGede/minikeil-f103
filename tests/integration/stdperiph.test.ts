import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../src/main/build/buildAll';
import { getDevice } from '../../src/main/core/deviceDb';
import { loadProjectFile, parseProjectText } from '../../src/main/core/projectStore';
import { locateToolchainPaths, resolveExecutables } from '../../src/main/core/toolchainLocator';
import type { ProjectFile, ProjectState } from '../../src/shared/types';

const WORKSPACE = path.resolve(__dirname, '../../..');
const TEMPLATE = path.resolve(__dirname, '../../resources/templates/stm32f103-stdperiph');

let tmp = '';
let state: ProjectState;
let project: ProjectFile;
let exe: ReturnType<typeof resolveExecutables>;

beforeAll(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'minikeil-stdperiph-'));
  // Mirror AppController.newProject({ template: 'stdperiph' }): copy every template entry
  // except the project template, then render the placeholders and load the result.
  for (const item of await fs.readdir(TEMPLATE)) {
    if (item === 'project.mkproj.tpl') continue;
    await fs.cp(path.join(TEMPLATE, item), path.join(tmp, item), { recursive: true });
  }
  const tpl = await fs.readFile(path.join(TEMPLATE, 'project.mkproj.tpl'), 'utf8');
  const text = tpl.replace(/\{\{NAME\}\}/g, 'stdperiph-demo').replace(/\{\{DEVICE\}\}/g, 'STM32F103C8');
  const parsed = parseProjectText(text);
  expect(parsed.problems).toEqual([]);
  expect(parsed.data).toBeDefined();
  const mkproj = path.join(tmp, 'stdperiph-demo.mkproj');
  await fs.writeFile(mkproj, text, 'utf8');
  state = await loadProjectFile(mkproj);
  project = state.data;
  const paths = locateToolchainPaths({ roots: [WORKSPACE] });
  exe = resolveExecutables(paths);
}, 60000);

afterAll(async () => {
  if (tmp) await fs.rm(tmp, { recursive: true, force: true });
});

describe('integration: StdPeriph template project builds with the bundled toolchain', () => {
  it('renders a valid project file with the StdPeriph files, includes and defines', () => {
    expect(project.defines).toEqual(['USE_STDPERIPH_DRIVER', 'STM32F10X_MD']);
    expect(project.includes).toContain('Libraries/STM32F10x_StdPeriph_Driver/inc');
    expect(project.includes).toContain('Libraries/CMSIS/CM3/CoreSupport');
    expect(project.includes).toContain('Libraries/CMSIS/CM3/DeviceSupport/ST/STM32F10x');
    const files = project.groups.flatMap((g) => g.files);
    expect(files).toContain('Core/Src/main.c');
    expect(files).toContain('Core/Src/stm32f10x_it.c');
    expect(files).toContain('Core/Startup/startup_stm32f10x_md.s');
    expect(files).toContain('Libraries/STM32F10x_StdPeriph_Driver/src/stm32f10x_gpio.c');
    expect(files).toContain('Libraries/CMSIS/CM3/CoreSupport/core_cm3.c');
  });

  it('builds the Flash variant end to end without errors', async () => {
    const outcome = await buildAll({
      projectDir: tmp,
      project,
      device: getDevice('STM32F103C8')!,
      mode: 'flash',
      toolchain: exe
    });
    const s = outcome.summary;
    expect(s.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(s.ok).toBe(true);
    expect(s.memory?.flashTotal).toBe(64 * 1024);
    expect(s.memory?.ramTotal).toBe(20 * 1024);
    expect(s.memory?.flashUsed).toBeGreaterThan(500);
    expect(s.memory?.flashUsed).toBeLessThan(16 * 1024);
    expect(outcome.image?.initialSp).toBe(0x20005000);
    expect((outcome.image!.resetHandler & 1) === 1).toBe(true);
    expect(outcome.manifest?.mode).toBe('flash');
  }, 120000);

  it('builds the SRAM variant: all segments inside 20 KiB RAM and reset handler in RAM', async () => {
    const outcome = await buildAll({
      projectDir: tmp,
      project,
      device: getDevice('STM32F103C8')!,
      mode: 'sram',
      toolchain: exe
    });
    const s = outcome.summary;
    expect(s.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(s.ok).toBe(true);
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
  }, 120000);
});
