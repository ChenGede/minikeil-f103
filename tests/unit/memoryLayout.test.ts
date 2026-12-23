import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  defaultMemoryLayout,
  effectiveMemoryLayout,
  formatHex32,
  formatKb,
  inputsToLayout,
  isDefaultMemoryLayout,
  layoutToInputs,
  memoryLayoutFromLd,
  parseHexAddress,
  parseKbSize,
  parseMemoryLayoutFromLd,
  validateMemoryLayout,
  vtorWarning
} from '../../src/shared/memoryLayout';
import { applyMemoryLayoutToLinkerScript, formatLdLength, patchLinkerScriptText } from '../../src/main/core/memoryLayout';
import { getDevice } from '../../src/main/core/deviceDb';
import { parseProjectText } from '../../src/main/core/projectStore';
import type { MemoryLayout } from '../../src/shared/types';

const TEMPLATE_FLASH_LD = path.resolve(__dirname, '../../resources/templates/stm32f103-stdperiph/STM32F103C8_FLASH.ld');
const SAMPLE_PROJECT = path.resolve(__dirname, '../../samples/stm32-pc13/stm32-pc13.mkproj');
const c8 = getDevice('STM32F103C8')!;
const cb = getDevice('STM32F103CB')!;

const customLayout: MemoryLayout = {
  flash: { origin: 0x08004000, size: 32 * 1024 },
  ram: { origin: 0x20001000, size: 12 * 1024 }
};

describe('memory layout defaults and formatting', () => {
  it('derives defaults from the device profile', () => {
    expect(defaultMemoryLayout(c8)).toEqual({
      flash: { origin: 0x08000000, size: 64 * 1024 },
      ram: { origin: 0x20000000, size: 20 * 1024 }
    });
    expect(defaultMemoryLayout(cb).flash).toEqual({ origin: 0x08000000, size: 128 * 1024 });
    expect(effectiveMemoryLayout(undefined, c8)).toEqual(defaultMemoryLayout(c8));
    expect(isDefaultMemoryLayout(defaultMemoryLayout(c8), c8)).toBe(true);
    expect(isDefaultMemoryLayout(customLayout, c8)).toBe(false);
  });

  it('formats addresses/sizes and parses UI inputs', () => {
    expect(formatHex32(0x08004000)).toBe('0x08004000');
    expect(formatHex32(0x20004fff)).toBe('0x20004fff');
    expect(formatKb(20 * 1024)).toBe('20');
    expect(formatKb(1536)).toBe('1.5');
    expect(formatLdLength(32 * 1024)).toBe('32K');
    expect(formatLdLength(512)).toBe('512');

    expect(parseHexAddress('0x08004000')).toBe(0x08004000);
    expect(parseHexAddress('8004000')).toBe(0x08004000);
    expect(parseHexAddress(' 0X0800C000 ')).toBe(0x0800c000);
    expect(parseHexAddress('0xZZ')).toBeNull();
    expect(parseHexAddress('')).toBeNull();
    expect(parseHexAddress('0x123456789')).toBeNull();

    expect(parseKbSize('64')).toBe(64 * 1024);
    expect(parseKbSize('64 KB')).toBe(64 * 1024);
    expect(parseKbSize('0.5')).toBe(512);
    expect(parseKbSize('0')).toBeNull();
    expect(parseKbSize('-4')).toBeNull();
    expect(parseKbSize('abc')).toBeNull();
  });

  it('converts between layout objects and dialog inputs', () => {
    const inputs = layoutToInputs(customLayout);
    expect(inputs).toEqual({
      flashOrigin: '0x08004000',
      flashSizeKb: '32',
      ramOrigin: '0x20001000',
      ramSizeKb: '12'
    });
    expect(inputsToLayout(inputs)).toEqual({ layout: customLayout, errors: [] });

    const bad = inputsToLayout({ flashOrigin: 'xyz', flashSizeKb: '0', ramOrigin: '0x20000000', ramSizeKb: '-1' });
    expect(bad.layout).toBeUndefined();
    expect(bad.errors).toHaveLength(3);
    expect(bad.errors.join('\n')).toContain('IROM 起始地址');
    expect(bad.errors.join('\n')).toContain('IROM 大小');
    expect(bad.errors.join('\n')).toContain('IRAM 大小');
  });
});

