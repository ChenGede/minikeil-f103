import { describe, expect, it } from 'vitest';
import { buildPinConfig, normalizePinSettings, usesStdPeriphLibrary } from '../../src/main/core/pinConfig';
import { LQFP48, LQFP64, packageOfDevice, parseGpioKey } from '../../src/shared/pinoutData';
import type { PinSetting, ProjectFile } from '../../src/shared/types';

function baseProject(overrides: Partial<ProjectFile> = {}): ProjectFile {
  return {
    schemaVersion: 1,
    name: 'demo',
    device: 'STM32F103C8',
    groups: [],
    includes: [],
    defines: [],
    linker: { flash: 'STM32F103C8_FLASH.ld' },
    cFlags: ['-std=gnu11'],
    ldFlags: [],
    output: { name: 'firmware', dir: 'build' },
    download: { mode: 'flash', probe: 'stlink', interface: 'swd', adapterSpeedKhz: 1000, sramBoot: 'debugger', autoBuild: true },
    ...overrides
  };
}

describe('pinout package data', () => {
  it('builds LQFP48 and LQFP64 pin tables with consistent numbering and GPIO keys', () => {
    expect(LQFP48.pins).toHaveLength(48);
    expect(LQFP64.pins).toHaveLength(64);
    for (const pkg of [LQFP48, LQFP64]) {
      expect(pkg.pins.map((p) => p.num)).toEqual(pkg.pins.map((_, i) => i + 1));
      expect(new Set(pkg.pins.map((p) => p.name)).size).toBe(pkg.pins.length);
    }
    expect(LQFP48.pins[0].name).toBe('VBAT');
    expect(LQFP48.pins[24]).toMatchObject({ num: 25, name: 'PB12', kind: 'gpio', port: 'B', bit: 12 });
    expect(LQFP48.pins[43]).toMatchObject({ num: 44, name: 'BOOT0', kind: 'boot' });
    expect(LQFP48.pins.filter((p) => p.kind === 'gpio')).toHaveLength(37);
    expect(LQFP64.pins.filter((p) => p.kind === 'gpio')).toHaveLength(51);
    expect(LQFP64.pins[53]).toMatchObject({ num: 54, name: 'PD2', kind: 'gpio', port: 'D', bit: 2 });
  });

  it('maps device ids to packages and rejects unsupported packages', () => {
    expect(packageOfDevice('STM32F103C8')).toBe(LQFP48);
    expect(packageOfDevice('stm32f103c8t6')).toBe(LQFP48);
    expect(packageOfDevice('STM32F103CB')).toBe(LQFP48);
    expect(packageOfDevice('STM32F103RB')).toBe(LQFP64);
    expect(packageOfDevice('STM32F103V8')).toBeNull();
    expect(parseGpioKey('pb12')).toEqual({ key: 'PB12', port: 'B', bit: 12 });
    expect(parseGpioKey('PA16')).toBeNull();
    expect(parseGpioKey('VDD_1')).toBeNull();
  });
});

describe('normalizePinSettings / usesStdPeriphLibrary', () => {
  it('drops reset entries, canonicalizes keys and ignores invalid fields', () => {
    const res = normalizePinSettings({
      pb12: { mode: 'out_pp', speed: '50MHz', initial: 'high', label: ' LED ', signal: 'TIM' },
      PA0: { mode: 'reset' },
      PA1: { mode: 'bogus' },
      XYZ: { mode: 'in_pu' },
      PA2: { mode: 'in_pu', speed: '400MHz', initial: 'mid' }
    } as never);
    expect(res).toEqual({
      PB12: { mode: 'out_pp', speed: '50MHz', initial: 'high', label: 'LED', signal: 'TIM' },
      PA2: { mode: 'in_pu' }
    });
  });

  it('detects StdPeriph projects from defines or include paths', () => {
    expect(usesStdPeriphLibrary(baseProject({ defines: ['USE_STDPERIPH_DRIVER'] }))).toBe(true);
    expect(usesStdPeriphLibrary(baseProject({ includes: ['Libraries\\STM32F10x_StdPeriph_Driver\\inc'] }))).toBe(true);
    expect(usesStdPeriphLibrary(baseProject({ defines: ['STM32F103xB'], includes: ['Drivers/CMSIS/Include'] }))).toBe(false);
  });
});

