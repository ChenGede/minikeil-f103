import { describe, expect, it } from 'vitest';
import { densityOfDevId, getDevice, listDevices, resolveByDevId } from '../../src/main/core/deviceDb';

describe('deviceDb', () => {
  it('lists every supported STM32F103 profile with complete fields', () => {
    const list = listDevices();
    expect(list.length).toBeGreaterThan(20);
    for (const d of list) {
      expect(d.flashBase).toBe(0x08000000);
      expect(d.ramBase).toBe(0x20000000);
      expect(d.flashKb).toBeGreaterThan(0);
      expect(d.ramKb).toBeGreaterThan(0);
      expect([1, 2]).toContain(d.pageKb);
      expect([0x410, 0x412, 0x414]).toContain(d.devId);
    }
  });

  it('resolves an STM32F103C8 by several spellings', () => {
    expect(getDevice('STM32F103C8')).toMatchObject({ flashKb: 64, ramKb: 20, pageKb: 1, devId: 0x410, density: 'medium' });
    expect(getDevice('stm32f103c8t6')?.id).toBe('STM32F103C8');
    expect(getDevice('STM32F103C8T6')?.id).toBe('STM32F103C8');
    expect(getDevice('STM32F103XXX')).toBeUndefined();
  });

  it('has correct page sizes and densities', () => {
    expect(getDevice('STM32F103C6')).toMatchObject({ density: 'low', flashKb: 32, ramKb: 10, pageKb: 1, devId: 0x412 });
    expect(getDevice('STM32F103CB')).toMatchObject({ density: 'medium', flashKb: 128, ramKb: 20, pageKb: 1 });
    expect(getDevice('STM32F103RE')).toMatchObject({ density: 'high', flashKb: 512, ramKb: 64, pageKb: 2, devId: 0x414 });
    expect(getDevice('STM32F103ZE')).toMatchObject({ flashKb: 512, ramKb: 64, pageKb: 2 });
  });

  it('maps DBGMCU device ids to densities and defaults sensibly', () => {
    expect(densityOfDevId(0x410)).toBe('medium');
    expect(densityOfDevId(0x414)).toBe('high');
    expect(densityOfDevId(0x412)).toBe('low');
    expect(densityOfDevId(0x999)).toBeUndefined();
    expect(resolveByDevId(0x410, 64)?.id).toBe('STM32F103C8');
    expect(resolveByDevId(0x410, 128)?.id).toBe('STM32F103CB');
    // flash size over-reported by a clone: still resolves to a medium-density part
    expect(resolveByDevId(0x410, 256)?.id).toBe('STM32F103C8');
    expect(resolveByDevId(0x414, 512)?.id).toBe('STM32F103RE');
  });
});