describe('validateMemoryLayout / vtorWarning', () => {
  it('accepts default and valid offset layouts', () => {
    expect(validateMemoryLayout(defaultMemoryLayout(c8), c8)).toEqual([]);
    expect(validateMemoryLayout(customLayout, c8)).toEqual([]);
    expect(validateMemoryLayout({ flash: { origin: 0x08000000, size: 128 * 1024 }, ram: { origin: 0x20000000, size: 20 * 1024 } }, cb)).toEqual([]);
  });

  it('reports out-of-range, unaligned and non-positive regions', () => {
    const tooBig = validateMemoryLayout(
      { flash: { origin: 0x08000000, size: 128 * 1024 }, ram: { origin: 0x20000000, size: 20 * 1024 } },
      c8
    );
    expect(tooBig.join('\n')).toContain('IROM（Flash）');
    expect(tooBig.join('\n')).toContain('超出芯片物理空间');
    expect(tooBig.join('\n')).toContain('0x0800ffff');

    const belowBase = validateMemoryLayout(
      { flash: { origin: 0x08000000, size: 32 * 1024 }, ram: { origin: 0x1ffff000, size: 8 * 1024 } },
      c8
    );
    expect(belowBase.join('\n')).toContain('IRAM（RAM）');
    expect(belowBase.join('\n')).toContain('0x20004fff');

    const unaligned = validateMemoryLayout(
      { flash: { origin: 0x08004002, size: 32 * 1024 + 2 }, ram: { origin: 0x20000000, size: 20 * 1024 } },
      c8
    );
    expect(unaligned.join('\n')).toContain('IROM（Flash） 起始地址');
    expect(unaligned.join('\n')).toContain('4 字节对齐');
    expect(unaligned.join('\n')).toContain('整数倍');

    const empty = validateMemoryLayout(
      { flash: { origin: 0x08000000, size: 0 }, ram: { origin: 0x20000000, size: -4 } },
      c8
    );
    expect(empty).toHaveLength(2);
    expect(empty.join('\n')).toContain('大小必须为正整数');

    const ramTooBig = validateMemoryLayout(
      { flash: { origin: 0x08000000, size: 32 * 1024 }, ram: { origin: 0x20000000, size: 21 * 1024 } },
      c8
    );
    expect(ramTooBig.join('\n')).toContain('IRAM（RAM）');
    expect(ramTooBig).toHaveLength(1);
  });

  it('warns to relocate the vector table only when IROM is offset', () => {
    expect(vtorWarning(defaultMemoryLayout(c8), c8)).toBeNull();
    const w = vtorWarning(customLayout, c8);
    expect(w).toContain('0x08004000');
    expect(w).toContain('SCB->VTOR = 0x08004000');
    expect(w).toContain('向量表');
    expect(w).not.toContain('0x200 字节对齐');

    const unaligned = vtorWarning(
      { flash: { origin: 0x08004100, size: 16 * 1024 }, ram: { origin: 0x20000000, size: 20 * 1024 } },
      c8
    );
    expect(unaligned).toContain('0x200 字节对齐');
  });
});

