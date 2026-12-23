import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ImageInfo } from '../../src/shared/types';
import type { Runner } from '../../src/main/core/processRunner';
import { getDevice } from '../../src/main/core/deviceDb';
import { probeTarget, type OpenOcdConfig } from '../../src/main/probe/openocd';
import { downloadFlash } from '../../src/main/download/flashPlugin';
import { downloadSram } from '../../src/main/download/sramPlugin';

const c8 = getDevice('STM32F103C8')!;
const cfg: OpenOcdConfig = { openocdExe: 'openocd.exe', scriptsDir: '/scripts' };
let tmp = '';

interface FakeInvocation {
  exe: string;
  args: string[];
  script: string;
  logPath: string;
}

function fakeRunner(handler: (inv: FakeInvocation) => { log: string; exitCode?: number | null; spawnError?: string; files?: Record<string, Buffer> }): { runner: Runner; calls: FakeInvocation[] } {
  const calls: FakeInvocation[] = [];
  const runner: Runner = async (exe, args) => {
    const logIdx = args.indexOf('-l');
    const logPath = args[logIdx + 1];
    const scriptPath = args[args.length - 1];
    const script = await fs.readFile(scriptPath, 'utf8');
    const inv = { exe, args, script, logPath };
    const res = handler(inv);
    calls.push(inv);
    if (res.spawnError) {
      return { code: null, stdout: '', stderr: '', timedOut: false, cancelled: false, spawnError: res.spawnError, durationMs: 1 };
    }
    await fs.writeFile(logPath, res.log, 'utf8');
    for (const [filePath, data] of Object.entries(res.files ?? {})) {
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, data);
    }
    return { code: res.exitCode ?? 0, stdout: '', stderr: '', timedOut: false, cancelled: false, durationMs: 1 };
  };
  return { runner, calls };
}

/** Fake `dump_image <path> <addr> <size>` executed by the script: copies the expected bytes to the dump path. */
function fakeDump(script: string, expected: Buffer, mutate?: (buf: Buffer) => void): Record<string, Buffer> {
  const m = /^dump_image (\S+) 0x[0-9a-f]+ (\d+)$/m.exec(script);
  if (!m) return {};
  const buf = Buffer.from(expected.subarray(0, Math.min(Number(m[2]), expected.length)));
  mutate?.(buf);
  return { [m[1]]: buf };
}

const FLASH_OK_LOG = [
  'Info : STLINK V2J46S7 (API v2) VID:PID 0483:3748',
  'Info : device id = 0x20036410',
  'Info : flash size = 64 KiB',
  '** Programming Started **',
  'Info : device id = 0x20036410',
  'Info : flash size = 64 KiB',
  '** Programming Finished **',
  '** Verify Started **',
  '** Verified OK **',
  '** Resetting Target **',
  'shutdown command invoked',
  ''
].join('\n');

beforeAll(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'minikeil-dl-'));
});

afterAll(async () => {
  if (tmp) await fs.rm(tmp, { recursive: true, force: true });
});

describe('Flash plugin (mock OpenOCD)', () => {
  it('runs program+verify+reset on an ASCII staged copy and reports verified', async () => {
    const elf = path.join(tmp, '固件 dir', 'pc13.elf');
    await fs.mkdir(path.dirname(elf), { recursive: true });
    await fs.writeFile(elf, 'fake-elf-bytes');
    const stages: string[] = [];
    const { runner, calls } = fakeRunner(() => ({ log: FLASH_OK_LOG }));
    const res = await downloadFlash({
      cfg,
      adapter: 'stlink',
      adapterSpeedKhz: 1000,
      elfPath: elf,
      deviceName: 'STM32F103C8',
      onProgress: (stage) => stages.push(stage),
      runner
    });
    expect(res.ok).toBe(true);
    expect(res.verified).toBe(true);
    expect(res.mode).toBe('flash');
    expect(res.bytesWritten).toBe('fake-elf-bytes'.length);
    expect(calls).toHaveLength(1);
    const script = calls[0].script;
    // staged image path is pure ASCII, forward slashes, ends with image.elf
    const m = /program (\S+) verify reset exit/.exec(script);
    expect(m).toBeTruthy();
    expect(m![1]).toMatch(/^[A-Za-z]:\/.*\/pc13\.elf$/);
    expect(m![1]).toMatch(/[0-9a-f]{8}/);
    expect(calls[0].args).toContain('interface/stlink.cfg');
    expect(calls[0].args).toContain('target/stm32f1x.cfg');
    expect(stages).toContain('verify');
    expect(stages[stages.length - 1]).toBe('done');
    // staged file and temp dir cleaned up
    await expect(fs.access(path.dirname(m![1]))).rejects.toThrow();
  });

  it('fails with E_VERIFY_MISMATCH when OpenOCD reports a failed verification', async () => {
    const elf = path.join(tmp, 'a.elf');
    await fs.writeFile(elf, 'x');
    const { runner } = fakeRunner(() => ({
      log: '** Programming Started **\n** Programming Finished **\n** Verify Started **\n** Verification Failed **\nError: checksum mismatch - attempting binary compare\n',
      exitCode: 1
    }));
    const res = await downloadFlash({ cfg, adapter: 'stlink', elfPath: elf, deviceName: 'c8', runner });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('E_VERIFY_MISMATCH');
    expect(res.verified).toBe(false);
  });

  it('does not report success when the Verified OK marker is missing', async () => {
    const elf = path.join(tmp, 'b.elf');
    await fs.writeFile(elf, 'x');
    const { runner } = fakeRunner(() => ({ log: '** Programming Started **\n** Programming Finished **\n' }));
    const res = await downloadFlash({ cfg, adapter: 'stlink', elfPath: elf, deviceName: 'c8', runner });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('E_VERIFY_MISMATCH');
  });

  it('maps probe connection failures to a friendly message', async () => {
    const elf = path.join(tmp, 'c.elf');
    await fs.writeFile(elf, 'x');
    const { runner } = fakeRunner(() => ({ log: 'Error: open failed\n', exitCode: 1 }));
    const res = await downloadFlash({ cfg, adapter: 'stlink', elfPath: elf, deviceName: 'c8', runner });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('E_OPENOCD_FAILED');
    expect(res.message).toMatch(/探针|ST-Link|SWD/);
  });

  it('maps a missing openocd executable to E_PROBE_NOT_FOUND', async () => {
    const elf = path.join(tmp, 'd.elf');
    await fs.writeFile(elf, 'x');
    const { runner } = fakeRunner(() => ({ log: '', spawnError: 'ENOENT' }));
    const res = await downloadFlash({ cfg, adapter: 'stlink', elfPath: elf, deviceName: 'c8', runner });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('E_PROBE_NOT_FOUND');
  });

  it('returns E_NO_IMAGE when the ELF is missing and never starts OpenOCD', async () => {
    const { runner, calls } = fakeRunner(() => ({ log: FLASH_OK_LOG }));
    const res = await downloadFlash({ cfg, adapter: 'stlink', elfPath: path.join(tmp, 'nope.elf'), deviceName: 'c8', runner });
    expect(res.errorCode).toBe('E_NO_IMAGE');
    expect(calls).toHaveLength(0);
  });
});

