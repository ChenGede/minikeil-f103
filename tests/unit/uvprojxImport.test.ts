import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decodeXmlEntities, parseXml, importUvprojxProject } from '../../src/main/core/uvprojxImport';

const TEMPLATES = path.resolve(__dirname, '../../resources/templates');
const FIXTURE = path.resolve(__dirname, '../fixtures/passwordbox');

describe('parseXml (minimal XML reader)', () => {
  it('parses elements, attributes, text, self-closing tags, comments and CDATA', () => {
    const doc = parseXml(`<?xml version="1.0"?>
      <!-- comment -->
      <Project a="1" b='x &amp; y'>
        <Targets><Target><TargetName>P &lt;1&gt;</TargetName><Empty/></Target></Targets>
        <Note><![CDATA[raw <tag> & stuff]]></Note>
      </Project>`);
    const project = doc.children.find((c) => c.name === 'Project')!;
    expect(project.attrs.a).toBe('1');
    expect(project.attrs.b).toBe('x & y');
    expect(project.children.find((c) => c.name === 'Targets')!.children[0].children[0].text.trim()).toBe('P <1>');
    expect(project.children.find((c) => c.name === 'Note')!.text).toBe('raw <tag> & stuff');
  });

  it('decodes numeric and named entities', () => {
    expect(decodeXmlEntities('A&#x26;B&#38;C&apos;D&quot;')).toBe("A&B&C'D\"");
  });
});

