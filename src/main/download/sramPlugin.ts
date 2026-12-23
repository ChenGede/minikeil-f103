import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { DownloadResult, DownloadStage, ImageInfo } from '../../shared/types';
import type { DeviceProfile } from '../core/deviceDb';
import type { Runner } from '../core/processRunner';
import { hex } from '../build/artifacts';
import { explainOcdFailure, makeTempDir, ocdErrorLines, ocdFailed, removeTempDir, runOcdSession, type OpenOcdConfig } from '../probe/openocd';
import { sanitizeAsciiName, toOcdPath, type ProbeAdapter } from '../probe/scripts';
import { checkSramImage } from './imageCheck';
import type { ProgressFn } from './flashPlugin';

export interface SramDownloadParams {
  cfg: OpenOcdConfig;
  adapter: ProbeAdapter;
  adapterSpeedKhz?: number;
  /** Raw binary linked at ramBase (0x20000000 for STM32F103). */
  binPath: string;
  image: ImageInfo;
  device: DeviceProfile;
  bootMode?: 'debugger' | 'bootpins';
  verify?: boolean;
  signal?: AbortSignal;
  onLine?: (line: string) => void;
  onProgress?: ProgressFn;
  tempRoot?: string;
  runner?: Runner;
  timeoutMs?: number;
}

/** OpenOCD commands for an SRAM download. Guaranteed never to touch Flash. */
export function buildSramCommands(params: {
  stagedBin: string;
  ramBase: number;
  initialSp: number;
  resetHandler: number;
  bootMode: 'debugger' | 'bootpins';
  /** When set, dump the written RAM region back to this file (before resume) for host-side comparison. */
  verifyDump?: string;
  /** Number of bytes to read back (required when verifyDump is set). */
  imageSize?: number;
}): string[] {
  const { stagedBin, ramBase, initialSp, resetHandler, bootMode, verifyDump, imageSize } = params;
  const p = toOcdPath(stagedBin);
  const base = `0x${(ramBase >>> 0).toString(16).padStart(8, '0')}`;
  const cmds = ['init', 'reset halt', `load_image ${p} ${base} bin`];
  if (verifyDump && imageSize && imageSize > 0) {
    // Do NOT use OpenOCD's `verify_image` here. On stm32f1x targets it computes a CRC
    // by running an algorithm from the target's work area, which stm32f1x.cfg places
    // at 0x20000000..0x20001000 (4 KiB) -- overwriting the image (and its vector
    // table) that we have just loaded, and making verification fail on real hardware.
    // Read the region back with dump_image and compare on the host instead.
    cmds.push(`dump_image ${toOcdPath(verifyDump)} ${base} ${imageSize}`);
  }
  if (bootMode === 'bootpins') {
    // BOOT0=1 / BOOT1=1 maps SRAM at 0x00000000; the firmware itself sets VTOR.
    cmds.push('reset run');
  } else {
    // Debugger boot: relocate the vector table, prime MSP/PC from the image, then run.
    cmds.push('mww 0xE000ED08 0x20000000');
    cmds.push(`reg sp 0x${(initialSp >>> 0).toString(16).padStart(8, '0')}`);
    cmds.push(`reg pc 0x${((resetHandler | 1) >>> 0).toString(16).padStart(8, '0')}`);
    cmds.push('resume');
  }
  cmds.push('shutdown');
  return cmds;
}

/** First differing byte between target read-back and the expected image, or undefined when identical. */
export function firstMismatch(actual: Uint8Array, expected: Uint8Array): { offset: number; actual: number; expected: number } | undefined {
  const n = Math.min(actual.length, expected.length);
  for (let i = 0; i < n; i++) {
    if (actual[i] !== expected[i]) return { offset: i, actual: actual[i], expected: expected[i] };
  }
  if (actual.length !== expected.length) return { offset: n, actual: actual.length, expected: expected.length };
  return undefined;
}

/** Guard used by tests: an SRAM script must not contain Flash operations. */
export function sramCommandsTouchFlash(commands: string[]): boolean {
  return commands.some((c) => /(^|\s)(program|flash)\b/i.test(c));
}

/**
 * SRAM plugin: capacity check -> load image to RAM -> verify -> VTOR remap -> set SP/PC -> run.
 * The image is never written to Flash.
 */
