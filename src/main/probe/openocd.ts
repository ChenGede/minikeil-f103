import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { ErrCode, ProbeInfo } from '../../shared/types';
import { run, type Runner } from '../core/processRunner';
import { resolveByDevId, densityOfDevId } from '../core/deviceDb';
import { buildOcdArgs, buildOcdScript, toOcdPath, type ProbeAdapter } from './scripts';

export interface OpenOcdConfig {
  openocdExe: string;
  scriptsDir: string;
}

export interface OcdSessionOptions {
  adapter: ProbeAdapter;
  adapterSpeedKhz?: number;
  commands: string[];
  timeoutMs?: number;
  signal?: AbortSignal;
  runner?: Runner;
  onLine?: (line: string) => void;
  /** Override temp root (tests). */
  tempRoot?: string;
}

export interface OcdSessionResult {
  exitCode: number | null;
  log: string;
  timedOut: boolean;
  cancelled: boolean;
  spawnError?: string;
  durationMs: number;
}

/** Create a per-run temp directory with an ASCII-only path (image staging + script + log). */
export async function makeTempDir(prefix = 'minikeil-f103-', tempRoot?: string): Promise<string> {
  const root = tempRoot ?? path.join(os.tmpdir(), 'minikeil-f103');
  await fs.mkdir(root, { recursive: true });
  const dir = path.join(root, `${prefix}${randomBytes(4).toString('hex')}`);
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

export async function removeTempDir(dir: string): Promise<void> {
  await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
}

/**
 * Run one OpenOCD session: write script + log into a temp dir, spawn openocd with
 * `-l <log> -s <scripts> -f interface -f target -f script`, read the log back.
 */
export async function runOcdSession(cfg: OpenOcdConfig, opts: OcdSessionOptions): Promise<OcdSessionResult> {
  const runner = opts.runner ?? run;
  const started = Date.now();
  const dir = await makeTempDir('ocd-', opts.tempRoot);
  const scriptPath = path.join(dir, 'session.tcl');
  const logPath = path.join(dir, 'openocd.log');
  try {
    await fs.writeFile(scriptPath, buildOcdScript({ adapter: opts.adapter, adapterSpeedKhz: opts.adapterSpeedKhz, commands: opts.commands }), 'ascii');
    const args = buildOcdArgs({ scriptsDir: cfg.scriptsDir, adapter: opts.adapter, scriptPath, logPath });
    const res = await runner(cfg.openocdExe, args, {
      cwd: dir,
      timeoutMs: opts.timeoutMs ?? 30000,
      signal: opts.signal
    });
    let log = '';
    try {
      log = await fs.readFile(logPath, 'utf8');
    } catch {
      log = [res.stdout, res.stderr].filter(Boolean).join('\n');
    }
    if (!log && (res.stdout || res.stderr)) log = [res.stdout, res.stderr].filter(Boolean).join('\n');
    if (opts.onLine) {
      for (const l of log.split(/\r?\n/)) if (l.trim()) opts.onLine(l);
    }
    return {
      exitCode: res.code,
      log,
      timedOut: res.timedOut,
      cancelled: res.cancelled,
      spawnError: res.spawnError,
      durationMs: Date.now() - started
    };
  } finally {
    await removeTempDir(dir);
  }
}

/** OpenOCD reports genuine failures with "Error:" lines, "** ... Failed **" markers or a non-zero exit code. */
export function ocdFailed(log: string, exitCode: number | null): boolean {
  if (exitCode !== null && exitCode !== 0) return true;
  if (/^\s*Error\b/m.test(log)) return true;
  if (/\*\*\s*(Verification|Programming|Erasing|Programming Failed)?\s*Failed\s*\*\*/i.test(log)) return true;
  return false;
}

export function ocdErrorLines(log: string): string[] {
  return log
    .split(/\r?\n/)
    .filter((l) => /^\s*Error\b|Failed\s*\*\*|\*\*\s*(Verification|Programming|Erasing)\s*Failed/i.test(l))
    .map((l) => l.trim());
}

export function parseProbeLog(log: string): ProbeInfo {
  const info: ProbeInfo = { adapter: '', warnings: [] };
  const dpidr = /SWD DPIDR\s+(0x[0-9a-fA-F]+)/i.exec(log);
  if (dpidr) info.dpidr = dpidr[1];
  const devId = /device id\s*=\s*(0x[0-9a-fA-F]+)/i.exec(log);
  if (devId) info.deviceId = devId[1];
  const flash = /flash size\s*=\s*(\d+)\s*(KiB|kbytes|KB|kB)/i.exec(log);
  if (flash) info.flashSizeKb = Number(flash[1]);
  const adapter = /(STLINK|ST-Link|J-Link|JLink)[^\r\n]*/i.exec(log);
  if (adapter) info.adapter = adapter[0].split('\r')[0].trim().slice(0, 80);

  if (info.deviceId) {
    const raw = parseInt(info.deviceId, 16) >>> 0;
    const devId = raw & 0xfff;
    const density = densityOfDevId(devId);
    if (!density) {
      info.warnings.push(`未识别的 DEV_ID 0x${devId.toString(16)}（本软件仅支持 STM32F103：0x410/0x412/0x414）`);
    } else {
      const matched = resolveByDevId(devId, info.flashSizeKb);
      if (matched) {
        info.matchedDevice = matched.id;
        if (info.flashSizeKb !== undefined && info.flashSizeKb !== matched.flashKb) {
          info.warnings.push(
            `目标芯片 Flash 容量 ${matched.flashKb} KiB，OpenOCD 上报 ${info.flashSizeKb} KiB（以芯片型号为准，不阻断）`
          );
        }
      }
    }
  } else {
    info.warnings.push('未能从日志中识别到设备 ID');
  }
  return info;
}

export interface ProbeResult {
  ok: boolean;
  info: ProbeInfo;
  errorCode?: ErrCode;
  log: string;
}

/** Identify the attached target: DPIDR, DBGMCU device id, flash size, DB match. */
export async function probeTarget(
  cfg: OpenOcdConfig,
  opts: { adapter: ProbeAdapter; adapterSpeedKhz?: number; signal?: AbortSignal; runner?: Runner; tempRoot?: string } = { adapter: 'stlink' }
): Promise<ProbeResult> {
  const session = await runOcdSession(cfg, {
    adapter: opts.adapter,
    adapterSpeedKhz: opts.adapterSpeedKhz,
    commands: ['init', 'flash probe 0', 'reset run', 'shutdown'],
    timeoutMs: 20000,
    signal: opts.signal,
    runner: opts.runner,
    tempRoot: opts.tempRoot
  });
  const info = parseProbeLog(session.log);
  info.adapter = info.adapter || opts.adapter;
  const ok = !session.spawnError && !session.timedOut && !session.cancelled && !ocdFailed(session.log, session.exitCode) && !!info.deviceId;
  let errorCode: ErrCode | undefined;
  if (!ok) {
    if (session.timedOut) errorCode = 'E_TIMEOUT';
    else if (session.cancelled) errorCode = 'E_CANCELLED';
    else if (session.spawnError) errorCode = 'E_PROBE_NOT_FOUND';
    else errorCode = 'E_TARGET_NOT_CONNECTED';
  }
  return { ok, info, errorCode, log: session.log };
}

/** Explain common OpenOCD failures in user terms. */
export function explainOcdFailure(log: string, spawnError?: string): string {
  if (spawnError) return `无法启动 OpenOCD：${spawnError}`;
  if (/unable to find a matching CMSIS-DAP|No CMSIS-DAP|no device found|Couldn't find.*adapter|open failed|LIBUSB_ERROR/i.test(log)) {
    return '未检测到调试探针（ST-Link/J-Link）。请检查 USB 连接与驱动，确认 SWD 接线（SWDIO/SWCLK/GND/3V3）正确。';
  }
  if (/init mode failed|target not examined|Error: unable to connect|Examination failed|target voltage/i.test(log)) {
    return '探针无法连接目标芯片。请检查 SWD 接线、目标板供电，必要时降低 SWD 时钟或按住复位后重试。';
  }
  if (/can't find target|Could not initialize the debug port|DPIDR/i.test(log)) {
    return '无法与 Cortex-M 调试口通信。请检查目标板是否上电、BOOT 引脚与 SWD 连线。';
  }
  if (/flash.*not found|no flash bank|unknown flash/i.test(log)) {
    return '未识别到目标 Flash。请确认芯片为 STM32F103 且目标配置为 target/stm32f1x.cfg。';
  }
  return 'OpenOCD 执行失败，请查看下载日志中的 Error 行。';
}

export { toOcdPath };
