import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../src/main/build/buildAll';
import { getDevice } from '../../src/main/core/deviceDb';
import { buildPinConfig, normalizePinSettings, usesStdPeriphLibrary } from '../../src/main/core/pinConfig';
import { loadProjectFile, parseProjectText } from '../../src/main/core/projectStore';
import { locateToolchainPaths, resolveExecutables } from '../../src/main/core/toolchainLocator';
import type { PinSetting, ProjectFile } from '../../src/shared/types';

const WORKSPACE = path.resolve(__dirname, '../../..');
const STDP_TEMPLATE = path.resolve(__dirname, '../../resources/templates/stm32f103-stdperiph');
const MIN_TEMPLATE = path.resolve(__dirname, '../../resources/templates/stm32f103-min');

let exe: ReturnType<typeof resolveExecutables>;
const tempDirs: string[] = [];

async function prepareProject(templateDir: string, tplVars: { name: string; device: string }): Promise<{ dir: string; project: ProjectFile; mkproj: string }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'minikeil-pinout-'));
  tempDirs.push(dir);
  for (const item of await fs.readdir(templateDir)) {
    if (item === 'project.mkproj.tpl') continue;
    await fs.cp(path.join(templateDir, item), path.join(dir, item), { recursive: true });
  }
  const tpl = await fs.readFile(path.join(templateDir, 'project.mkproj.tpl'), 'utf8');
  const text = tpl.replace(/\{\{NAME\}\}/g, tplVars.name).replace(/\{\{DEVICE\}\}/g, tplVars.device);
  expect(parseProjectText(text).problems).toEqual([]);
  const mkproj = path.join(dir, `${tplVars.name}.mkproj`);
  await fs.writeFile(mkproj, text, 'utf8');
  const state = await loadProjectFile(mkproj);
  return { dir, project: state.data, mkproj };
}

async function applyGeneration(dir: string, project: ProjectFile, pins: Record<string, PinSetting>): Promise<ProjectFile> {
  const stdPeriph = usesStdPeriphLibrary(project);
  const res = buildPinConfig(project.device, pins, { stdPeriph });
  expect(res.ok).toBe(true);
  if (!res.ok) throw new Error(res.error);
  for (const f of res.files) {
    const abs = path.join(dir, f.rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, f.content, 'utf8');
  }
  const data: ProjectFile = JSON.parse(JSON.stringify(project));
  data.pinout = { pins: normalizePinSettings(pins) };
  if (!data.includes.includes('Core/Inc')) data.includes.push('Core/Inc');
  data.groups.push({ name: 'Pin Config', files: ['Core/Src/pin_config.c'] });
  const mkproj = path.join(dir, `${data.name}.mkproj`);
  await fs.writeFile(mkproj, JSON.stringify(data, null, 2) + '\n', 'utf8');
  return (await loadProjectFile(mkproj)).data;
}

beforeAll(() => {
  exe = resolveExecutables(locateToolchainPaths({ roots: [WORKSPACE] }));
}, 60000);

afterAll(async () => {
  for (const dir of tempDirs) await fs.rm(dir, { recursive: true, force: true });
});

describe('integration: generated pin_config compiles in a StdPeriph project', () => {
  it('builds Flash and SRAM images with StdPeriph-generated pin_config.c', async () => {
    const { dir, project } = await prepareProject(STDP_TEMPLATE, { name: 'pinout-stdp', device: 'STM32F103C8' });
    expect(usesStdPeriphLibrary(project)).toBe(true);
    const next = await applyGeneration(dir, project, {
      PB12: { mode: 'out_pp', speed: '2MHz', initial: 'high', label: 'BUZZER' },
      PA0: { mode: 'in_pu', label: 'KEY1' },
      PA9: { mode: 'af_pp', speed: '50MHz', signal: 'USART1_TX', label: 'UART1_TX' },
      PA4: { mode: 'analog' }
    });
    const configC = await fs.readFile(path.join(dir, 'Core/Src/pin_config.c'), 'utf8');
    expect(configC).toContain('GPIO_Mode_Out_PP');
    expect(configC).toContain('GPIO_SetBits(GPIOB, GPIO_Pin_12);');

    for (const mode of ['flash', 'sram'] as const) {
      const outcome = await buildAll({ projectDir: dir, project: next, device: getDevice('STM32F103C8')!, mode, toolchain: exe });
      const s = outcome.summary;
      expect(s.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      expect(s.ok).toBe(true);
      const obj = path.join(dir, 'build', mode, 'obj', 'pin_config.c.o');
      expect((await fs.stat(obj)).size).toBeGreaterThan(0);
    }
  }, 180000);
});

describe('integration: generated pin_config compiles in a CMSIS-only (min) project', () => {
  it('builds Flash with register-level generated pin_config.c', async () => {
    const { dir, project } = await prepareProject(MIN_TEMPLATE, { name: 'pinout-min', device: 'STM32F103C8' });
    expect(usesStdPeriphLibrary(project)).toBe(false);
    const next = await applyGeneration(dir, project, {
      PC13: { mode: 'out_pp', speed: '2MHz', initial: 'low', label: 'LED' },
      PA9: { mode: 'af_pp', speed: '50MHz', signal: 'USART1_TX' },
      PA10: { mode: 'in_pu' }
    });
    const configC = await fs.readFile(path.join(dir, 'Core/Src/pin_config.c'), 'utf8');
    expect(configC).toContain('RCC->APB2ENR |= RCC_APB2ENR_IOPAEN | RCC_APB2ENR_IOPCEN;');
    expect(configC).toContain('GPIOC->CRH = (GPIOC->CRH & ~0x00F00000UL) | 0x00200000UL;');

    const outcome = await buildAll({ projectDir: dir, project: next, device: getDevice('STM32F103C8')!, mode: 'flash', toolchain: exe });
    const s = outcome.summary;
    expect(s.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(s.ok).toBe(true);
    const obj = path.join(dir, 'build', 'flash', 'obj', 'pin_config.c.o');
    expect((await fs.stat(obj)).size).toBeGreaterThan(0);
  }, 180000);
});
