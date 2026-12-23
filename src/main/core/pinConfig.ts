/**
 * Graphical pinout support: normalize saved pin settings and generate
 * `Core/Inc/pin_config.h` + `Core/Src/pin_config.c` for either the STM32F10x
 * StdPeriph library or CMSIS register-level projects.
 */
import type { PinGenFile, PinLevel, PinMode, PinSetting, PinSpeed, ProjectFile } from '../../shared/types';
import {
  AF_OPTIONS,
  PIN_CAUTION_NOTES,
  PIN_MODE_LABELS,
  packageOfDevice,
  parseGpioKey,
  type PackagePin,
  type PinPackage
} from '../../shared/pinoutData';

export const PIN_CONFIG_HEADER_REL = 'Core/Inc/pin_config.h';
export const PIN_CONFIG_SOURCE_REL = 'Core/Src/pin_config.c';
export const PIN_CONFIG_GROUP = 'Pin Config';

const PIN_MODES: PinMode[] = ['reset', 'in_float', 'in_pu', 'in_pd', 'analog', 'out_pp', 'out_od', 'af_pp', 'af_od'];
const PIN_SPEEDS: PinSpeed[] = ['2MHz', '10MHz', '50MHz'];
const LABEL_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

const C_KEYWORDS = new Set([
  'auto', 'break', 'case', 'char', 'const', 'continue', 'default', 'do', 'double', 'else', 'enum', 'extern',
  'float', 'for', 'goto', 'if', 'inline', 'int', 'long', 'register', 'restrict', 'return', 'short', 'signed',
  'sizeof', 'static', 'struct', 'switch', 'typedef', 'union', 'unsigned', 'void', 'volatile', 'while',
  '_Bool', '_Complex', '_Imaginary', '_Alignas', '_Alignof', '_Atomic', '_Generic', '_Noreturn',
  '_Static_assert', '_Thread_local'
]);

/** Drop reset/unknown entries, coerce keys to canonical GPIO names, trim strings. */
export function normalizePinSettings(input: unknown): Record<string, PinSetting> {
  const out: Record<string, PinSetting> = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  for (const [rawKey, raw] of Object.entries(input as Record<string, unknown>)) {
    const parsed = parseGpioKey(rawKey);
    if (!parsed) continue;
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const mode = r.mode as PinMode;
    if (!PIN_MODES.includes(mode) || mode === 'reset') continue;
    const setting: PinSetting = { mode };
    if (PIN_SPEEDS.includes(r.speed as PinSpeed)) setting.speed = r.speed as PinSpeed;
    if (r.initial === 'low' || r.initial === 'high') setting.initial = r.initial;
    if (typeof r.label === 'string' && r.label.trim()) setting.label = r.label.trim().slice(0, 64);
    if (typeof r.signal === 'string' && r.signal.trim()) setting.signal = r.signal.trim().slice(0, 64);
    out[parsed.key] = setting;
  }
  return out;
}

/** StdPeriph projects define USE_STDPERIPH_DRIVER or include the StdPeriph driver headers. */
export function usesStdPeriphLibrary(project: ProjectFile): boolean {
  if (project.defines.some((d) => /^\s*USE_STDPERIPH_DRIVER\s*$/i.test(d))) return true;
  return project.includes.some((inc) => /stdperiph_driver[\\/]inc/i.test(inc.replace(/\\/g, '/')));
}

type EffectiveMode = Exclude<PinMode, 'reset'>;

interface PlannedPin {
  key: string;
  port: string;
  bit: number;
  pinNum: number;
  mode: EffectiveMode;
  speed: PinSpeed;
  initial: PinLevel;
  label?: string;
  signal?: string;
}

interface PinPlan {
  pkg: PinPackage | null;
  deviceId: string;
  planned: PlannedPin[];
  warnings: string[];
  error?: string;
}

function addCautionWarning(key: string, pin: PlannedPin, warnings: string[]): void {
  const note = PIN_CAUTION_NOTES[key];
  if (!note) return;
  const sig = pin.signal ?? '';
  if (key === 'PA13' && (sig === 'SWDIO' || sig === 'JTMS')) return;
  if (key === 'PA14' && (sig === 'SWCLK' || sig === 'JTCK')) return;
  if (key === 'PA15' && sig === 'JTDI') return;
  if (key === 'PB3' && sig === 'JTDO') return;
  if (key === 'PB4' && sig === 'JNTRST') return;
  warnings.push(`${key}：${note}`);
}

