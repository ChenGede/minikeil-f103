import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../src/main/build/buildAll';
import { getDevice } from '../../src/main/core/deviceDb';
import { locateToolchainPaths, resolveExecutables } from '../../src/main/core/toolchainLocator';
import { importUvprojxProject } from '../../src/main/core/uvprojxImport';

const WORKSPACE = path.resolve(__dirname, '../..');
const TEMPLATES = path.resolve(__dirname, '../../resources/templates');
const FIXTURE = path.resolve(__dirname, '../fixtures/passwordbox');

let tmp = '';
let exe: ReturnType<typeof resolveExecutables>;
let project: Awaited<ReturnType<typeof importUvprojxProject>>['state']['data'];
let projectRoot = '';

beforeAll(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'minikeil-uvprojx-int-'));
  await fs.cp(FIXTURE, tmp, { recursive: true });
  const imported = await importUvprojxProject(path.join(tmp, 'MDK-ARM', 'PasswordBox.uvprojx'), {
    templatesDir: TEMPLATES,
    defaultMode: 'flash'
  });
  project = imported.state.data;
  projectRoot = imported.projectRoot;
  exe = resolveExecutables(locateToolchainPaths({ roots: [WORKSPACE] }));
}, 60000);

afterAll(async () => {
  if (tmp) await fs.rm(tmp, { recursive: true, force: true });
});

describe('integration: imported Keil project builds with the bundled GCC toolchain', () => {
  it('builds the Flash variant of the PasswordBox Keil project', async () => {
    const outcome = await buildAll({
      projectDir: projectRoot,
      project,
      device: getDevice('STM32F103C8')!,
      mode: 'flash',
      toolchain: exe
    });
    const s = outcome.summary;
    const errors = s.diagnostics.filter((d) => d.severity === 'error');
    console.log(`[uvprojx/flash] ok=${s.ok} flash=${s.memory?.flashUsedText}/${s.memory?.flashTotalText} ram=${s.memory?.ramUsedText}/${s.memory?.ramTotalText} errors=${errors.length}`);
    if (errors.length) console.log(JSON.stringify(errors.slice(0, 5), null, 2));
    expect(errors).toEqual([]);
    expect(s.ok).toBe(true);
    expect(s.memory?.flashTotal).toBe(64 * 1024);
    expect(s.memory?.ramTotal).toBe(20 * 1024);
    expect(s.memory?.flashUsed).toBeGreaterThan(8000);
    expect(s.memory?.flashUsed).toBeLessThan(64 * 1024);
    expect(outcome.image?.initialSp).toBe(0x20005000);
    expect(outcome.manifest?.mode).toBe('flash');
  }, 180000);

  it('builds the SRAM variant too (all segments inside 20 KiB RAM)', async () => {
    const outcome = await buildAll({
      projectDir: projectRoot,
      project,
      device: getDevice('STM32F103C8')!,
      mode: 'sram',
      toolchain: exe
    });
    const s = outcome.summary;
    const errors = s.diagnostics.filter((d) => d.severity === 'error');
    console.log(`[uvprojx/sram] ok=${s.ok} ram=${s.memory?.ramUsedText}/${s.memory?.ramTotalText} errors=${errors.length}`);
    if (errors.length) console.log(JSON.stringify(errors.slice(0, 5), null, 2));
    expect(errors).toEqual([]);
    expect(s.ok).toBe(true);
    const img = outcome.image!;
    for (const seg of img.segments) {
      if (seg.filesz === 0 && seg.memsz === 0) continue;
      expect(seg.vma).toBeGreaterThanOrEqual(0x20000000);
      expect(seg.vma + seg.memsz).toBeLessThanOrEqual(0x20005000);
    }
    expect(img.initialSp).toBe(0x20005000);
    expect(outcome.manifest?.mode).toBe('sram');
  }, 180000);
});
