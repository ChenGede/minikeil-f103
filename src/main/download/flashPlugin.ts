import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { DownloadResult, DownloadStage } from '../../shared/types';
import type { Runner } from '../core/processRunner';
import { explainOcdFailure, makeTempDir, ocdErrorLines, ocdFailed, removeTempDir, runOcdSession, type OpenOcdConfig } from '../probe/openocd';
import { sanitizeAsciiName, toOcdPath, type ProbeAdapter } from '../probe/scripts';

export type ProgressFn = (stage: DownloadStage, percent: number, message: string) => void;

export interface FlashDownloadParams {
  cfg: OpenOcdConfig;
  adapter: ProbeAdapter;
  adapterSpeedKhz?: number;
  /** Path to the ELF image (preferred: carries load addresses). */
  elfPath: string;
  deviceName: string;
  verify?: boolean;
  resetAfter?: boolean;
  signal?: AbortSignal;
  onLine?: (line: string) => void;
  onProgress?: ProgressFn;
  /** Override temp root (tests). */
  tempRoot?: string;
  runner?: Runner;
  timeoutMs?: number;
}

/**
 * Flash plugin: erase-on-demand -> program -> read-back verify -> reset.
 * Runs OpenOCD's proven `program <elf> verify reset exit` sequence.
 */
export async function downloadFlash(params: FlashDownloadParams): Promise<DownloadResult> {
  const { cfg, adapter, elfPath, verify = true, resetAfter = true, onLine, onProgress, signal, runner } = params;
  const started = Date.now();
  const report = (stage: DownloadStage, percent: number, message: string): void => onProgress?.(stage, percent, message);
  report('prepare', 2, '准备 Flash 下载');

  let staged: string | undefined;
  let workDir: string | undefined;
  try {
    try {
      await fs.access(elfPath);
    } catch {
      return { ok: false, mode: 'flash', verified: false, bytesWritten: 0, durationMs: Date.now() - started, errorCode: 'E_NO_IMAGE', message: `找不到映像文件：${elfPath}`, log: '' };
    }
    const stat = await fs.stat(elfPath);
    workDir = await makeTempDir('flash-', params.tempRoot);
    staged = path.join(workDir, `${sanitizeAsciiName(path.basename(elfPath, path.extname(elfPath)) || 'image')}.elf`);
    await fs.copyFile(elfPath, staged);

    report('connect', 10, '连接探针并复位芯片');
    const flags = [verify ? 'verify' : '', resetAfter ? 'reset' : ''].filter(Boolean).join(' ');
    const commands = ['init', 'reset halt', `program ${toOcdPath(staged)} ${flags} exit`.replace(/\s+/g, ' ').trim()];

    const session = await runOcdSession(cfg, {
      adapter,
      adapterSpeedKhz: params.adapterSpeedKhz,
      commands,
      timeoutMs: params.timeoutMs ?? 45000,
      signal,
      runner,
      tempRoot: params.tempRoot,
      onLine
    });
    const log = session.log;
    const lines = log.split(/\r?\n/);
    const phaseMsg = (marker: RegExp, stage: DownloadStage, percent: number, message: string): void => {
      if (marker.test(log)) report(stage, percent, message);
    };
    phaseMsg(/\*\*\s*Programming Started\s*\*\*|Erasing\s+sectors|erased/i, 'erase', 20, '擦除 / 写入 Flash');
    phaseMsg(/\*\*\s*Programming Started\s*\*\*/i, 'program', 35, '写入 Flash');
    phaseMsg(/\*\*\s*Programming Finished\s*\*\*/i, 'program', 70, '写入完成，开始回读校验');
    phaseMsg(/\*\*\s*Verify Started\s*\*\*/i, 'verify', 78, '回读校验 Flash 内容');
    const verified = /Verified OK/i.test(log);
    if (verified) report('verify', 92, '校验通过');
    phaseMsg(/\*\*\s*Resetting Target\s*\*\*|reset run/i, 'reset', 97, '复位并运行');

    if (session.cancelled) {
      return { ok: false, mode: 'flash', verified: false, bytesWritten: 0, durationMs: Date.now() - started, errorCode: 'E_CANCELLED', message: '下载已取消', log };
    }
    if (session.timedOut) {
      return { ok: false, mode: 'flash', verified: false, bytesWritten: 0, durationMs: Date.now() - started, errorCode: 'E_TIMEOUT', message: '下载超时（未在限定时间内完成）', log };
    }
    if (session.spawnError) {
      return { ok: false, mode: 'flash', verified: false, bytesWritten: 0, durationMs: Date.now() - started, errorCode: 'E_PROBE_NOT_FOUND', message: explainOcdFailure(log, session.spawnError), log };
    }
    if (/Verification Failed/i.test(log) || (/\*\*\s*Programming Failed\s*\*\*/i.test(log) && /verif/i.test(log))) {
      return { ok: false, mode: 'flash', verified: false, bytesWritten: 0, durationMs: Date.now() - started, errorCode: 'E_VERIFY_MISMATCH', message: 'Flash 回读校验失败：写入内容与映像不一致。请检查供电与 SWD 信号质量后重试。', log };
    }
    if (ocdFailed(log, session.exitCode)) {
      return {
        ok: false,
        mode: 'flash',
        verified: false,
        bytesWritten: 0,
        durationMs: Date.now() - started,
        errorCode: 'E_OPENOCD_FAILED',
        message: `${explainOcdFailure(log)}${ocdErrorLines(log)[0] ? `（${ocdErrorLines(log)[0]}）` : ''}`,
        log
      };
    }
    if (verify && !verified) {
      return { ok: false, mode: 'flash', verified: false, bytesWritten: 0, durationMs: Date.now() - started, errorCode: 'E_VERIFY_MISMATCH', message: '下载日志中没有出现校验成功标记（Verified OK），按未通过处理。', log };
    }

    report('done', 100, 'Flash 下载完成');
    return {
      ok: true,
      mode: 'flash',
      verified,
      bytesWritten: stat.size,
      durationMs: Date.now() - started,
      message: verified ? 'Flash 编程并校验通过，目标已复位运行' : 'Flash 编程完成，目标已复位运行',
      log
    };
  } finally {
    if (workDir) await removeTempDir(workDir);
  }
}

/** Mass erase (debug helper: "擦除整片 Flash"). */
export async function eraseFlash(params: {
  cfg: OpenOcdConfig;
  adapter: ProbeAdapter;
  adapterSpeedKhz?: number;
  signal?: AbortSignal;
  onLine?: (line: string) => void;
  tempRoot?: string;
  runner?: Runner;
}): Promise<{ ok: boolean; log: string; message?: string }> {
  const session = await runOcdSession(params.cfg, {
    adapter: params.adapter,
    adapterSpeedKhz: params.adapterSpeedKhz,
    commands: ['init', 'reset halt', 'stm32f1x mass_erase 0', 'reset run', 'shutdown'],
    timeoutMs: 30000,
    signal: params.signal,
    runner: params.runner,
    tempRoot: params.tempRoot,
    onLine: params.onLine
  });
  const ok = !session.spawnError && !session.timedOut && !session.cancelled && !ocdFailed(session.log, session.exitCode);
  return { ok, log: session.log, message: ok ? '整片 Flash 已擦除' : explainOcdFailure(session.log, session.spawnError) };
}