function planPins(deviceId: string, pins: Record<string, PinSetting>): PinPlan {
  const pkg = packageOfDevice(deviceId);
  const warnings: string[] = [];
  if (!pkg) {
    return {
      pkg: null,
      deviceId,
      planned: [],
      warnings,
      error: `当前芯片 ${deviceId} 的封装暂不支持图形化引脚配置（支持 STM32F103C 系列 LQFP48 与 R 系列 LQFP64）`
    };
  }
  const gpioPins = new Map<string, PackagePin>();
  for (const p of pkg.pins) if (p.kind === 'gpio' && p.port !== undefined && p.bit !== undefined) gpioPins.set(p.name, p);

  const labels = new Map<string, string>();
  const planned: PlannedPin[] = [];

  for (const [key, setting] of Object.entries(normalizePinSettings(pins))) {
    const parsed = parseGpioKey(key);
    if (!parsed) continue;
    const pkgPin = gpioPins.get(parsed.key);
    if (!pkgPin) {
      return { pkg, deviceId, planned: [], warnings, error: `引脚 ${parsed.key} 不在 ${deviceId} 的 ${pkg.name} 封装中` };
    }
    if (setting.label) {
      if (!LABEL_RE.test(setting.label)) {
        return {
          pkg,
          deviceId,
          planned: [],
          warnings,
          error: `引脚 ${parsed.key} 的标签“${setting.label}”不是合法的 C 标识符（需以字母/下划线开头，只含字母、数字、下划线）`
        };
      }
      if (C_KEYWORDS.has(setting.label)) {
        return { pkg, deviceId, planned: [], warnings, error: `引脚 ${parsed.key} 的标签“${setting.label}”是 C 关键字，不能用作宏名` };
      }
      const prev = labels.get(setting.label);
      if (prev) {
        return { pkg, deviceId, planned: [], warnings, error: `引脚标签“${setting.label}”重复（${prev} 与 ${parsed.key}）` };
      }
      labels.set(setting.label, parsed.key);
    }

    const mode = setting.mode as EffectiveMode;
    const needsSpeed = mode === 'out_pp' || mode === 'out_od' || mode === 'af_pp' || mode === 'af_od';
    const needsInitial = mode === 'out_pp' || mode === 'out_od';
    const isAf = mode === 'af_pp' || mode === 'af_od';
    const pin: PlannedPin = {
      key: parsed.key,
      port: parsed.port,
      bit: parsed.bit,
      pinNum: pkgPin.num,
      mode,
      speed: needsSpeed && PIN_SPEEDS.includes(setting.speed as PinSpeed) ? (setting.speed as PinSpeed) : '2MHz',
      initial: needsInitial && setting.initial === 'high' ? 'high' : 'low',
      ...(setting.label ? { label: setting.label } : {}),
      ...(isAf && setting.signal ? { signal: setting.signal } : {})
    };
    planned.push(pin);
    addCautionWarning(parsed.key, pin, warnings);
    if (isAf && pin.signal) {
      const af = (AF_OPTIONS[parsed.key] ?? []).find((o) => o.name.toUpperCase() === pin.signal!.toUpperCase());
      if (af?.remap) {
        warnings.push(`${parsed.key} 的复用信号 ${af.name} 需要 AFIO 重映射；本工具只配置引脚的复用模式，请在代码中另行调用重映射配置`);
      }
    }
  }

  if (planned.length === 0) {
    return { pkg, deviceId, planned: [], warnings, error: '尚未配置任何引脚，请先在芯片图上选择引脚并设置功能' };
  }
  planned.sort((a, b) => (a.port === b.port ? a.bit - b.bit : a.port.localeCompare(b.port)));
  return { pkg, deviceId, planned, warnings };
}

function speedSuffix(speed: PinSpeed): string {
  return speed.replace('MHz', ' MHz');
}

function pinComment(p: PlannedPin, pkg: PinPackage): string {
  const bits = [PIN_MODE_LABELS[p.mode]];
  if (p.mode === 'out_pp' || p.mode === 'out_od' || p.mode === 'af_pp' || p.mode === 'af_od') bits.push(speedSuffix(p.speed));
  if (p.mode === 'out_pp' || p.mode === 'out_od') bits.push(p.initial === 'high' ? '初始高电平' : '初始低电平');
  if (p.signal) bits.push(`复用信号 ${p.signal}`);
  if (p.label) bits.push(`标签 ${p.label}`);
  return `${pkg.id} pin ${p.pinNum} · ${p.key} · ${bits.join('，')}`;
}

