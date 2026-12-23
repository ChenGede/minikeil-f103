/**
 * Apply an IROM/IRAM layout to a project's Flash-mode GNU ld script.
 *
 * Only three things are rewritten (everything else is preserved verbatim):
 *   - the FLASH region ORIGIN / LENGTH
 *   - the RAM region ORIGIN / LENGTH
 *   - `_estack = ...` (new top of RAM) and the "end of RAM (N KiB)" comment
 *
 * The project's SRAM-mode linker script is intentionally left untouched:
 * SRAM download uses the chip's default RAM layout (and its boot logic).
 */
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { MemoryLayout, ProjectFile } from '../../shared/types';
import { formatHex32 } from '../../shared/memoryLayout';

export interface LdPatchResult {
  ok: boolean;
  text?: string;
  changed?: boolean;
  error?: string;
  warnings: string[];
}

export interface ApplyLayoutResult {
  ok: boolean;
  changed: boolean;
  error?: string;
  warnings: string[];
  linkerPath?: string;
}

/** 64 KiB -> "64K"; non-KiB multiples fall back to a raw byte count. */
export function formatLdLength(bytes: number): string {
  if (bytes > 0 && bytes % 1024 === 0) return `${bytes / 1024}K`;
  return String(bytes);
}

export function patchLinkerScriptText(text: string, layout: MemoryLayout): LdPatchResult {
  const warnings: string[] = [];
  let out = text;

  const patchRegion = (label: 'FLASH' | 'RAM', region: { origin: number; size: number }): string | null => {
    const re = new RegExp(
      `(\\b${label}\\s*\\([^)]*\\)\\s*:\\s*ORIGIN\\s*=\\s*)0x[0-9a-fA-F]+(\\s*,\\s*LENGTH\\s*=\\s*)(?:0x[0-9a-fA-F]+|\\d+\\s*[KMGkmg]?)`
    );
    if (!re.test(out)) {
      return `链接脚本中找不到 ${label} 区域的 ORIGIN / LENGTH 定义（期望类似 "${label} (rx) : ORIGIN = 0x..., LENGTH = 64K"）`;
    }
    out = out.replace(
      re,
      (_all, p1: string, p2: string) => `${p1}${formatHex32(region.origin)}${p2}${formatLdLength(region.size)}`
    );
    return null;
  };

  const errFlash = patchRegion('FLASH', layout.flash);
  if (errFlash) return { ok: false, error: errFlash, warnings };
  const errRam = patchRegion('RAM', layout.ram);
  if (errRam) return { ok: false, error: errRam, warnings };

  const stackTop = layout.ram.origin + layout.ram.size;
  const stackRe = /(_estack\s*=\s*)0x[0-9a-fA-F]+(\s*;)/;
  if (stackRe.test(out)) {
    out = out.replace(stackRe, (_all, p1: string, p2: string) => `${p1}${formatHex32(stackTop)}${p2}`);
  } else {
    warnings.push('链接脚本中没有 _estack 定义，栈顶地址未随 IRAM 布局调整（请确认启动文件/脚本使用的栈顶符号）');
  }

  if (layout.ram.size > 0 && layout.ram.size % 1024 === 0) {
    const kb = layout.ram.size / 1024;
    out = out.replace(/(\/\*\s*end of RAM \()\d+\s*KiB(\)\s*\*\/)/, (_all, p1: string, p2: string) => `${p1}${kb} KiB${p2}`);
  }

  return { ok: true, text: out, changed: out !== text, warnings };
}

/** Read, patch and (when changed) write the project's Flash linker script. */
export async function applyMemoryLayoutToLinkerScript(
  projectDir: string,
  project: Pick<ProjectFile, 'linker'>,
  layout: MemoryLayout
): Promise<ApplyLayoutResult> {
  const rel = project.linker.flash;
  if (!rel) {
    return { ok: false, changed: false, error: '工程未配置 Flash 链接脚本（linker.flash）', warnings: [] };
  }
  const abs = path.resolve(projectDir, rel);
  let text: string;
  try {
    text = await fs.readFile(abs, 'utf8');
  } catch (err) {
    return {
      ok: false,
      changed: false,
      error: `无法读取 Flash 链接脚本 ${rel}：${err instanceof Error ? err.message : String(err)}`,
      warnings: []
    };
  }
  const patched = patchLinkerScriptText(text, layout);
  if (!patched.ok || patched.text === undefined) {
    return { ok: false, changed: false, error: patched.error ?? '改写链接脚本失败', warnings: patched.warnings };
  }
  if (!patched.changed) {
    return { ok: true, changed: false, warnings: patched.warnings, linkerPath: abs };
  }
  try {
    await fs.writeFile(abs, patched.text, 'utf8');
  } catch (err) {
    return {
      ok: false,
      changed: false,
      error: `写入 Flash 链接脚本 ${rel} 失败：${err instanceof Error ? err.message : String(err)}`,
      warnings: patched.warnings
    };
  }
  return { ok: true, changed: true, warnings: patched.warnings, linkerPath: abs };
}
