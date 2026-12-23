import { describe, expect, it } from 'vitest';
import { parseGccDiagnostics, parseLdDiagnostics } from '../../src/main/build/diagnostics';

describe('parseGccDiagnostics', () => {
  it('parses error/warning/note with and without column', () => {
    const text = [
      "Core/Src/main.c: In function 'main':",
      "Core/Src/main.c:42:5: error: 'foo' undeclared (first use in this function)",
      'Core/Src/main.c:43: warning: unused variable x',
      "Core/Src/main.c:44:1: note: each undeclared identifier is reported only once",
      'Core/Src/main.c:10:10: fatal error: missing.h: No such file or directory',
      'In file included from Core/Src/main.c:1:'
    ].join('\n');
    const d = parseGccDiagnostics(text, 'C:/proj');
    expect(d).toHaveLength(4);
    expect(d[0]).toMatchObject({ file: 'Core/Src/main.c', line: 42, column: 5, severity: 'error' });
    expect(d[1]).toMatchObject({ line: 43, severity: 'warning', column: undefined });
    expect(d[2]).toMatchObject({ severity: 'note', line: 44 });
    expect(d[3]).toMatchObject({ severity: 'error', column: 10 });
    expect(d[3].message).toContain('missing.h');
  });

  it('handles assembler errors and absolute paths', () => {
    const text = [
      'C:\\proj\\Core\\Startup\\startup_stm32f103xb.s:70: Error: bad instruction `bogus\'',
      'Core/Startup/startup_stm32f103xb.s:71: Warning: ignoring zeroOp'
    ].join('\n');
    const d = parseGccDiagnostics(text, 'C:/proj');
    expect(d).toHaveLength(2);
    expect(d[0]).toMatchObject({ severity: 'error', line: 70 });
    expect(d[1].severity).toBe('warning');
    expect(d[1].file).toBe('Core/Startup/startup_stm32f103xb.s');
  });

  it('handles tool-level errors without position', () => {
    const d = parseGccDiagnostics('arm-none-eabi-gcc.exe: error: nonexistent.c: No such file or directory', 'C:/proj');
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ file: '', line: 0, severity: 'error', source: 'gcc' });
  });
});

describe('parseLdDiagnostics', () => {
  it('parses undefined reference with object context', () => {
    const text = [
      '/usr/bin/ld: build/flash/obj/main.c.o: in function `main\':',
      "main.c:(.text.main+0x14): undefined reference to `missing_func'",
      'collect2: error: ld returned 1 exit status'
    ].join('\n');
    const d = parseLdDiagnostics(text, 'C:/proj');
    expect(d.some((x) => x.message.includes('undefined reference') && x.message.includes('missing_func'))).toBe(true);
  });

  it('parses multiple definition and region overflow', () => {
    const text = [
      "build/flash/obj/a.o: multiple definition of `counter'",
      "region `FLASH' overflowed by 512 bytes"
    ].join('\n');
    const d = parseLdDiagnostics(text);
    expect(d.some((x) => x.message.includes('multiple definition'))).toBe(true);
    expect(d.some((x) => x.message.includes('FLASH') && x.message.includes('512'))).toBe(true);
  });

  it('does not mistake harmless lines for errors', () => {
    const d = parseLdDiagnostics('x.c.o: in function `main\':\n(.text+0x0):\n');
    expect(d).toHaveLength(0);
  });
});
