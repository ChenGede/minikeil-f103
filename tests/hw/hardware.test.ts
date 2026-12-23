/**
 * Hardware-in-the-loop tests for MiniKeil-F103.
 *
 * Requirements (see docs/test-report.md §硬件测试):
 *   - ST-Link V2 (or J-Link, set MINIKEIL_ADAPTER=jlink) wired to a powered STM32F103 board (target: C8T6)
 *   - arm-none-eabi-gcc + OpenOCD discoverable under the workspace (../stm32编译器软件案例/.tools/...)
 *
 * Run:  npm run test:hw
 *
 * These tests are intentionally NOT part of `npm test`; the default suite only uses
 * real gcc + mock OpenOCD and never touches USB/SWD.
 *
 * What each test proves on real silicon:
 *   HW-01 toolchain detected and executable
 *   HW-02 probe identifies the attached target (DPIDR / DEV_ID / flash size / model)
 *   HW-03 sample project builds for Flash and SRAM modes (real gcc + ld)
 *   HW-04 Flash download: program + read-back verify + reset, "Verified OK" present
 *   HW-05 SRAM download: load_image + host-side read-back compare (dump_image), a *second*
 *         OpenOCD session confirms the vector table in RAM, and the firmware's SysTick
 *         counter advances (proves the CPU really executes from SRAM)
 *   HW-06 Flash content is unchanged by an SRAM download (dump Flash before/after and compare)
 */
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../src/main/build/buildAll';
import { getDevice, type DeviceProfile } from '../../src/main/core/deviceDb';
import { loadProjectFile } from '../../src/main/core/projectStore';
import { locateToolchainPaths, resolveExecutables, type ResolvedExecutables } from '../../src/main/core/toolchainLocator';
import { run } from '../../src/main/core/processRunner';
import { probeTarget, runOcdSession, type OpenOcdConfig } from '../../src/main/probe/openocd';
import type { ProbeAdapter } from '../../src/main/probe/scripts';
import { downloadFlash } from '../../src/main/download/flashPlugin';
import { downloadSram } from '../../src/main/download/sramPlugin';
import type { ImageInfo, ProjectFile } from '../../src/shared/types';

const WORKSPACE = path.resolve(__dirname, '../../..');
const SAMPLE = path.resolve(__dirname, '../../samples/stm32-pc13');
const ADAPTER = (process.env.MINIKEIL_ADAPTER as ProbeAdapter | undefined) ?? 'stlink';
const SPEED_KHZ = Number(process.env.MINIKEIL_ADAPTER_KHZ ?? 1000);

let tmp = '';
let project: ProjectFile;
let exe: ResolvedExecutables;
let cfg: OpenOcdConfig;
let device: DeviceProfile;
let flashElf = '';
let sramBin = '';
let sramImage: ImageInfo;
let probeOk = false;

beforeAll(async () => {
  const paths = locateToolchainPaths({ roots: [WORKSPACE, path.resolve(WORKSPACE, 'stm32编译器软件案例')] });
  exe = resolveExecutables(paths);
  cfg = { openocdExe: exe.openocdExe, scriptsDir: exe.openocdScriptsDir };

  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'minikeil-hw-'));
  for (const item of ['Core', 'Drivers', 'STM32F103C8_FLASH.ld', 'STM32F103C8_SRAM.ld', 'stm32-pc13.mkproj']) {
    await fs.cp(path.join(SAMPLE, item), path.join(tmp, item), { recursive: true });
  }
  const state = await loadProjectFile(path.join(tmp, 'stm32-pc13.mkproj'));
  project = state.data;
  device = getDevice(project.device)!;

  // Probe once up front so we can report a single clear diagnosis.
  const probe = await probeTarget(cfg, { adapter: ADAPTER, adapterSpeedKhz: SPEED_KHZ });
  probeOk = probe.ok;
  if (probeOk && probe.info.matchedDevice) {
    const detected = getDevice(probe.info.matchedDevice);
    if (detected) device = detected;
  }
}, 180000);

afterAll(async () => {
  if (tmp) await fs.rm(tmp, { recursive: true, force: true });
});

