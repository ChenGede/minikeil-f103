import { describe, expect, it } from 'vitest';
import { checkFlashImage, checkSramImage } from '../../src/main/download/imageCheck';
import { getDevice } from '../../src/main/core/deviceDb';
import type { ImageInfo } from '../../src/shared/types';

const c8 = getDevice('STM32F103C8')!;

function image(partial: Partial<ImageInfo>): ImageInfo {
  return {
    entry: 0x20000101,
    segments: [],
    initialSp: 0x20005000,
    resetHandler: 0x20000101,
    totalLoadSize: 0,
    ...partial
  };
}

describe('checkSramImage (SRAM capacity boundaries)', () => {
  it('accepts a small image linked at 0x20000000', () => {
    const r = checkSramImage(
      image({
        segments: [
          { lma: 0x20000000, vma: 0x20000000, filesz: 0x394, memsz: 0x394, flags: 'RWE' },
          { lma: 0x20000394, vma: 0x20000394, filesz: 0, memsz: 0x604, flags: 'RW' }
        ]
      }),
      c8
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.limitBytes).toBe(20 * 1024);
      expect(r.requiredBytes).toBe(0x394 + 0x604);
    }
  });

  it('accepts an image that exactly fills 20 KiB', () => {
    const r = checkSramImage(
      image({ segments: [{ lma: 0x20000000, vma: 0x20000000, filesz: 0, memsz: 20 * 1024, flags: 'RW' }] }),
      c8
    );
    expect(r.ok).toBe(true);
  });

  it('rejects an image one byte over 20 KiB with exact numbers', () => {
    const r = checkSramImage(
      image({ segments: [{ lma: 0x20000000, vma: 0x20000000, filesz: 0, memsz: 20 * 1024 + 1, flags: 'RW' }] }),
      c8
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe('E_SRAM_OVERFLOW');
      expect(r.message).toContain('20481');
      expect(r.message).toContain('20480');
    }
  });

  it('rejects segments starting below 0x20000000', () => {
    const r = checkSramImage(
      image({ segments: [{ lma: 0x1ffffff0, vma: 0x1ffffff0, filesz: 0, memsz: 0x20, flags: 'RW' }] }),
      c8
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('E_IMAGE_OUT_OF_RANGE');
  });

  it('rejects a Flash-layout image (LMA 0x08000000) with a clear hint', () => {
    const r = checkSramImage(
      image({
        segments: [
          { lma: 0x08000000, vma: 0x08000000, filesz: 0x394, memsz: 0x394, flags: 'RWE' },
          { lma: 0x08000394, vma: 0x20000000, filesz: 0x4, memsz: 0x24, flags: 'RW' }
        ],
        initialSp: 0x20005000,
        resetHandler: 0x080002c9
      }),
      c8
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe('E_IMAGE_OUT_OF_RANGE');
      expect(r.message).toMatch(/Flash|SRAM/);
    }
  });

  it('rejects bad initial SP or non-Thumb reset vector', () => {
    const base = { segments: [{ lma: 0x20000000, vma: 0x20000000, filesz: 0x100, memsz: 0x100, flags: 'RWE' }] };
    expect(checkSramImage(image({ ...base, initialSp: 0x08005000 }), c8).ok).toBe(false);
    expect(checkSramImage(image({ ...base, initialSp: 0x20005001 }), c8).ok).toBe(false);
    expect(checkSramImage(image({ ...base, resetHandler: 0x20000100 }), c8).ok).toBe(false);
    expect(checkSramImage(image({ ...base, resetHandler: 0x080002c9 }), c8).ok).toBe(false);
  });

  it('caps at 48 KiB for high-density STM32F103RC', () => {
    const rc = getDevice('STM32F103RC')!;
    const seg = (size: number) => ({ lma: 0x20000000, vma: 0x20000000, filesz: 0, memsz: size, flags: 'RW' });
    expect(checkSramImage(image({ segments: [seg(48 * 1024)] }), rc).ok).toBe(true);
    expect(checkSramImage(image({ segments: [seg(48 * 1024 + 1)] }), rc).ok).toBe(false);
  });
});

describe('checkFlashImage', () => {
  it('accepts an image inside 64 KiB', () => {
    const r = checkFlashImage(
      image({
        segments: [
          { lma: 0x08000000, vma: 0x08000000, filesz: 0x394, memsz: 0x394, flags: 'RWE' },
          { lma: 0x08000394, vma: 0x20000000, filesz: 0x4, memsz: 0x24, flags: 'RW' }
        ],
        initialSp: 0x20005000,
        resetHandler: 0x080002c9
      }),
      c8
    );
    expect(r.ok).toBe(true);
  });

  it('rejects an image crossing the 64 KiB flash end', () => {
    const r = checkFlashImage(
      image({ segments: [{ lma: 0x0800f000, vma: 0x0800f000, filesz: 0x2000, memsz: 0x2000, flags: 'RWE' }] }),
      c8
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('E_IMAGE_OUT_OF_RANGE');
  });

  it('validates against a configured IROM layout when provided', () => {
    const layout = {
      flash: { origin: 0x08004000, size: 32 * 1024 },
      ram: { origin: 0x20000000, size: 20 * 1024 }
    };
    const good = checkFlashImage(
      image({
        segments: [
          { lma: 0x08004000, vma: 0x08004000, filesz: 0x500, memsz: 0x500, flags: 'RWE' },
          { lma: 0x08004500, vma: 0x20000000, filesz: 0x10, memsz: 0x20, flags: 'RW' }
        ],
        resetHandler: 0x08004201
      }),
      c8,
      layout
    );
    expect(good.ok).toBe(true);
    if (good.ok) {
      expect(good.limitBytes).toBe(32 * 1024);
      expect(good.requiredBytes).toBe(0x510);
    }

    const below = checkFlashImage(
      image({ segments: [{ lma: 0x08000000, vma: 0x08000000, filesz: 0x500, memsz: 0x500, flags: 'RWE' }] }),
      c8,
      layout
    );
    expect(below.ok).toBe(false);
    if (!below.ok) {
      expect(below.code).toBe('E_IMAGE_OUT_OF_RANGE');
      expect(below.message).toContain('配置的 IROM 区域');
      expect(below.message).toContain('32 KiB');
      expect(below.message).toContain('0x08004000');
      expect(below.message).toContain('0x0800bfff');
      expect(below.message).toContain('芯片物理 Flash 为 64 KiB');
    }

    const above = checkFlashImage(
      image({ segments: [{ lma: 0x0800b800, vma: 0x0800b800, filesz: 0x900, memsz: 0x900, flags: 'RWE' }] }),
      c8,
      layout
    );
    expect(above.ok).toBe(false);
    if (!above.ok) expect(above.message).toContain('配置的 IROM 区域');
  });
});
