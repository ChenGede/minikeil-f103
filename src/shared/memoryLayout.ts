/**
 * IROM / IRAM memory layout helpers shared by the main process and renderer.
 * Pure functions only (no node/electron imports) so the same parsers and
 * validators run in unit tests and in the OptionsDialog.
 */
import type { MemoryLayout, MemoryRegion } from './types';

export interface DeviceMemoryBounds {
  flashBase: number;
  flashKb: number;
  ramBase: number;
  ramKb: number;
}

/** Raw text fields as shown in the OptionsDialog (origin hex, size in KiB). */
export interface MemoryLayoutInputs {
  flashOrigin: string;
  flashSizeKb: string;
  ramOrigin: string;
  ramSizeKb: string;
}

/** Lowercase 8-digit hex address, e.g. 0x08004000. */
export function formatHex32(n: number): string {
  const v = Number.isFinite(n) ? n >>> 0 : 0;
  return `0x${v.toString(16).padStart(8, '0')}`;
}

/** Format a byte size as KiB (integer when possible, up to 3 decimals otherwise). */
export function formatKb(bytes: number): string {
  const kb = bytes / 1024;
  if (Number.isInteger(kb)) return String(kb);
  return String(Number(kb.toFixed(3)));
}

export function defaultMemoryLayout(device: DeviceMemoryBounds): MemoryLayout {
  return {
    flash: { origin: device.flashBase, size: device.flashKb * 1024 },
    ram: { origin: device.ramBase, size: device.ramKb * 1024 }
  };
}

export function effectiveMemoryLayout(layout: MemoryLayout | undefined | null, device: DeviceMemoryBounds): MemoryLayout {
  if (!layout) return defaultMemoryLayout(device);
  return { flash: { ...layout.flash }, ram: { ...layout.ram } };
}

export function isDefaultMemoryLayout(layout: MemoryLayout, device: DeviceMemoryBounds): boolean {
  const d = defaultMemoryLayout(device);
  return (
    layout.flash.origin === d.flash.origin &&
    layout.flash.size === d.flash.size &&
    layout.ram.origin === d.ram.origin &&
    layout.ram.size === d.ram.size
  );
}

/** Human-readable problems; empty array means the layout is valid for this chip. */
export function validateMemoryLayout(layout: MemoryLayout, device: DeviceMemoryBounds): string[] {
  const problems: string[] = [];
  const check = (label: string, region: MemoryRegion | undefined, base: number, capacityBytes: number): void => {
    if (!region) {
      problems.push(`${label} 缺少定义`);
      return;
    }
    const originOk = Number.isInteger(region.origin) && region.origin >= 0 && region.origin <= 0xffffffff;
    const sizeOk = Number.isInteger(region.size) && region.size > 0;
    if (!originOk) problems.push(`${label} 起始地址无效（需为 0x00000000–0xFFFFFFFF 的整数）`);
    if (!sizeOk) problems.push(`${label} 大小必须为正整数（字节）`);
    if (originOk && region.origin % 4 !== 0) {
      problems.push(`${label} 起始地址 ${formatHex32(region.origin)} 必须 4 字节对齐`);
    }
    if (sizeOk && region.size % 4 !== 0) {
      problems.push(`${label} 大小必须为 4 字节的整数倍`);
    }
    if (!originOk || !sizeOk) return;
    const limit = base + capacityBytes;
    if (region.origin < base || region.origin + region.size > limit) {
      problems.push(
        `${label} 范围 ${formatHex32(region.origin)}–${formatHex32(region.origin + region.size - 1)}（${formatKb(region.size)} KiB）` +
          `超出芯片物理空间：可用 ${formatHex32(base)}–${formatHex32(limit - 1)}（${capacityBytes / 1024} KiB）`
      );
    }
  };
  check('IROM（Flash）', layout.flash, device.flashBase, device.flashKb * 1024);
  check('IRAM（RAM）', layout.ram, device.ramBase, device.ramKb * 1024);
  return problems;
}

/**
 * Non-blocking advice when IROM does not start at the chip's Flash base:
 * the vector table must be relocated (VTOR) for interrupts to work.
 */
export function vtorWarning(layout: MemoryLayout, device: DeviceMemoryBounds): string | null {
  if (layout.flash.origin === device.flashBase) return null;
  const addr = formatHex32(layout.flash.origin);
  let msg =
    `IROM 起始地址 ${addr} 不是芯片 Flash 基址 ${formatHex32(device.flashBase)}：程序将从 Flash 偏移处运行。` +
    `请确保启动时把中断向量表重定位到 ${addr}（例如在 SystemInit/main 开头设置 SCB->VTOR = ${addr}），否则中断可能无法正常响应。`;
  if (layout.flash.origin % 0x200 !== 0) {
    msg += ` 另外 ${addr} 未按 0x200 字节对齐，重定位向量表（VTOR）要求向量表基址按 0x200 对齐。`;
  }
  return msg;
}