describe('linker script parsing / patching', () => {
  it('parses FLASH/RAM regions from the bundled ld script and custom syntax', () => {
    const parsed = parseMemoryLayoutFromLd(
      'MEMORY { FLASH (rx) : ORIGIN = 0x08004000, LENGTH = 0x8000\n RAM (xrw) : ORIGIN = 0x20002000, LENGTH = 16K }'
    );
    expect(parsed.flash).toEqual({ origin: 0x08004000, size: 0x8000 });
    expect(parsed.ram).toEqual({ origin: 0x20002000, size: 16 * 1024 });
    expect(memoryLayoutFromLd('no memory here')).toBeUndefined();
    expect(parseMemoryLayoutFromLd('no memory here')).toEqual({});
  });

  it('parses the bundled template linker script', async () => {
    const text = await fs.readFile(TEMPLATE_FLASH_LD, 'utf8');
    expect(memoryLayoutFromLd(text)).toEqual(defaultMemoryLayout(c8));
  });

  it('rewrites only MEMORY, _estack and the RAM comment', async () => {
    const original = await fs.readFile(TEMPLATE_FLASH_LD, 'utf8');
    const res = patchLinkerScriptText(original, customLayout);
    expect(res.ok).toBe(true);
    expect(res.changed).toBe(true);
    expect(res.warnings).toEqual([]);
    const text = res.text!;
    expect(text).toContain('FLASH (rx)      : ORIGIN = 0x08004000, LENGTH = 32K');
    expect(text).toContain('RAM (xrw)       : ORIGIN = 0x20001000, LENGTH = 12K');
    expect(text).toContain('_estack = 0x20004000;');
    expect(text).toContain('end of RAM (12 KiB)');
    expect(text).toContain('ENTRY(Reset_Handler)');
    expect(text).toContain('KEEP(*(.isr_vector))');
    expect(memoryLayoutFromLd(text)).toEqual(customLayout);

    // Applying the same layout again is a no-op.
    const again = patchLinkerScriptText(text, customLayout);
    expect(again.ok).toBe(true);
    expect(again.changed).toBe(false);

    // Chip default layout restores the template content.
    const restored = patchLinkerScriptText(text, defaultMemoryLayout(c8));
    expect(restored.ok).toBe(true);
    expect(restored.text).toBe(original);
  });

  it('patches 128 KiB Flash for STM32F103CB defaults', async () => {
    const original = await fs.readFile(TEMPLATE_FLASH_LD, 'utf8');
    const res = patchLinkerScriptText(original, defaultMemoryLayout(cb));
    expect(res.ok).toBe(true);
    expect(res.text).toContain('FLASH (rx)      : ORIGIN = 0x08000000, LENGTH = 128K');
    expect(res.text).toContain('RAM (xrw)       : ORIGIN = 0x20000000, LENGTH = 20K');
    expect(res.text).toContain('_estack = 0x20005000;');
  });

  it('reports scripts without FLASH/RAM regions and warns when _estack is absent', () => {
    const noMem = patchLinkerScriptText('SECTIONS { .text : { *(.text) } }', customLayout);
    expect(noMem.ok).toBe(false);
    expect(noMem.error).toContain('FLASH 区域');

    const flashOnly = patchLinkerScriptText('MEMORY { FLASH (rx) : ORIGIN = 0x08000000, LENGTH = 64K }', customLayout);
    expect(flashOnly.ok).toBe(false);
    expect(flashOnly.error).toContain('RAM 区域');

    const noStack = patchLinkerScriptText(
      'MEMORY {\n FLASH (rx) : ORIGIN = 0x08000000, LENGTH = 64K\n RAM (xrw) : ORIGIN = 0x20000000, LENGTH = 20K\n}',
      customLayout
    );
    expect(noStack.ok).toBe(true);
    expect(noStack.warnings.join('\n')).toContain('_estack');
    expect(noStack.text).toContain('LENGTH = 32K');
  });

  it('applies a layout to a project linker script on disk', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'minikeil-mem-ld-'));
    try {
      await fs.copyFile(TEMPLATE_FLASH_LD, path.join(dir, 'CUSTOM_FLASH.ld'));
      const project = { linker: { flash: 'CUSTOM_FLASH.ld' } };
      const first = await applyMemoryLayoutToLinkerScript(dir, project, customLayout);
      expect(first).toMatchObject({ ok: true, changed: true });
      const text = await fs.readFile(path.join(dir, 'CUSTOM_FLASH.ld'), 'utf8');
      expect(text).toContain('FLASH (rx)      : ORIGIN = 0x08004000, LENGTH = 32K');
      expect(text).toContain('_estack = 0x20004000;');

      const second = await applyMemoryLayoutToLinkerScript(dir, project, customLayout);
      expect(second).toMatchObject({ ok: true, changed: false });

      const missing = await applyMemoryLayoutToLinkerScript(dir, { linker: { flash: 'NOPE.ld' } }, customLayout);
      expect(missing.ok).toBe(false);
      expect(missing.error).toContain('无法读取 Flash 链接脚本');
      const noLinker = await applyMemoryLayoutToLinkerScript(dir, { linker: { flash: '' } }, customLayout);
      expect(noLinker.ok).toBe(false);
      expect(noLinker.error).toContain('未配置 Flash 链接脚本');
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe('project schema: memory field', () => {
  it('accepts an optional layout and keeps projects without it valid', async () => {
    const raw = JSON.parse(await fs.readFile(SAMPLE_PROJECT, 'utf8')) as Record<string, unknown>;
    expect(raw.memory).toBeUndefined();
    const old = parseProjectText(JSON.stringify(raw));
    expect(old.ok).toBe(true);

    const withMem = parseProjectText(JSON.stringify({ ...raw, memory: customLayout }));
    expect(withMem.ok).toBe(true);
    expect(withMem.data?.memory).toEqual(customLayout);

    const bad = parseProjectText(JSON.stringify({ ...raw, memory: { flash: { origin: -1, size: 0 } } }));
    expect(bad.ok).toBe(false);
    expect(bad.problems.join('\n')).toContain('memory');
  });
});