describe('StdPeriph code generation', () => {
  const pins: Record<string, PinSetting> = {
    PB12: { mode: 'out_pp', speed: '2MHz', initial: 'high', label: 'BUZZER' },
    PA0: { mode: 'in_pu', label: 'KEY1' },
    PA9: { mode: 'af_pp', speed: '50MHz', signal: 'USART1_TX', label: 'UART1_TX' },
    PA4: { mode: 'analog' }
  };

  it('emits pin_config.h / pin_config.c with clock, mode, speed, level and label macros', () => {
    const res = buildPinConfig('STM32F103C8', pins, { stdPeriph: true });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.warnings).toEqual([]);
    expect(res.files.map((f) => f.rel)).toEqual(['Core/Inc/pin_config.h', 'Core/Src/pin_config.c']);
    const header = res.files[0].content;
    const source = res.files[1].content;
    expect(header).toContain('#include "stm32f10x.h"');
    expect(header).toContain('void pin_config_init(void);');
    expect(header).toContain('#define BUZZER_PORT GPIOB');
    expect(header).toContain('#define BUZZER_PIN  GPIO_Pin_12');
    expect(header).toContain('#define KEY1_PORT GPIOA');
    expect(header).toContain('#define UART1_TX_PIN  GPIO_Pin_9');

    expect(source).toContain('#include "stm32f10x_gpio.h"');
    expect(source).toContain('#include "stm32f10x_rcc.h"');
    expect(source).toContain('RCC_APB2PeriphClockCmd(RCC_APB2Periph_GPIOA | RCC_APB2Periph_GPIOB, ENABLE);');
    // Sorted by port/pin: PA0, PA4, PA9, PB12
    const i0 = source.indexOf('gpio.GPIO_Pin   = GPIO_Pin_0;');
    const i4 = source.indexOf('gpio.GPIO_Pin   = GPIO_Pin_4;');
    const i9 = source.indexOf('gpio.GPIO_Pin   = GPIO_Pin_9;');
    const i12 = source.indexOf('gpio.GPIO_Pin   = GPIO_Pin_12;');
    expect(i0).toBeGreaterThan(0);
    expect(i4).toBeGreaterThan(i0);
    expect(i9).toBeGreaterThan(i4);
    expect(i12).toBeGreaterThan(i9);
    expect(source).toContain('gpio.GPIO_Mode  = GPIO_Mode_IPU;');
    expect(source).toContain('gpio.GPIO_Mode  = GPIO_Mode_AIN;');
    expect(source).toContain('gpio.GPIO_Speed = GPIO_Speed_50MHz;');
    expect(source).toContain('gpio.GPIO_Mode  = GPIO_Mode_AF_PP;');
    expect(source).toContain('GPIO_SetBits(GPIOB, GPIO_Pin_12);');
    expect(source).toContain('gpio.GPIO_Mode  = GPIO_Mode_Out_PP;');
    expect(source).toContain('复用信号 USART1_TX');
    expect(source).not.toContain('GPIO_ResetBits');
  });

  it('supports LQFP64 R-series pins', () => {
    const res = buildPinConfig('STM32F103RB', { PC10: { mode: 'out_pp', initial: 'low' }, PD2: { mode: 'in_pd' } }, { stdPeriph: true });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const src = res.files[1].content;
    expect(src).toContain('RCC_APB2Periph_GPIOC | RCC_APB2Periph_GPIOD');
    expect(src).toContain('GPIO_ResetBits(GPIOC, GPIO_Pin_10);');
    expect(src).toContain('gpio.GPIO_Mode  = GPIO_Mode_IPD;');
  });
});