/** Parse a hex address such as "0x08004000" or "8004000" (no decimal form). */
export function parseHexAddress(text: string): number | null {
  const s = (text ?? '').trim();
  const m = /^(?:0[xX])?([0-9a-fA-F]{1,8})$/.exec(s);
  if (!m) return null;
  const n = parseInt(m[1], 16);
  if (!Number.isFinite(n) || n < 0 || n > 0xffffffff) return null;
  return n >>> 0;
}

/** Parse a size in KiB ("64", "64K", "64KB", "0.5") into bytes. */
export function parseKbSize(text: string): number | null {
  const s = (text ?? '')
    .trim()
    .replace(/\s*(?:kib|kb|k)$/i, '')
    .trim();
  if (!/^\d+(?:\.\d+)?$/.test(s)) return null;
  const kb = Number(s);
  if (!Number.isFinite(kb) || kb <= 0) return null;
  const bytes = Math.round(kb * 1024);
  return bytes > 0 ? bytes : null;
}

export function layoutToInputs(layout: MemoryLayout): MemoryLayoutInputs {
  return {
    flashOrigin: formatHex32(layout.flash.origin),
    flashSizeKb: formatKb(layout.flash.size),
    ramOrigin: formatHex32(layout.ram.origin),
    ramSizeKb: formatKb(layout.ram.size)
  };
}

export function inputsToLayout(inputs: MemoryLayoutInputs): { layout?: MemoryLayout; errors: string[] } {
  const errors: string[] = [];
  const flashOrigin = parseHexAddress(inputs.flashOrigin);
  const flashSize = parseKbSize(inputs.flashSizeKb);
  const ramOrigin = parseHexAddress(inputs.ramOrigin);
  const ramSize = parseKbSize(inputs.ramSizeKb);
  if (flashOrigin === null) errors.push('IROM 起始地址格式无效（十六进制地址，如 0x08000000）');
  if (flashSize === null) errors.push('IROM 大小无效（正数，单位 KB，如 64）');
  if (ramOrigin === null) errors.push('IRAM 起始地址格式无效（十六进制地址，如 0x20000000）');
  if (ramSize === null) errors.push('IRAM 大小无效（正数，单位 KB，如 20）');
  if (flashOrigin === null || flashSize === null || ramOrigin === null || ramSize === null) return { errors };
  return {
    layout: {
      flash: { origin: flashOrigin, size: flashSize },
      ram: { origin: ramOrigin, size: ramSize }
    },
    errors
  };
}

function parseLdNumber(raw: string): number | undefined {
  const s = raw.trim();
  if (/^0x[0-9a-f]+$/i.test(s)) return parseInt(s, 16);
  const m = /^(\d+)\s*([kmg])?$/i.exec(s);
  if (!m) return undefined;
  const n = Number(m[1]);
  const suffix = (m[2] ?? '').toUpperCase();
  const mult = suffix === 'K' ? 1024 : suffix === 'M' ? 1024 * 1024 : suffix === 'G' ? 1024 * 1024 * 1024 : 1;
  return n * mult;
}

function parseLdRegion(text: string, name: 'FLASH' | 'RAM'): MemoryRegion | undefined {
  const re = new RegExp(
    `\\b${name}\\s*\\([^)]*\\)\\s*:\\s*ORIGIN\\s*=\\s*(0x[0-9a-fA-F]+|\\d+)\\s*,\\s*LENGTH\\s*=\\s*(0x[0-9a-fA-F]+|\\d+\\s*[KMGkmg]?)`
  );
  const m = re.exec(text);
  if (!m) return undefined;
  const origin = parseLdNumber(m[1]);
  const size = parseLdNumber(m[2]);
  if (origin === undefined || size === undefined || origin < 0 || size <= 0) return undefined;
  return { origin, size };
}

/** Read the FLASH/RAM regions out of a GNU ld script (either part may be missing). */
export function parseMemoryLayoutFromLd(text: string): { flash?: MemoryRegion; ram?: MemoryRegion } {
  return { flash: parseLdRegion(text, 'FLASH'), ram: parseLdRegion(text, 'RAM') };
}

/** Returns a complete layout only when both FLASH and RAM regions are found. */
export function memoryLayoutFromLd(text: string): MemoryLayout | undefined {
  const p = parseMemoryLayoutFromLd(text);
  return p.flash && p.ram ? { flash: p.flash, ram: p.ram } : undefined;
}
