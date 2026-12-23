import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { importCubeProject, loadProjectFile, parseProjectText, resolveInside, validateProject } from '../../src/main/core/projectStore';
import { Mutex } from '../../src/main/core/mutex';
import { uniqueObjectNames } from '../../src/main/build/buildAll';
import { parseReadelfProgramHeaders, parseVectorWords } from '../../src/main/build/artifacts';

const SAMPLE_DIR = path.resolve(__dirname, '../../samples/stm32-pc13');

describe('project file schema', () => {
  it('parses the bundled sample .mkproj', async () => {
    const state = await loadProjectFile(path.join(SAMPLE_DIR, 'stm32-pc13.mkproj'));
    expect(state.valid).toBe(true);
    expect(state.data.device).toBe('STM32F103C8');
    expect(state.data.linker.sram).toBe('STM32F103C8_SRAM.ld');
    expect(state.data.download.mode).toBe('flash');
  });

  it('reports field-level problems for invalid projects', () => {
    const bad = parseProjectText(JSON.stringify({ schemaVersion: 2, name: '', device: 'NOPE', groups: [], includes: [], defines: [], linker: {}, cFlags: [], ldFlags: [], output: { name: 'x', dir: 'build' }, download: {} }));
    expect(bad.ok).toBe(false);
    expect(bad.problems.length).toBeGreaterThan(3);
    expect(bad.problems.join('\n')).toContain('schemaVersion');
    expect(parseProjectText('{ not json').problems[0]).toContain('JSON');
  });

  it('rejects unknown device ids in an otherwise valid file', () => {
    const r = validateProject({
      schemaVersion: 1,
      name: 'x',
      device: 'STM32F407',
      groups: [],
      includes: [],
      defines: [],
      linker: { flash: 'a.ld' },
      cFlags: [],
      ldFlags: [],
      output: { name: 'x', dir: 'build' },
      download: { mode: 'flash', probe: 'stlink', interface: 'swd', adapterSpeedKhz: 1000, sramBoot: 'debugger', autoBuild: true }
    });
    expect(r.ok).toBe(false);
    expect(r.problems.join(' ')).toContain('未知芯片型号');
  });

  it('blocks path escapes out of the project directory', () => {
    expect(() => resolveInside(SAMPLE_DIR, '../outside.c')).toThrow();
    expect(resolveInside(SAMPLE_DIR, 'Core/Src/main.c')).toContain('main.c');
  });

  it('accepts optional memory layout and rejects malformed values', async () => {
    const raw = JSON.parse(await fs.readFile(path.join(SAMPLE_DIR, 'stm32-pc13.mkproj'), 'utf8')) as Record<string, unknown>;
    expect(raw.memory).toBeUndefined();
    expect(parseProjectText(JSON.stringify(raw)).ok).toBe(true);
    const memory = {
      flash: { origin: 0x08004000, size: 32 * 1024 },
      ram: { origin: 0x20000000, size: 20 * 1024 }
    };
    const parsed = parseProjectText(JSON.stringify({ ...raw, memory }));
    expect(parsed.ok).toBe(true);
    expect(parsed.data?.memory).toEqual(memory);
    const bad = parseProjectText(JSON.stringify({ ...raw, memory: { flash: { origin: -1, size: 0 } } }));
    expect(bad.ok).toBe(false);
    expect(bad.problems.join('\n')).toContain('memory');
  });
});

describe('importCubeProject', () => {
  it('imports the stm32-pc13 sample layout without modifying it', async () => {
    const p = await importCubeProject(SAMPLE_DIR, { name: 'imported', defaultMode: 'sram' });
    expect(p.device).toBe('STM32F103C8');
    expect(p.groups.find((g) => g.name === 'Core/Src')?.files).toEqual(['Core/Src/main.c', 'Core/Src/system_stm32f1xx.c', 'Core/Src/uart.c']);
    expect(p.groups.find((g) => g.name === 'Core/Startup')?.files).toEqual(['Core/Startup/startup_stm32f103xb.s']);
    expect(p.includes).toContain('Core/Inc');
    expect(p.linker).toEqual({ flash: 'STM32F103C8_FLASH.ld', sram: 'STM32F103C8_SRAM.ld' });
    expect(p.output.name).toBe('firmware');
    expect(p.download.mode).toBe('sram');
  });
});

describe('Mutex', () => {
  it('serializes concurrent tasks', async () => {
    const m = new Mutex();
    const order: string[] = [];
    const task = (name: string, ms: number) =>
      m.runExclusive(async () => {
        order.push(`${name}:start`);
        await new Promise((r) => setTimeout(r, ms));
        order.push(`${name}:end`);
      });
    await Promise.all([task('a', 30), task('b', 5), task('c', 1)]);
    expect(order).toEqual(['a:start', 'a:end', 'b:start', 'b:end', 'c:start', 'c:end']);
  });
});

describe('uniqueObjectNames', () => {
  it('disambiguates duplicate basenames', () => {
    const m = uniqueObjectNames(['Core/Src/main.c', 'App/main.c', 'Core/Src/uart.c']);
    expect(m.get('Core/Src/main.c')).toBe('main.c.o');
    expect(m.get('App/main.c')).toBe('main.c-2.o');
    expect(m.get('Core/Src/uart.c')).toBe('uart.c.o');
  });
});

describe('ELF text parsing', () => {
  it('parses readelf program headers and entry point', () => {
    const text = [
      'Elf file type is EXEC (Executable file)',
      'Entry point 0x80002c9',
      'There are 3 program headers, starting at offset 52',
      '',
      'Program Headers:',
      '  Type           Offset   VirtAddr   PhysAddr   FileSiz MemSiz  Flg Align',
      '  LOAD           0x001000 0x08000000 0x08000000 0x00394 0x00394 RWE 0x1000',
      '  LOAD           0x002000 0x20000000 0x08000394 0x00004 0x00024 RW  0x1000',
      '  LOAD           0x000024 0x20000024 0x08000398 0x00000 0x00604 RW  0x1000'
    ].join('\n');
    const r = parseReadelfProgramHeaders(text);
    expect(r.entry).toBe(0x080002c9);
    expect(r.segments).toHaveLength(3);
    expect(r.segments[0]).toMatchObject({ vma: 0x08000000, lma: 0x08000000, filesz: 0x394, memsz: 0x394 });
    expect(r.segments[1]).toMatchObject({ vma: 0x20000000, lma: 0x08000394, filesz: 4, memsz: 0x24 });
  });

  it('extracts vector table words (little endian)', () => {
    const text = [
      'build/pc13.elf:     file format elf32-littlearm',
      '',
      'Contents of section .isr_vector:',
      ' 8000000 00500020 c9020008 11030008 11030008  .P..............',
      ' 8000010 11030008 11030008 11030008 00000000  ................',
      'Contents of some other section:',
      ' 8000020 00000000 00000000'
    ].join('\n');
    const words = parseVectorWords(text);
    expect(words[0]).toBe(0x20005000);
    expect(words[1]).toBe(0x080002c9);
  });
});