describe('register-level code generation', () => {
  it('computes CRL/CRH nibbles, BSRR levels and clock enables for CMSIS-only projects', () => {
    const res = buildPinConfig(
      'STM32F103C8',
      {
        PA5: { mode: 'out_pp', speed: '50MHz', initial: 'low', label: 'LED' },
        PA9: { mode: 'af_od', speed: '10MHz' },
        PB12: { mode: 'in_pu' }
      },
      { stdPeriph: false }
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const header = res.files[0].content;
    const source = res.files[1].content;
    expect(header).toContain('#include "stm32f1xx.h"');
    expect(header).toContain('#define LED_PIN  ((uint16_t)0x0020U)  /* PA5 */');
    expect(source).toContain('RCC->APB2ENR |= RCC_APB2ENR_IOPAEN | RCC_APB2ENR_IOPBEN;');
    expect(source).toContain('GPIOA->BSRR = 0x00200000UL;  /* 初始低电平 (ODR=0) */');
    expect(source).toContain('GPIOA->CRL = (GPIOA->CRL & ~0x00F00000UL) | 0x00300000UL;  /* CNF/MODE = 0x3 */');
    expect(source).toContain('GPIOA->CRH = (GPIOA->CRH & ~0x000000F0UL) | 0x000000D0UL;  /* CNF/MODE = 0xD */');
    expect(source).toContain('GPIOB->BSRR = 0x00001000UL;  /* 上拉: ODR=1 */');
    expect(source).toContain('GPIOB->CRH = (GPIOB->CRH & ~0x000F0000UL) | 0x00080000UL;  /* CNF/MODE = 0x8 */');
    expect(source).not.toContain('stm32f10x_gpio.h');
  });
});

describe('validation, warnings and errors', () => {
  it('warns about SWD pins unless kept as SWD signals, and about backups/OSC pins', () => {
    const broken = buildPinConfig('STM32F103C8', { PA13: { mode: 'out_pp' } }, { stdPeriph: true });
    expect(broken.ok).toBe(true);
    if (broken.ok) expect(broken.warnings.join('\n')).toContain('SWDIO');

    const swd = buildPinConfig('STM32F103C8', { PA13: { mode: 'af_pp', signal: 'SWDIO' } }, { stdPeriph: true });
    expect(swd.ok).toBe(true);
    if (swd.ok) expect(swd.warnings).toEqual([]);

    const osc = buildPinConfig('STM32F103C8', { PC13: { mode: 'out_pp' }, PD0: { mode: 'in_float' } }, { stdPeriph: true });
    expect(osc.ok).toBe(true);
    if (osc.ok) {
      expect(osc.warnings.join('\n')).toContain('备份域');
      expect(osc.warnings.join('\n')).toContain('PD01_REMAP');
    }

    const remap = buildPinConfig('STM32F103C8', { PB6: { mode: 'af_od', signal: 'I2C1_SCL' }, PB8: { mode: 'af_pp', signal: 'CAN_RX' } }, { stdPeriph: true });
    expect(remap.ok).toBe(true);
    if (remap.ok) {
      expect(remap.warnings.join('\n')).toContain('需要 AFIO 重映射');
      expect(remap.warnings).not.toContain('PB6 的复用信号 I2C1_SCL 需要');
    }
  });

  it('reports readable errors for unsupported packages, bad pins, labels and empty configs', () => {
    const cases: { device: string; pins: Record<string, PinSetting>; error: RegExp }[] = [
      { device: 'STM32F103V8', pins: { PA0: { mode: 'in_pu' } }, error: /封装暂不支持/ },
      { device: 'STM32F103C8', pins: { PC0: { mode: 'in_pu' } }, error: /不在 STM32F103C8 的 LQFP48 封装中/ },
      { device: 'STM32F103C8', pins: { PA0: { mode: 'out_pp', label: '1LED' } }, error: /不是合法的 C 标识符/ },
      { device: 'STM32F103C8', pins: { PA0: { mode: 'out_pp', label: 'int' } }, error: /C 关键字/ },
      {
        device: 'STM32F103C8',
        pins: { PA0: { mode: 'out_pp', label: 'LED' }, PA1: { mode: 'in_pu', label: 'LED' } },
        error: /标签“LED”重复/
      },
      { device: 'STM32F103C8', pins: {}, error: /尚未配置任何引脚/ }
    ];
    for (const c of cases) {
      const res = buildPinConfig(c.device, c.pins, { stdPeriph: true });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error).toMatch(c.error);
    }
  });
});