describe('HW: MiniKeil-F103 on a real STM32F103 board', () => {
  it('HW-01 locates arm-none-eabi-gcc and OpenOCD with STM32F1 scripts', async () => {
    expect(exe.gcc).toMatch(/arm-none-eabi-gcc(\.exe)?$/);
    expect(exe.openocdExe).toMatch(/openocd(\.exe)?$/);
    await fs.access(path.join(cfg.scriptsDir, 'target', 'stm32f1x.cfg'));
    const v = await run(exe.gcc, ['--version'], { timeoutMs: 15000 });
    expect(v.code).toBe(0);
  });

  it('HW-02 probe identifies the attached STM32F103 (DPIDR, DEV_ID, flash size)', async () => {
    const res = await probeTarget(cfg, { adapter: ADAPTER, adapterSpeedKhz: SPEED_KHZ });
    if (!res.ok) {
      throw new Error(
        `探针/目标未就绪（${res.errorCode}）。请连接 ST-Link 与 STM32F103C8T6 并确认 SWD 接线、供电。日志：\n${res.log}`
      );
    }
    expect(res.info.dpidr).toMatch(/^0x[0-9a-f]+$/i);
    expect(res.info.deviceId).toBeTruthy();
    const raw = parseInt(res.info.deviceId!, 16) >>> 0;
    const devId = raw & 0xfff;
    // STM32F103 medium-density DEV_ID = 0x410, high-density 0x414, low-density 0x412
    expect([0x410, 0x412, 0x414]).toContain(devId);
    expect(res.info.matchedDevice).toBeTruthy();
    expect(res.info.flashSizeKb).toBeGreaterThan(0);
  });

  it('HW-03 builds Flash and SRAM images with the real toolchain', async () => {
    const flash = await buildAll({ projectDir: tmp, project, device, mode: 'flash', toolchain: exe });
    expect(flash.summary.ok).toBe(true);
    expect(flash.summary.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    flashElf = flash.summary.elf!;
    await fs.access(flashElf);
    expect(flash.image!.resetHandler & 1).toBe(1);

    const sram = await buildAll({ projectDir: tmp, project, device, mode: 'sram', toolchain: exe });
    expect(sram.summary.ok).toBe(true);
    sramBin = sram.summary.bin!;
    await fs.access(sramBin);
    sramImage = sram.image!;
    expect(sramImage.segments.every((s) => s.filesz === 0 || s.lma >= device.ramBase)).toBe(true);
    expect(sramImage.initialSp).toBe(device.ramBase + device.ramKb * 1024);
  }, 180000);

  it('HW-04 downloads to Flash, verifies by read-back and resets', async () => {
    if (!probeOk) throw new Error('HW-04 跳过：未检测到探针/目标（先让 HW-02 通过）');
    const lines: string[] = [];
    const res = await downloadFlash({
      cfg,
      adapter: ADAPTER,
      adapterSpeedKhz: SPEED_KHZ,
      elfPath: flashElf,
      deviceName: device.id,
      onLine: (l) => lines.push(l)
    });
    const log = res.log || lines.join('\n');
    expect(res.ok, `Flash 下载失败：${res.errorCode} ${res.message}\n${log}`).toBe(true);
    expect(res.verified).toBe(true);
    expect(res.mode).toBe('flash');
    expect(res.errorCode).toBeUndefined();
    const logText = res.log ?? '';
    expect(logText).toMatch(/Verified OK/i);
    expect(logText).not.toMatch(/^\s*Error\b/m);
    expect(res.bytesWritten).toBeGreaterThan(0);
  }, 180000);

  it('HW-05 downloads to SRAM via debugger boot, verifies, and the firmware really runs from RAM', async () => {
    if (!probeOk) throw new Error('HW-05 跳过：未检测到探针/目标');
    const res = await downloadSram({
      cfg,
      adapter: ADAPTER,
      adapterSpeedKhz: SPEED_KHZ,
      binPath: sramBin,
      image: sramImage,
      device,
      bootMode: 'debugger'
    });
    expect(res.ok, `SRAM 下载失败：${res.errorCode} ${res.message}\n${res.log ?? ''}`).toBe(true);
    expect(res.mode).toBe('sram');
    expect(res.verified).toBe(true);
    expect(res.log ?? '').not.toMatch(/^\s*Error\b/m);
    // nothing in the log may indicate a Flash operation
    expect(res.log ?? '').not.toMatch(/\bprogram\b/i);
    expect(res.log ?? '').not.toMatch(/flash (write|erase|probe)/i);

    // 1) A *fresh* OpenOCD session halts the core and dumps the vector table region back:
    //    it must still equal the image (the firmware's vector table lives at 0x20000000).
    //    (Do not use verify_image here: on stm32f1x it runs a CRC algorithm from the work
    //    area at 0x20000000 and would overwrite the very data being verified.)
    const binBytes = await fs.readFile(sramBin);
    const vecDump = path.join(tmp, 'readback-vectors.bin');
    const rb = await runOcdSession(cfg, {
      adapter: ADAPTER,
      adapterSpeedKhz: SPEED_KHZ,
      commands: ['init', 'halt', `dump_image ${vecDump.replace(/\\/g, '/')} 0x20000000 256`, 'resume', 'shutdown'],
      timeoutMs: 30000
    });
    expect(rb.log, `回读会话失败：\n${rb.log}`).not.toMatch(/^\s*Error\b/m);
    const dumped = await fs.readFile(vecDump);
    expect(dumped.subarray(0, 256).equals(binBytes.subarray(0, 256)), 'SRAM 前 256 字节（向量表）与映像不一致').toBe(true);

    // 2) The firmware is really executing from SRAM: find the demo's SysTick counter
    //    (s_ms_ticks, a .bss variable incremented every 1 ms) and check it advances
    //    between two halted snapshots.
    const nm = await run(path.join(exe.gccBinDir, `arm-none-eabi-nm${process.platform === 'win32' ? '.exe' : ''}`), [path.join(tmp, 'build', 'sram', 'pc13.elf')], { timeoutMs: 15000 });
    const sym = /^([0-9a-f]+)\s+[bB]\s+s_ms_ticks$/m.exec(nm.stdout);
    expect(sym, `ELF 中未找到 s_ms_ticks 符号：\n${nm.stdout}`).toBeTruthy();
    const tickAddr = parseInt(sym![1], 16);
    const readTick = async (): Promise<number> => {
      const out = path.join(tmp, 'tick.bin');
      await fs.rm(out, { force: true });
      const r = await runOcdSession(cfg, {
        adapter: ADAPTER,
        adapterSpeedKhz: SPEED_KHZ,
        commands: ['init', 'halt', `dump_image ${out.replace(/\\/g, '/')} 0x${tickAddr.toString(16)} 4`, 'resume', 'shutdown'],
        timeoutMs: 30000
      });
      expect(r.log, r.log).not.toMatch(/^\s*Error\b/m);
      return (await fs.readFile(out)).readUInt32LE(0);
    };
    const t1 = await readTick();
    await new Promise((resolve) => setTimeout(resolve, 600));
    const t2 = await readTick();
    expect(t2, `SRAM 固件似乎没有运行：s_ms_ticks 未增长（t1=${t1}, t2=${t2}）`).toBeGreaterThan(t1);
  }, 180000);

  it('HW-06 keeps Flash contents unchanged across an SRAM download', async () => {
    if (!probeOk) throw new Error('HW-06 跳过：未检测到探针/目标');
    const flashKb = device.flashKb;
    const before = path.join(tmp, 'flash-before.bin');
    const after = path.join(tmp, 'flash-after.bin');
    const dumpFlash = async (out: string) => {
      const r = await runOcdSession(cfg, {
        adapter: ADAPTER,
        adapterSpeedKhz: SPEED_KHZ,
        commands: ['init', 'reset halt', `dump_image ${out.replace(/\\/g, '/')} 0x08000000 ${flashKb * 1024}`, 'shutdown'],
        timeoutMs: 60000
      });
      return r;
    };
    const r1 = await dumpFlash(before);
    expect(r1.log, r1.log).not.toMatch(/^\s*Error\b/m);

    // Re-run an SRAM download between the two Flash dumps
    const dl = await downloadSram({
      cfg,
      adapter: ADAPTER,
      adapterSpeedKhz: SPEED_KHZ,
      binPath: sramBin,
      image: sramImage,
      device,
      bootMode: 'debugger'
    });
    expect(dl.ok, dl.message).toBe(true);

    const r2 = await dumpFlash(after);
    expect(r2.log, r2.log).not.toMatch(/^\s*Error\b/m);

    const [a, b] = await Promise.all([fs.readFile(before), fs.readFile(after)]);
    expect(a.length).toBeGreaterThan(0);
    expect(a.equals(b), 'SRAM 下载后 Flash 内容发生了变化（不应发生）').toBe(true);
  }, 240000);
});
