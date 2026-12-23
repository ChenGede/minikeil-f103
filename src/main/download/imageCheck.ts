import type { ErrCode, ImageInfo, MemoryLayout } from '../../shared/types';
import type { DeviceProfile } from '../core/deviceDb';
import { formatKb } from '../../shared/memoryLayout';
import { hex } from '../build/artifacts';

export type ImageCheckResult =
  | { ok: true; requiredBytes: number; limitBytes: number }
  | { ok: false; code: ErrCode; message: string };

/**
 * Validate that an image can be downloaded to SRAM:
 *  - every loaded byte (LMA) and every memory byte (VMA) must stay inside
 *    [ramBase, ramBase + ramKb*1024);
 *  - initial SP must be inside RAM;
 *  - reset vector must point into RAM and carry the Thumb bit.
 * Pure function: no probe is touched when it rejects.
 */
export function checkSramImage(image: ImageInfo, device: DeviceProfile): ImageCheckResult {
  const base = device.ramBase;
  const limit = base + device.ramKb * 1024;
  const limitHex = hex(limit - 1);

  let highest = base;
  for (const seg of image.segments) {
    if (seg.filesz === 0 && seg.memsz === 0) continue;

    if (seg.filesz > 0) {
      const lmaEnd = seg.lma + seg.filesz;
      if (seg.lma < base || lmaEnd > limit) {
        // Typical cause: image was linked with the Flash linker script (LMA 0x08000000).
        if (seg.lma < base) {
          return {
            ok: false,
            code: 'E_IMAGE_OUT_OF_RANGE',
            message: `映像的加载地址 ${hex(seg.lma)} 不在 SRAM 范围（${hex(base)}–${limitHex}）内，看起来是按 Flash 布局构建的。请切换到 SRAM 模式并重新构建。`
          };
        }
        return {
          ok: false,
          code: 'E_SRAM_OVERFLOW',
          message: `映像加载数据超出 SRAM：加载区间 ${hex(seg.lma)}–${hex(lmaEnd - 1)}，可用范围 ${hex(base)}–${limitHex}。`
        };
      }
    }

    if (seg.memsz > 0) {
      const end = seg.vma + seg.memsz;
      if (seg.vma < base) {
        return {
          ok: false,
          code: 'E_IMAGE_OUT_OF_RANGE',
          message: `映像段起始地址 ${hex(seg.vma)} 低于 SRAM 基址 ${hex(base)}。请使用 SRAM 链接脚本重新构建。`
        };
      }
      if (end > limit) {
        const need = end - base;
        const avail = device.ramKb * 1024;
        return {
          ok: false,
          code: 'E_SRAM_OVERFLOW',
          message: `SRAM 容量不足：映像需要 ${need} 字节，可用 ${avail} 字节（${device.ramKb} KiB，含栈/堆预留）。建议改用 Flash 模式，或开启 -Os 优化、减少全局缓冲区。`
        };
      }
      if (end > highest) highest = end;
    }
  }

  if (image.initialSp <= base || image.initialSp > limit || (image.initialSp & 3) !== 0) {
    return {
      ok: false,
      code: 'E_IMAGE_OUT_OF_RANGE',
      message: `向量表初始栈指针异常（0x${image.initialSp.toString(16)}）：应位于 SRAM 内且 4 字节对齐。请确认向量表位于映像起始地址。`
    };
  }
  if (image.resetHandler < base || image.resetHandler >= limit || (image.resetHandler & 1) !== 1) {
    return {
      ok: false,
      code: 'E_IMAGE_OUT_OF_RANGE',
      message: `复位向量异常（0x${image.resetHandler.toString(16)}）：应指向 SRAM 内的 Thumb 函数（最低位为 1）。请确认使用 SRAM 链接脚本并已重新构建。`
    };
  }

  return { ok: true, requiredBytes: highest - base, limitBytes: device.ramKb * 1024 };
}

/**
 * Validate that a Flash-layout image stays inside the configured IROM region
 * (or the chip's physical Flash when no custom layout is set).
 */
export function checkFlashImage(image: ImageInfo, device: DeviceProfile, layout?: MemoryLayout): ImageCheckResult {
  const base = layout ? layout.flash.origin : device.flashBase;
  const size = layout ? layout.flash.size : device.flashKb * 1024;
  const limit = base + size;
  let highest = base;
  for (const seg of image.segments) {
    if (seg.filesz === 0) continue;
    if (seg.lma < base || seg.lma + seg.filesz > limit) {
      const scope = layout ? '配置的 IROM 区域' : '芯片 Flash 容量';
      const physical = layout
        ? `；芯片物理 Flash 为 ${device.flashKb} KiB（${hex(device.flashBase)}–${hex(device.flashBase + device.flashKb * 1024 - 1)}）`
        : '';
      return {
        ok: false,
        code: 'E_IMAGE_OUT_OF_RANGE',
        message:
          `映像超出${scope}（${formatKb(size)} KiB，${hex(base)}–${hex(limit - 1)}${physical}）：` +
          `某段加载地址 ${hex(seg.lma)}，长度 ${seg.filesz} 字节。请检查内存布局/链接脚本与芯片型号（${device.id}）。`
      };
    }
    highest = Math.max(highest, seg.lma + seg.filesz);
  }
  return { ok: true, requiredBytes: highest - base, limitBytes: size };
}
