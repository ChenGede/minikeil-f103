import { describe, expect, it } from 'vitest';
import { parseProbeLog, ocdFailed, ocdErrorLines } from '../../src/main/probe/openocd';
import { buildOcdArgs, buildOcdScript, sanitizeAsciiName, toOcdPath } from '../../src/main/probe/scripts';
import { parseMemoryUsage } from '../../src/main/build/linker';
import { buildSramCommands, firstMismatch, sramCommandsTouchFlash } from '../../src/main/download/sramPlugin';

describe('OpenOCD path and script helpers', () => {
  it('converts backslashes to forward slashes', () => {
    expect(toOcdPath('E:\\fuxian2\\build\\x.elf')).toBe('E:/fuxian2/build/x.elf');
    expect(toOcdPath('C:/a/b')).toBe('C:/a/b');
  });

  it('builds an ASCII-safe staged image name', () => {
    expect(sanitizeAsciiName('固件 v1.elf')).toBe('___v1.elf');
    expect(sanitizeAsciiName('pc13.elf')).toBe('pc13.elf');
  });

  it('builds the one-shot script with adapter speed before init', () => {
    const s = buildOcdScript({ adapter: 'stlink', adapterSpeedKhz: 1000, commands: ['init', 'shutdown'] });
    expect(s.split('\n').slice(0, 3)).toEqual(['# MiniKeil-F103 generated OpenOCD script (stlink)', 'adapter speed 1000', 'init']);
    const jl = buildOcdScript({ adapter: 'jlink', commands: ['init'] });
    expect(jl).not.toContain('adapter speed');
  });

  it('builds args in the proven order and uses the right interface cfg', () => {
    const args = buildOcdArgs({ scriptsDir: 'C:\\s', adapter: 'stlink', scriptPath: 'C:\\t\\a.tcl', logPath: 'C:\\t\\a.log' });
    expect(args).toEqual(['-l', 'C:/t/a.log', '-s', 'C:/s', '-f', 'interface/stlink.cfg', '-f', 'target/stm32f1x.cfg', '-f', 'C:/t/a.tcl']);
    const j = buildOcdArgs({ scriptsDir: '/s', adapter: 'jlink', scriptPath: '/t/a.tcl', logPath: '/t/a.log' });
    expect(j).toContain('interface/jlink.cfg');
  });
});

describe('OpenOCD log parsing', () => {
  const okLog = [
    'xPack Open On-Chip Debugger 0.12.0',
    'Info : STLINK V2J46S7 (API v2) VID:PID 0483:3748',
    'Info : SWD DPIDR 0x1ba01477',
    'Info : device id = 0x20036410',
    'Info : flash size = 64 KiB',
    '** Programming Started **',
    '** Programming Finished **',
    '** Verify Started **',
    '** Verified OK **',
    '** Resetting Target **',
    '', ''
  ].join('\n');

  it('extracts DPIDR, device id, flash size and matches STM32F103C8', () => {
    const info = parseProbeLog(okLog);
    expect(info.dpidr).toBe('0x1ba01477');
    expect(info.deviceId).toBe('0x20036410');
    expect(info.flashSizeKb).toBe(64);
    expect(info.matchedDevice).toBe('STM32F103C8');
    expect(info.warnings).toEqual([]);
  });

  it('warns (but does not fail) when OpenOCD over-reports flash size', () => {
    const info = parseProbeLog('Info : device id = 0x20036410\nInfo : flash size = 256 KiB\n');
    expect(info.matchedDevice).toBe('STM32F103C8');
    expect(info.warnings.join(' ')).toContain('256');
  });

  it('detects failures from Error lines, Failed markers and exit codes', () => {
    expect(ocdFailed(okLog, 0)).toBe(false);
    expect(ocdFailed('Error: open failed\n', 0)).toBe(true);
    expect(ocdFailed('** Programming Failed **\n', 0)).toBe(true);
    expect(ocdFailed('', 1)).toBe(true);
    expect(ocdFailed('Info : INITIALIZATION FAILED check not relevant', 0)).toBe(false);
    expect(ocdErrorLines('Error: open failed\nInfo : x\n').length).toBe(1);
  });
});

describe('parseMemoryUsage', () => {
  it('parses --print-memory-usage output in mixed units', () => {
    const text = [
      'Memory region         Used Size  Region Size  %age Used',
      '           FLASH:         920 B        64 KB      1.40%',
      '             RAM:        1576 B        20 KB      7.70%',
      'ld.exe: done'
    ].join('\n');
    const m = parseMemoryUsage(text);
    expect(m).toMatchObject({ flashUsed: 920, flashTotal: 64 * 1024, ramUsed: 1576, ramTotal: 20 * 1024 });
  });

  it('returns undefined when there is no memory table', () => {
    expect(parseMemoryUsage('hello')).toBeUndefined();
  });
});

describe('SRAM command builder', () => {
  it('loads, dumps for host-side verification, remaps VTOR, sets SP/PC and resumes without touching Flash', () => {
    const cmds = buildSramCommands({
      stagedBin: 'C:\\Temp\\a\\image.bin',
      ramBase: 0x20000000,
      initialSp: 0x20005000,
      resetHandler: 0x200002c8,
      bootMode: 'debugger',
      verifyDump: 'C:\\Temp\\a\\readback.bin',
      imageSize: 932
    });
    expect(cmds).toEqual([
      'init',
      'reset halt',
      'load_image C:/Temp/a/image.bin 0x20000000 bin',
      'dump_image C:/Temp/a/readback.bin 0x20000000 932',
      'mww 0xE000ED08 0x20000000',
      'reg sp 0x20005000',
      'reg pc 0x200002c9',
      'resume',
      'shutdown'
    ]);
    // Never use OpenOCD verify_image for SRAM: on stm32f1x its CRC algorithm runs
    // from the work area at 0x20000000 and overwrites the image just loaded.
    expect(cmds.join('\n')).not.toMatch(/verify_image/);
    expect(sramCommandsTouchFlash(cmds)).toBe(false);
  });

  it('uses reset run for BOOT-pin boot and never flashes', () => {
    const cmds = buildSramCommands({
      stagedBin: '/tmp/image.bin',
      ramBase: 0x20000000,
      initialSp: 0x20005000,
      resetHandler: 0x200002c9,
      bootMode: 'bootpins',
      verifyDump: '/tmp/readback.bin',
      imageSize: 16
    });
    expect(cmds).toContain('dump_image /tmp/readback.bin 0x20000000 16');
    expect(cmds).toContain('reset run');
    expect(cmds).not.toContain('resume');
    expect(sramCommandsTouchFlash(cmds)).toBe(false);
  });

  it('omits the read-back dump when verification is disabled', () => {
    const cmds = buildSramCommands({
      stagedBin: '/tmp/image.bin',
      ramBase: 0x20000000,
      initialSp: 0x20005000,
      resetHandler: 0x200002c9,
      bootMode: 'debugger'
    });
    expect(cmds.join('\n')).not.toMatch(/dump_image|verify_image/);
  });

  it('firstMismatch reports the first differing byte or length mismatch', () => {
    expect(firstMismatch(Buffer.from([1, 2, 3]), Buffer.from([1, 2, 3]))).toBeUndefined();
    expect(firstMismatch(Buffer.from([1, 9, 3]), Buffer.from([1, 2, 3]))).toEqual({ offset: 1, actual: 9, expected: 2 });
    expect(firstMismatch(Buffer.from([1, 2]), Buffer.from([1, 2, 3]))).toEqual({ offset: 2, actual: 2, expected: 3 });
  });
});