export async function downloadSram(params: SramDownloadParams): Promise<DownloadResult> {
  const { cfg, adapter, binPath, image, device, verify = true, onLine, onProgress, signal, runner } = params;
  const bootMode = params.bootMode ?? 'debugger';
  const started = Date.now();
  const report = (stage: DownloadStage, percent: number, message: string): void => onProgress?.(stage, percent, message);
  report('prepare', 2, '检查 SRAM 容量与映像布局');

  // 1. Capacity / layout check BEFORE any probe access.
  const check = checkSramImage(image, device);
  if (!check.ok) {
    return { ok: false, mode: 'sram', verified: false, bytesWritten: 0, durationMs: Date.now() - started, errorCode: check.code, message: check.message, log: '' };
  }

  let workDir: string | undefined;
  try {
    let stat;
    try {
      stat = await fs.stat(binPath);
    } catch {
      return { ok: false, mode: 'sram', verified: false, bytesWritten: 0, durationMs: Date.now() - started, errorCode: 'E_NO_IMAGE', message: `找不到 SRAM 映像文件：${binPath}`, log: '' };
    }
    workDir = await makeTempDir('sram-', params.tempRoot);
    const staged = path.join(workDir, `${sanitizeAsciiName(path.basename(binPath, path.extname(binPath)) || 'image')}.bin`);
    await fs.copyFile(binPath, staged);
    const dumpPath = verify ? path.join(workDir, 'readback.bin') : undefined;

    const commands = buildSramCommands({
      stagedBin: staged,
      ramBase: device.ramBase,
      initialSp: image.initialSp,
      resetHandler: image.resetHandler,
      bootMode,
      verifyDump: dumpPath,
      imageSize: stat.size
    });
    if (sramCommandsTouchFlash(commands)) {
      throw new Error('internal error: SRAM script references flash');
    }

    report('connect', 8, '连接探针');
    report('load', 20, `写入 SRAM：${stat.size} 字节（${hex(device.ramBase)} 起，占用 ${Math.round((stat.size / (device.ramKb * 1024)) * 100)}%）`);

    const session = await runOcdSession(cfg, {
      adapter,
      adapterSpeedKhz: params.adapterSpeedKhz,
      commands,
      timeoutMs: params.timeoutMs ?? 30000,
      signal,
      runner,
      tempRoot: params.tempRoot,
      onLine
    });
    const log = session.log;

    if (session.cancelled) {
      return { ok: false, mode: 'sram', verified: false, bytesWritten: 0, durationMs: Date.now() - started, errorCode: 'E_CANCELLED', message: '下载已取消', log };
    }
    if (session.timedOut) {
      return { ok: false, mode: 'sram', verified: false, bytesWritten: 0, durationMs: Date.now() - started, errorCode: 'E_TIMEOUT', message: '下载超时（未在限定时间内完成）', log };
    }
    if (session.spawnError) {
      return { ok: false, mode: 'sram', verified: false, bytesWritten: 0, durationMs: Date.now() - started, errorCode: 'E_PROBE_NOT_FOUND', message: explainOcdFailure(log, session.spawnError), log };
    }
    if (ocdFailed(log, session.exitCode)) {
      return {
        ok: false,
        mode: 'sram',
        verified: false,
        bytesWritten: 0,
        durationMs: Date.now() - started,
        errorCode: 'E_OPENOCD_FAILED',
        message: `${explainOcdFailure(log)}${ocdErrorLines(log)[0] ? `（${ocdErrorLines(log)[0]}）` : ''}`,
        log
      };
    }

    // 2. Read-back verification on the host (see buildSramCommands for why not `verify_image`).
    let verified = false;
    if (dumpPath) {
      report('verify', 70, '回读校验 SRAM 内容');
      let dumped: Buffer | undefined;
      try {
        dumped = await fs.readFile(dumpPath);
      } catch {
        dumped = undefined;
      }
      if (!dumped) {
        return {
          ok: false,
          mode: 'sram',
          verified: false,
          bytesWritten: 0,
          durationMs: Date.now() - started,
          errorCode: 'E_VERIFY_MISMATCH',
          message: 'SRAM 回读校验失败：未能从目标读回数据（OpenOCD 未生成回读文件）。',
          log
        };
      }
      const expected = await fs.readFile(staged);
      const diff = firstMismatch(dumped, expected);
      if (diff) {
        const detail =
          dumped.length !== expected.length
            ? `回读 ${dumped.length} 字节，映像 ${expected.length} 字节`
            : `首个差异在偏移 0x${diff.offset.toString(16)}：目标 0x${diff.actual.toString(16).padStart(2, '0')}，期望 0x${diff.expected.toString(16).padStart(2, '0')}`;
        return {
          ok: false,
          mode: 'sram',
          verified: false,
          bytesWritten: 0,
          durationMs: Date.now() - started,
          errorCode: 'E_VERIFY_MISMATCH',
          message: `SRAM 回读校验失败：写入内容与映像不一致（${detail}）。`,
          log
        };
      }
      verified = true;
      report('verify', 85, `回读校验通过：${dumped.length} 字节一致`);
    }

    report('done', 100, bootMode === 'debugger' ? 'SRAM 下载完成，已从 SRAM 运行' : 'SRAM 下载完成，请复位并从 SRAM 启动');
    return {
      ok: true,
      mode: 'sram',
      verified,
      bytesWritten: stat.size,
      durationMs: Date.now() - started,
      message: bootMode === 'debugger' ? '映像已载入 SRAM，向量表已重映射，程序正在运行（未写入 Flash）' : '映像已载入 SRAM，请将 BOOT0=1、BOOT1=1 后复位启动',
      log
    };
  } finally {
    if (workDir) await removeTempDir(workDir);
  }
}
