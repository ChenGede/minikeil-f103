import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { canLintFile, syntaxLint } from '../../src/main/build/syntaxLint';
import { getDevice } from '../../src/main/core/deviceDb';
import { loadProjectFile, parseProjectText } from '../../src/main/core/projectStore';
import { locateToolchainPaths, resolveExecutables } from '../../src/main/core/toolchainLocator';
import type { ProjectFile } from '../../src/shared/types';

const WORKSPACE = path.resolve(__dirname, '../../..');
const TEMPLATE = path.resolve(__dirname, '../../resources/templates/stm32f103-min');

let tmp = '';
let project: ProjectFile;
let exe: ReturnType<typeof resolveExecutables>;

beforeAll(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'minikeil-lint-'));
  for (const item of await fs.readdir(TEMPLATE)) {
    if (item === 'project.mkproj.tpl') continue;
    await fs.cp(path.join(TEMPLATE, item), path.join(tmp, item), { recursive: true });
  }
  const tpl = await fs.readFile(path.join(TEMPLATE, 'project.mkproj.tpl'), 'utf8');
  const text = tpl.replace(/\{\{NAME\}\}/g, 'lint-demo').replace(/\{\{DEVICE\}\}/g, 'STM32F103C8');
  expect(parseProjectText(text).problems).toEqual([]);
  const mkproj = path.join(tmp, 'lint-demo.mkproj');
  await fs.writeFile(mkproj, text, 'utf8');
  project = (await loadProjectFile(mkproj)).data;
  exe = resolveExecutables(locateToolchainPaths({ roots: [WORKSPACE] }));
}, 60000);

afterAll(async () => {
  if (tmp) await fs.rm(tmp, { recursive: true, force: true });
});

describe('integration: real-time GCC syntax lint', () => {
  it('only lints C/C++ translation units', () => {
    expect(canLintFile('Core/Src/main.c')).toBe(true);
    expect(canLintFile('Core/Src/uart.cpp')).toBe(true);
    expect(canLintFile('Core/Startup/startup.s')).toBe(false);
    expect(canLintFile('Core/Inc/uart.h')).toBe(false);
  });

  it('reports no errors for the clean template buffer without touching the file on disk', async () => {
    const disk = await fs.readFile(path.join(tmp, 'Core/Src/main.c'), 'utf8');
    const res = await syntaxLint({
      projectDir: tmp,
      project,
      device: getDevice('STM32F103C8')!,
      mode: 'flash',
      gcc: exe.gcc,
      rel: 'Core/Src/main.c',
      content: disk
    });
    expect(res.cancelled).toBe(false);
    expect(res.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    await expect(fs.readFile(path.join(tmp, 'Core/Src/main.c'), 'utf8')).resolves.toBe(disk);
  }, 60000);

  it('reports syntax errors with the original project-relative path and line number', async () => {
    const disk = await fs.readFile(path.join(tmp, 'Core/Src/main.c'), 'utf8');
    const broken = `${disk}\nvoid lint_broken(void)\n{\n    int value = ;\n    (void)value;\n}\n`;
    const expectedLine = broken.split('\n').findIndex((l) => l.includes('int value = ;')) + 1;
    const res = await syntaxLint({
      projectDir: tmp,
      project,
      device: getDevice('STM32F103C8')!,
      mode: 'flash',
      gcc: exe.gcc,
      rel: 'Core/Src/main.c',
      content: broken
    });
    expect(res.cancelled).toBe(false);
    const errors = res.diagnostics.filter((d) => d.severity === 'error');
    expect(errors.length).toBeGreaterThan(0);
    const hit = errors.find((d) => d.file === 'Core/Src/main.c' && d.line === expectedLine);
    expect(hit).toBeDefined();
    expect(hit?.message.length).toBeGreaterThan(3);
    // The buffer on disk must stay unchanged (unsaved buffer goes to build/flash/.lint only).
    await expect(fs.readFile(path.join(tmp, 'Core/Src/main.c'), 'utf8')).resolves.toBe(disk);
    // No diagnostic keeps the temporary mirror path.
    expect(res.diagnostics.some((d) => d.file.includes('.lint'))).toBe(false);
  }, 60000);

  it('honours a cancel signal without reporting stale diagnostics', async () => {
    const ac = new AbortController();
    ac.abort();
    const res = await syntaxLint({
      projectDir: tmp,
      project,
      device: getDevice('STM32F103C8')!,
      mode: 'flash',
      gcc: exe.gcc,
      rel: 'Core/Src/main.c',
      content: 'int main(void) { return 0; }',
      signal: ac.signal
    });
    expect(res.cancelled).toBe(true);
    expect(res.diagnostics).toEqual([]);
  }, 30000);
});