const SRAM_IMAGE: ImageInfo = {
  entry: 0x200002c9,
  segments: [
    { lma: 0x20000000, vma: 0x20000000, filesz: 0x394, memsz: 0x394, flags: 'RWE' },
    { lma: 0x20000394, vma: 0x20000394, filesz: 0x0, memsz: 0x604, flags: 'RW' }
  ],
  initialSp: 0x20005000,
  resetHandler: 0x200002c9,
  totalLoadSize: 0x394
};

const SRAM_OK_LOG = [
  'Info : STLINK V2J46S7 (API v2) VID:PID 0483:3748',
  'Info : SWD DPIDR 0x1ba01477',
  'Info : device id = 0x20036410',
  '** Verify Started **',
  '** Verified OK **',
  'shutdown command invoked',
  ''
].join('\n');

describe('SRAM plugin (mock OpenOCD)', () => {
  it('loads, dumps for host-side verify, remaps VTOR, sets SP/PC and resumes; never touches Flash', async () => {
    const bin = path.join(tmp, 'sram.bin');
    const content = Buffer.alloc(0x394);
    for (let i = 0; i < content.length; i++) content[i] = (i * 7 + 3) & 0xff;
    await fs.writeFile(bin, content);
    const stages: string[] = [];
    const { runner, calls } = fakeRunner((inv) => ({ log: SRAM_OK_LOG, files: fakeDump(inv.script, content) }));
    const res = await downloadSram({ cfg, adapter: 'stlink', binPath: bin, image: SRAM_IMAGE, device: c8, runner, onProgress: (s) => stages.push(s) });
    expect(res.ok).toBe(true);
    expect(res.mode).toBe('sram');
    expect(res.verified).toBe(true);
    expect(res.bytesWritten).toBe(0x394);
    expect(calls).toHaveLength(1);
    const script = calls[0].script;
    expect(script).toContain('load_image ');
    expect(script).toContain('0x20000000 bin');
    // read-back via dump_image (916 = 0x394 bytes) instead of OpenOCD verify_image
    expect(script).toContain('dump_image ');
    expect(script).toContain('0x20000000 916');
    expect(script).not.toContain('verify_image');
    expect(script).toContain('mww 0xE000ED08 0x20000000');
    expect(script).toContain('reg sp 0x20005000');
    expect(script).toContain('reg pc 0x200002c9');
    expect(script).toMatch(/\nresume\n/);
    // Guarantee: no flash programming command in the SRAM script
    expect(script).not.toMatch(/\bprogram\b/);
    expect(script).not.toMatch(/\bflash\b/);
    expect(stages).toContain('verify');
    // dump file and temp dir cleaned up
    const m = /dump_image (\S+) 0x20000000 916/.exec(script);
    expect(m).toBeTruthy();
    await expect(fs.access(path.dirname(m![1]))).rejects.toThrow();
  });

  it('fails with E_VERIFY_MISMATCH and reports the offset when read-back differs from the image', async () => {
    const bin = path.join(tmp, 'sram-bad.bin');
    const content = Buffer.alloc(0x394, 0x5a);
    await fs.writeFile(bin, content);
    const { runner } = fakeRunner((inv) => ({ log: SRAM_OK_LOG, files: fakeDump(inv.script, content, (b) => { b[0x10] = 0x00; }) }));
    const res = await downloadSram({ cfg, adapter: 'stlink', binPath: bin, image: SRAM_IMAGE, device: c8, runner });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('E_VERIFY_MISMATCH');
    expect(res.verified).toBe(false);
    expect(res.message).toMatch(/偏移 0x10：目标 0x00，期望 0x5a/);
  });

  it('fails with E_VERIFY_MISMATCH when OpenOCD produced no read-back file', async () => {
    const bin = path.join(tmp, 'sram-nodump.bin');
    await fs.writeFile(bin, Buffer.alloc(0x394, 0x11));
    const { runner } = fakeRunner(() => ({ log: SRAM_OK_LOG }));
    const res = await downloadSram({ cfg, adapter: 'stlink', binPath: bin, image: SRAM_IMAGE, device: c8, runner });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('E_VERIFY_MISMATCH');
    expect(res.message).toMatch(/未能从目标读回数据/);
  });

  it('skips the read-back and reports verified=false when verification is disabled', async () => {
    const bin = path.join(tmp, 'sram-noverify.bin');
    await fs.writeFile(bin, Buffer.alloc(0x394, 0x22));
    const { runner, calls } = fakeRunner(() => ({ log: SRAM_OK_LOG }));
    const res = await downloadSram({ cfg, adapter: 'stlink', binPath: bin, image: SRAM_IMAGE, device: c8, verify: false, runner });
    expect(res.ok).toBe(true);
    expect(res.verified).toBe(false);
    expect(calls[0].script).not.toMatch(/dump_image|verify_image/);
  });

  it('rejects an oversized image BEFORE spawning OpenOCD', async () => {
    const bin = path.join(tmp, 'big.bin');
    await fs.writeFile(bin, Buffer.alloc(16));
    const big: ImageInfo = {
      ...SRAM_IMAGE,
      segments: [{ lma: 0x20000000, vma: 0x20000000, filesz: 0, memsz: 20 * 1024 + 1, flags: 'RW' }]
    };
    const { runner, calls } = fakeRunner(() => ({ log: SRAM_OK_LOG }));
    const res = await downloadSram({ cfg, adapter: 'stlink', binPath: bin, image: big, device: c8, runner });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('E_SRAM_OVERFLOW');
    expect(calls).toHaveLength(0);
  });

  it('rejects a Flash-layout image in SRAM mode without touching the probe', async () => {
    const bin = path.join(tmp, 'sram2.bin');
    await fs.writeFile(bin, Buffer.alloc(16));
    const flashImage: ImageInfo = {
      ...SRAM_IMAGE,
      segments: [{ lma: 0x08000000, vma: 0x08000000, filesz: 0x394, memsz: 0x394, flags: 'RWE' }],
      resetHandler: 0x080002c9
    };
    const { runner, calls } = fakeRunner(() => ({ log: SRAM_OK_LOG }));
    const res = await downloadSram({ cfg, adapter: 'stlink', binPath: bin, image: flashImage, device: c8, runner });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('E_IMAGE_OUT_OF_RANGE');
    expect(calls).toHaveLength(0);
  });

  it('supports BOOT-pin boot mode (reset run, no reg writes)', async () => {
    const bin = path.join(tmp, 'sram3.bin');
    await fs.writeFile(bin, Buffer.alloc(16));
    const { runner, calls } = fakeRunner((inv) => ({ log: SRAM_OK_LOG, files: fakeDump(inv.script, Buffer.alloc(16)) }));
    const res = await downloadSram({ cfg, adapter: 'stlink', binPath: bin, image: SRAM_IMAGE, device: c8, bootMode: 'bootpins', runner });
    expect(res.ok).toBe(true);
    const script = calls[0].script;
    expect(script).toContain('reset run');
    expect(script).not.toContain('reg pc');
    expect(script).not.toMatch(/\bprogram\b/);
  });
});

describe('probeTarget (mock OpenOCD)', () => {
  it('identifies STM32F103C8 from a probe log', async () => {
    const { runner, calls } = fakeRunner(() => ({
      log: 'Info : STLINK V2J46S7\nInfo : SWD DPIDR 0x1ba01477\nInfo : device id = 0x20036410\nInfo : flash size = 64 KiB\n'
    }));
    const res = await probeTarget(cfg, { adapter: 'stlink', runner });
    expect(res.ok).toBe(true);
    expect(res.info.matchedDevice).toBe('STM32F103C8');
    expect(res.info.deviceId).toBe('0x20036410');
    expect(calls[0].script).toContain('flash probe 0');
  });

  it('reports E_TARGET_NOT_CONNECTED when the probe cannot open', async () => {
    const { runner } = fakeRunner(() => ({ log: 'Error: open failed\n', exitCode: 0 }));
    const res = await probeTarget(cfg, { adapter: 'stlink', runner });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('E_TARGET_NOT_CONNECTED');
  });
});