describe('importUvprojxProject (Keil .uvprojx -> .mkproj)', () => {
  let tmp = '';
  let result: Awaited<ReturnType<typeof importUvprojxProject>>;

  beforeAll(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'minikeil-uvprojx-unit-'));
    await fs.cp(FIXTURE, tmp, { recursive: true });
    result = await importUvprojxProject(path.join(tmp, 'MDK-ARM', 'PasswordBox.uvprojx'), {
      templatesDir: TEMPLATES,
      defaultMode: 'flash'
    });
  }, 60000);

  afterAll(async () => {
    if (tmp) await fs.rm(tmp, { recursive: true, force: true });
  });

  it('places the generated .mkproj and compat files at the project root', async () => {
    expect(result.reusedExisting).toBe(false);
    expect(result.projectRoot).toBe(tmp);
    expect(result.mkprojPath).toBe(path.join(tmp, 'PasswordBox.mkproj'));
    expect(await fs.readFile(result.mkprojPath, 'utf8')).toContain('"schemaVersion": 1');
    for (const f of [
      '.minikeil/startup_stm32f10x_md.s',
      '.minikeil/core_cm3.c',
      '.minikeil/STM32F103C8_FLASH.ld',
      '.minikeil/STM32F103C8_SRAM.ld',
      '.minikeil/import-notes.txt'
    ]) {
      await expect(fs.stat(path.join(tmp, f))).resolves.toBeTruthy();
    }
    // Original Keil project and startup file are untouched.
    expect(await fs.readFile(path.join(tmp, 'MDK-ARM', 'PasswordBox.uvprojx'), 'utf8')).toContain('<uAC6>0</uAC6>');
  });

  it('maps device, target name, defines and output name', () => {
    const p = result.state.data;
    expect(p.name).toBe('PasswordBox');
    expect(p.device).toBe('STM32F103C8');
    expect(p.defines).toEqual(['USE_STDPERIPH_DRIVER', 'STM32F10X_MD']);
    expect(p.output).toEqual({ name: 'PasswordBox', dir: 'build' });
    expect(p.linker).toEqual({ flash: '.minikeil/STM32F103C8_FLASH.ld', sram: '.minikeil/STM32F103C8_SRAM.ld' });
    expect(p.download.mode).toBe('flash');
  });

  it('converts include paths and collects only compilable sources', () => {
    const p = result.state.data;
    expect(p.includes).toEqual([
      'Libraries/CMSIS/CM3/CoreSupport',
      'Libraries/CMSIS/CM3/DeviceSupport/ST/STM32F10x',
      'Libraries/STM32F10x_StdPeriph_Driver/inc',
      'USER',
      'APP',
      'HARDWARE/DELAY',
      'HARDWARE/BUZZER',
      'HARDWARE/SERVO',
      'HARDWARE/ENCODER',
      'HARDWARE/KEY',
      'HARDWARE/OLED',
      'HARDWARE/FLASH'
    ]);
    const files = p.groups.flatMap((g) => g.files);
    expect(files.every((f) => !f.endsWith('.h'))).toBe(true);
    expect(files).toContain('USER/main.c');
    expect(files).toContain('APP/app.c');
    expect(files).toContain('HARDWARE/OLED/oled.c');
    expect(files).toContain('Libraries/STM32F10x_StdPeriph_Driver/src/stm32f10x_spi.c');
    // Keil ARM startup and vendor core_cm3.c are substituted by bundled files.
    expect(files).toContain('.minikeil/startup_stm32f10x_md.s');
    expect(files).toContain('.minikeil/core_cm3.c');
    expect(files.some((f) => /startup_stm32f10x_md\.s$/.test(f) && !f.startsWith('.minikeil/'))).toBe(false);
    expect(files.some((f) => /CoreSupport\/core_cm3\.c$/.test(f))).toBe(false);
    expect(p.groups.map((g) => g.name)).toContain('HARDWARE');
  });

  it('records human-readable notes about substitutions and ignored Keil options', () => {
    const text = result.notes.join('\n');
    expect(text).toContain('启动文件');
    expect(text).toContain('core_cm3.c');
    expect(text).toContain('MicroLIB');
    expect(result.state.notes).toEqual(result.notes);
    expect(result.state.valid).toBe(true);
  });

  it('reuses an existing generated .mkproj unless force is set', async () => {
    const again = await importUvprojxProject(path.join(tmp, 'MDK-ARM', 'PasswordBox.uvprojx'), {
      templatesDir: TEMPLATES,
      defaultMode: 'flash'
    });
    expect(again.reusedExisting).toBe(true);
    expect(again.notes[0]).toContain('已存在');
    const forced = await importUvprojxProject(path.join(tmp, 'MDK-ARM', 'PasswordBox.uvprojx'), {
      templatesDir: TEMPLATES,
      defaultMode: 'sram',
      force: true
    });
    expect(forced.reusedExisting).toBe(false);
    expect(forced.state.data.download.mode).toBe('sram');
  });

  it('records the Keil IROM/IRAM layout and bakes it into the generated FLASH ld', async () => {
    expect(result.state.data.memory).toEqual({
      flash: { origin: 0x08000000, size: 0x10000 },
      ram: { origin: 0x20000000, size: 0x5000 }
    });
    const ld = await fs.readFile(path.join(tmp, '.minikeil', 'STM32F103C8_FLASH.ld'), 'utf8');
    expect(ld).toContain('ORIGIN = 0x08000000, LENGTH = 64K');
    expect(ld).toContain('ORIGIN = 0x20000000, LENGTH = 20K');
    expect(ld).toContain('_estack = 0x20005000;');
  });

  it('inherits a custom Keil IROM offset and IRAM size (Flash only)', async () => {
    const tmp3 = await fs.mkdtemp(path.join(os.tmpdir(), 'minikeil-uvprojx-mem-'));
    try {
      await fs.cp(FIXTURE, tmp3, { recursive: true });
      const projFile = path.join(tmp3, 'MDK-ARM', 'PasswordBox.uvprojx');
      const xml = await fs.readFile(projFile, 'utf8');
      const mod = xml
        .replace(
          /(<IROM>\s*<Type>1<\/Type>\s*<StartAddress>)0x8000000(<\/StartAddress>\s*<Size>)0x10000(<\/Size>)/,
          (_m, a: string, b: string, c: string) => `${a}0x8004000${b}0x8000${c}`
        )
        .replace(
          /(<IRAM>\s*<Type>0<\/Type>\s*<StartAddress>)0x20000000(<\/StartAddress>\s*<Size>)0x5000(<\/Size>)/,
          (_m, a: string, b: string, c: string) => `${a}0x20000000${b}0x4000${c}`
        );
      expect(mod).not.toBe(xml);
      await fs.writeFile(projFile, mod, 'utf8');

      const r = await importUvprojxProject(projFile, { templatesDir: TEMPLATES, defaultMode: 'flash' });
      expect(r.state.data.memory).toEqual({
        flash: { origin: 0x08004000, size: 0x8000 },
        ram: { origin: 0x20000000, size: 0x4000 }
      });
      const ld = await fs.readFile(path.join(r.projectRoot, '.minikeil', 'STM32F103C8_FLASH.ld'), 'utf8');
      expect(ld).toContain('ORIGIN = 0x08004000, LENGTH = 32K');
      expect(ld).toContain('ORIGIN = 0x20000000, LENGTH = 16K');
      expect(ld).toContain('_estack = 0x20004000;');
      expect(ld).toContain('end of RAM (16 KiB)');

      const notes = r.notes.join('\n');
      expect(notes).toContain('已继承 Keil 内存布局');
      expect(notes).toContain('0x08004000');
      expect(notes).toContain('SCB->VTOR');

      // SRAM-mode script keeps the chip's default 20 KiB RAM layout.
      const sram = await fs.readFile(path.join(r.projectRoot, '.minikeil', 'STM32F103C8_SRAM.ld'), 'utf8');
      expect(sram).toContain('ORIGIN = 0x20000000, LENGTH = 20K');
      expect(sram).toContain('_estack = 0x20005000;');
    } finally {
      await fs.rm(tmp3, { recursive: true, force: true });
    }
  });

  it('falls back to device defaults when Keil IROM/IRAM exceeds the chip', async () => {
    const tmp4 = await fs.mkdtemp(path.join(os.tmpdir(), 'minikeil-uvprojx-badmem-'));
    try {
      await fs.cp(FIXTURE, tmp4, { recursive: true });
      const projFile = path.join(tmp4, 'MDK-ARM', 'PasswordBox.uvprojx');
      const xml = await fs.readFile(projFile, 'utf8');
      const mod = xml.replace(
        /(<IROM>\s*<Type>1<\/Type>\s*<StartAddress>)0x8000000(<\/StartAddress>\s*<Size>)0x10000(<\/Size>)/,
        (_m, a: string, b: string, c: string) => `${a}0x8000000${b}0x20000${c}`
      );
      expect(mod).not.toBe(xml);
      await fs.writeFile(projFile, mod, 'utf8');

      const r = await importUvprojxProject(projFile, { templatesDir: TEMPLATES });
      expect(r.state.data.memory).toEqual({
        flash: { origin: 0x08000000, size: 0x10000 },
        ram: { origin: 0x20000000, size: 0x5000 }
      });
      const notes = r.notes.join('\n');
      expect(notes).toContain('不可用');
      expect(notes).toContain('默认容量');
      const ld = await fs.readFile(path.join(r.projectRoot, '.minikeil', 'STM32F103C8_FLASH.ld'), 'utf8');
      expect(ld).toContain('ORIGIN = 0x08000000, LENGTH = 64K');
    } finally {
      await fs.rm(tmp4, { recursive: true, force: true });
    }
  });

  it('also accepts legacy Keil 4 .uvproj files', async () => {
    const tmp2 = await fs.mkdtemp(path.join(os.tmpdir(), 'minikeil-uvproj4-'));
    try {
      await fs.cp(FIXTURE, tmp2, { recursive: true });
      const r = await importUvprojxProject(path.join(tmp2, 'MDK-ARM', 'PasswordBox.uvproj'), {
        templatesDir: TEMPLATES
      });
      expect(r.state.data.device).toBe('STM32F103C8');
      expect(r.state.data.groups.flatMap((g) => g.files)).toContain('USER/main.c');
    } finally {
      await fs.rm(tmp2, { recursive: true, force: true });
    }
  });
});
