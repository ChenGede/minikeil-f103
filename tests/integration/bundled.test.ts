import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../src/main/build/buildAll';
import { getDevice } from '../../src/main/core/deviceDb';
import { loadProjectFile } from '../../src/main/core/projectStore';
import { locateToolchainPaths, resolveExecutables } from '../../src/main/core/toolchainLocator';
import type { ProjectFile, ProjectState } from '../../src/shared/types';

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const SAMPLE = path.resolve(__dirname, '../../samples/stm32-pc13');
const BUNDLED_TOOLS = path.join(PROJECT_ROOT, '.tools');

let tmp = '';
let project: ProjectFile;
let exe: ReturnType<typeof resolveExecutables>;

/** Verifies the toolchain bundled inside the project/package works without the workspace sample folder. */
describe('integration: bundled GCC + OpenOCD toolchain (standalone)', () => {
  beforeAll(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'minikeil-bundled-'));
    for (const item of ['Core', 'Drivers', 'STM32F103C8_FLASH.ld', 'STM32F103C8_SRAM.ld', 'stm32-pc13.mkproj']) {
      await fs.cp(path.join(SAMPLE, item), path.join(tmp, item), { recursive: true });
    }
    const state: ProjectState = await loadProjectFile(path.join(tmp, 'stm32-pc13.mkproj'));
    project = state.data;
    // Search ONLY below the project root: the workspace copy under stm32编译器软件案例 is not reachable from here.
    const paths = locateToolchainPaths({ roots: [PROJECT_ROOT] });
    expect(paths.gccBinDir?.toLowerCase()).toBe(path.join(BUNDLED_TOOLS, 'gcc', 'bin').toLowerCase());
    expect(paths.openocdExe?.toLowerCase()).toBe(path.join(BUNDLED_TOOLS, 'xpack-openocd', 'bin', 'openocd.exe').toLowerCase());
    exe = resolveExecutables(paths);
  }, 60000);

  afterAll(async () => {
    if (tmp) await fs.rm(tmp, { recursive: true, force: true });
  });

  it('builds Flash and SRAM images with the bundled GCC', async () => {
    for (const mode of ['flash', 'sram'] as const) {
      const outcome = await buildAll({
        projectDir: tmp,
        project,
        device: getDevice(project.device)!,
        mode,
        toolchain: exe
      });
      expect(outcome.summary.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      expect(outcome.summary.ok).toBe(true);
      expect(outcome.summary.memory?.flashTotal).toBe(mode === 'flash' ? 64 * 1024 : 0);
      expect(outcome.summary.memory?.ramTotal).toBe(20 * 1024);
      expect(outcome.manifest?.mode).toBe(mode);
      await fs.access(outcome.summary.bin!);
    }
  }, 60000);
});