function buildHeader(plan: PinPlan, stdPeriph: boolean): string {
  const pkg = plan.pkg!;
  const useStdp = stdPeriph;
  const lines: string[] = [];
  lines.push('/**');
  lines.push(' * @file    pin_config.h');
  lines.push(` * @brief   由 MiniKeil-F103 图形化引脚配置自动生成（芯片 ${plan.deviceId}，封装 ${pkg.name}）`);
  lines.push(' *');
  lines.push(' * 在软件中重新生成引脚代码会覆盖本文件的手工修改。');
  lines.push(' * 在 main() 初始化阶段调用一次 pin_config_init() 即可完成所有已配置引脚的初始化。');
  lines.push(' */');
  lines.push('');
  lines.push('#ifndef PIN_CONFIG_H');
  lines.push('#define PIN_CONFIG_H');
  lines.push('');
  lines.push(useStdp ? '#include "stm32f10x.h"' : '#include "stm32f1xx.h"');
  lines.push('');
  lines.push('#ifdef __cplusplus');
  lines.push('extern "C" {');
  lines.push('#endif');
  lines.push('');
  lines.push('void pin_config_init(void);');
  lines.push('');
  const labelled = plan.planned.filter((p) => p.label);
  if (labelled.length > 0) {
    lines.push('/* 引脚标签宏：例如 LED_PORT / LED_PIN，可直接用于 GPIO_SetBits(LED_PORT, LED_PIN) */');
    for (const p of labelled) {
      const pinValue = useStdp ? `GPIO_Pin_${p.bit}` : `((uint16_t)0x${(1 << p.bit).toString(16).toUpperCase().padStart(4, '0')}U)`;
      lines.push(`#define ${p.label}_PORT GPIO${p.port}`);
      lines.push(`#define ${p.label}_PIN  ${pinValue}  /* ${p.key} */`);
    }
    lines.push('');
  } else {
    lines.push('/* 尚未设置引脚标签（可在引脚详情里填写标签，例如 LED / BUZZER） */');
    lines.push('');
  }
  lines.push('#ifdef __cplusplus');
  lines.push('}');
  lines.push('#endif');
  lines.push('');
  lines.push('#endif /* PIN_CONFIG_H */');
  lines.push('');
  return lines.join('\n');
}

const STDP_SPEED: Record<PinSpeed, string> = {
  '2MHz': 'GPIO_Speed_2MHz',
  '10MHz': 'GPIO_Speed_10MHz',
  '50MHz': 'GPIO_Speed_50MHz'
};

const STDP_MODE: Record<EffectiveMode, string> = {
  in_float: 'GPIO_Mode_IN_FLOATING',
  in_pu: 'GPIO_Mode_IPU',
  in_pd: 'GPIO_Mode_IPD',
  analog: 'GPIO_Mode_AIN',
  out_pp: 'GPIO_Mode_Out_PP',
  out_od: 'GPIO_Mode_Out_OD',
  af_pp: 'GPIO_Mode_AF_PP',
  af_od: 'GPIO_Mode_AF_OD'
};

function buildStdPeriphSource(plan: PinPlan): string {
  const pkg = plan.pkg!;
  const ports = [...new Set(plan.planned.map((p) => p.port))].sort();
  const lines: string[] = [];
  lines.push('/**');
  lines.push(' * @file    pin_config.c');
  lines.push(` * @brief   由 MiniKeil-F103 图形化引脚配置自动生成（芯片 ${plan.deviceId}，封装 ${pkg.name}，STM32F10x 标准外设库）`);
  lines.push(' *');
  lines.push(' * 在软件中重新生成引脚代码会覆盖本文件的手工修改。');
  lines.push(' */');
  lines.push('#include "pin_config.h"');
  lines.push('#include "stm32f10x_gpio.h"');
  lines.push('#include "stm32f10x_rcc.h"');
  lines.push('');
  lines.push('void pin_config_init(void)');
  lines.push('{');
  lines.push('    GPIO_InitTypeDef gpio;');
  lines.push('');
  lines.push('    /* 使能已用 GPIO 端口的 APB2 时钟 */');
  lines.push(`    RCC_APB2PeriphClockCmd(${ports.map((pt) => `RCC_APB2Periph_GPIO${pt}`).join(' | ')}, ENABLE);`);
  for (const p of plan.planned) {
    lines.push('');
    lines.push(`    /* ${pinComment(p, pkg)} */`);
    if (p.mode === 'out_pp' || p.mode === 'out_od') {
      lines.push(p.initial === 'high' ? `    GPIO_SetBits(GPIO${p.port}, GPIO_Pin_${p.bit});` : `    GPIO_ResetBits(GPIO${p.port}, GPIO_Pin_${p.bit});`);
    }
    lines.push(`    gpio.GPIO_Pin   = GPIO_Pin_${p.bit};`);
    lines.push(`    gpio.GPIO_Speed = ${STDP_SPEED[p.speed]};`);
    lines.push(`    gpio.GPIO_Mode  = ${STDP_MODE[p.mode]};`);
    lines.push(`    GPIO_Init(GPIO${p.port}, &gpio);`);
  }
  lines.push('}');
  lines.push('');
  return lines.join('\n');
}

