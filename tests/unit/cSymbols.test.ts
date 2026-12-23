import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseHeaderSymbols } from '../../src/main/core/cSymbols';
import type { CSymbol } from '../../src/shared/types';

const SAMPLE = `#ifndef __DEMO_H
#define __DEMO_H

#include <stdint.h>

#define DEMO_MAX 128U
#define DEMO_CLAMP(x, min) (((x) < (min)) ? (min) : (x))
#define __DEMO_GUARD__

typedef unsigned int demo_u32;

typedef struct
{
    uint32_t crl;
    uint32_t crh;
} DemoGpio;

typedef struct
{
    uint16_t mode;
} DemoMode, *DemoModePtr;

typedef enum
{
    DEMO_OFF = 0,
    DEMO_ON = 1
} DemoState;

extern volatile uint32_t g_demo_ticks;

void Demo_Init(DemoGpio *port, uint16_t pin);
uint8_t Demo_Read(const DemoGpio *port, uint16_t pin);

static inline uint32_t demo_inline(uint32_t v)
{
    if (v > DEMO_MAX) {
        return DEMO_MAX;
    }
    return v;
}

#ifdef __cplusplus
extern "C" {
#endif
void Demo_C_API(void);
#ifdef __cplusplus
}
#endif

#endif
`;

function byName(list: CSymbol[], name: string): CSymbol | undefined {
  return list.find((s) => s.name === name);
}

describe('unit: cSymbols header parser', () => {
  const syms = parseHeaderSymbols(SAMPLE);

  it('extracts object-like and function-like macros, skipping include guards', () => {
    expect(byName(syms, 'DEMO_MAX')).toMatchObject({ kind: 'macro', detail: '128U' });
    const clamp = byName(syms, 'DEMO_CLAMP');
    expect(clamp?.kind).toBe('macro');
    expect(clamp?.insertText).toBe('DEMO_CLAMP(${1:x}, ${2:min})');
    expect(byName(syms, '__DEMO_H')).toBeUndefined();
    expect(byName(syms, '__DEMO_GUARD__')).toBeUndefined();
  });

  it('extracts function prototypes and inline definitions with parameter snippets', () => {
    const init = byName(syms, 'Demo_Init');
    expect(init?.kind).toBe('function');
    expect(init?.insertText).toBe('Demo_Init(${1:port}, ${2:pin})');
    expect(init?.signature).toContain('Demo_Init(');

    const read = byName(syms, 'Demo_Read');
    expect(read?.kind).toBe('function');
    expect(read?.insertText).toBe('Demo_Read(${1:port}, ${2:pin})');

    const inlineFn = byName(syms, 'demo_inline');
    expect(inlineFn?.kind).toBe('function');
    expect(inlineFn?.insertText).toBe('demo_inline(${1:v})');

    const cApi = byName(syms, 'Demo_C_API');
    expect(cApi?.kind).toBe('function');
    expect(cApi?.insertText).toBe('Demo_C_API()');
  });

  it('extracts typedefs, struct/enum tags, enumerators and extern variables', () => {
    expect(byName(syms, 'demo_u32')).toMatchObject({ kind: 'type' });
    expect(byName(syms, 'DemoGpio')).toMatchObject({ kind: 'struct' });
    expect(byName(syms, 'DemoMode')).toMatchObject({ kind: 'struct' });
    expect(byName(syms, 'DemoModePtr')).toMatchObject({ kind: 'struct' });
    expect(byName(syms, 'DemoState')).toMatchObject({ kind: 'enum' });
    expect(byName(syms, 'DEMO_OFF')).toMatchObject({ kind: 'enumerator', detail: '0' });
    expect(byName(syms, 'DEMO_ON')).toMatchObject({ kind: 'enumerator', detail: '1' });
    expect(byName(syms, 'g_demo_ticks')).toMatchObject({ kind: 'variable' });
  });

  it('never suggests control-flow keywords or struct fields as functions', () => {
    expect(byName(syms, 'if')).toBeUndefined();
    expect(byName(syms, 'return')).toBeUndefined();
    expect(byName(syms, 'crl')).toBeUndefined();
    expect(byName(syms, 'mode')).toBeUndefined();
  });

  it('parses the real StdPeriph GPIO header', async () => {
    const file = path.resolve(
      __dirname,
      '../../resources/templates/stm32f103-stdperiph/Libraries/STM32F10x_StdPeriph_Driver/inc/stm32f10x_gpio.h'
    );
    const text = await fs.readFile(file, 'utf8');
    const list = parseHeaderSymbols(text);
    expect(list.length).toBeGreaterThan(20);
    const init = byName(list, 'GPIO_Init');
    expect(init?.kind).toBe('function');
    expect(init?.insertText).toBe('GPIO_Init(${1:GPIOx}, ${2:GPIO_InitStruct})');
    expect(byName(list, 'GPIO_SetBits')?.kind).toBe('function');
    expect(byName(list, 'GPIO_Pin_12')).toMatchObject({ kind: 'macro' });
    expect(byName(list, 'GPIO_InitTypeDef')).toMatchObject({ kind: 'struct' });
  });
});