function registerNibble(p: PlannedPin): number {
  const modeBits = p.speed === '10MHz' ? 0x1 : p.speed === '2MHz' ? 0x2 : 0x3;
  switch (p.mode) {
    case 'analog':
      return 0x0;
    case 'in_float':
      return 0x4;
    case 'in_pu':
    case 'in_pd':
      return 0x8;
    case 'out_pp':
      return modeBits;
    case 'out_od':
      return 0x4 | modeBits;
    case 'af_pp':
      return 0x8 | modeBits;
    case 'af_od':
      return 0xc | modeBits;
  }
}

function hex32(v: number): string {
  return `0x${(v >>> 0).toString(16).toUpperCase().padStart(8, '0')}UL`;
}

function buildRegisterSource(plan: PinPlan): string {
  const pkg = plan.pkg!;
  const ports = [...new Set(plan.planned.map((p) => p.port))].sort();
  const lines: string[] = [];
  lines.push('/**');
  lines.push(' * @file    pin_config.c');
  lines.push(` * @brief   由 MiniKeil-F103 图形化引脚配置自动生成（芯片 ${plan.deviceId}，封装 ${pkg.name}，CMSIS 寄存器级）`);
  lines.push(' *');
  lines.push(' * 在软件中重新生成引脚代码会覆盖本文件的手工修改。');
  lines.push(' */');
  lines.push('#include "pin_config.h"');
  lines.push('');
  lines.push('void pin_config_init(void)');
  lines.push('{');
  lines.push('    /* 使能已用 GPIO 端口的 APB2 时钟 */');
  lines.push(`    RCC->APB2ENR |= ${ports.map((pt) => `RCC_APB2ENR_IOP${pt}EN`).join(' | ')};`);
  lines.push('    (void)RCC->APB2ENR; /* 读回一次，等待时钟使能生效 */');
  for (const p of plan.planned) {
    const port = `GPIO${p.port}`;
    const setBit = 1 << p.bit;
    const resetBit = 1 << (p.bit + 16);
    const cr = p.bit < 8 ? 'CRL' : 'CRH';
    const shift = 4 * (p.bit % 8);
    const nibble = registerNibble(p);
    const mask = 0xf * 2 ** shift;
    const val = nibble * 2 ** shift;
    lines.push('');
    lines.push(`    /* ${pinComment(p, pkg)} */`);
    if (p.mode === 'out_pp' || p.mode === 'out_od') {
      if (p.initial === 'high') lines.push(`    ${port}->BSRR = ${hex32(setBit)};  /* 初始高电平 (ODR=1) */`);
      else lines.push(`    ${port}->BSRR = ${hex32(resetBit)};  /* 初始低电平 (ODR=0) */`);
    } else if (p.mode === 'in_pu') {
      lines.push(`    ${port}->BSRR = ${hex32(setBit)};  /* 上拉: ODR=1 */`);
    } else if (p.mode === 'in_pd') {
      lines.push(`    ${port}->BSRR = ${hex32(resetBit)};  /* 下拉: ODR=0 */`);
    }
    if (nibble === 0) {
      lines.push(`    ${port}->${cr} &= ~${hex32(mask)};  /* CNF/MODE = 0x${nibble.toString(16).toUpperCase()} */`);
    } else {
      lines.push(`    ${port}->${cr} = (${port}->${cr} & ~${hex32(mask)}) | ${hex32(val)};  /* CNF/MODE = 0x${nibble.toString(16).toUpperCase()} */`);
    }
  }
  lines.push('}');
  lines.push('');
  return lines.join('\n');
}

export type PinBuildResult =
  | { ok: true; files: PinGenFile[]; warnings: string[] }
  | { ok: false; error: string; warnings: string[] };

export function buildPinConfig(
  deviceId: string,
  pins: Record<string, PinSetting>,
  opts: { stdPeriph: boolean }
): PinBuildResult {
  const plan = planPins(deviceId, pins);
  if (plan.error || !plan.pkg) {
    return { ok: false, error: plan.error ?? '无法生成引脚配置', warnings: plan.warnings };
  }
  const header = buildHeader(plan, opts.stdPeriph);
  const source = opts.stdPeriph ? buildStdPeriphSource(plan) : buildRegisterSource(plan);
  return {
    ok: true,
    files: [
      { rel: PIN_CONFIG_HEADER_REL, content: header },
      { rel: PIN_CONFIG_SOURCE_REL, content: source }
    ],
    warnings: plan.warnings
  };
}
