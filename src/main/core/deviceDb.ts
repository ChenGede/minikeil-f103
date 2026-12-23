export type Density = 'low' | 'medium' | 'high';

export interface DeviceProfile {
  id: string;
  density: Density;
  /** CMSIS device define used when compiling, e.g. STM32F103xB. */
  cmsisDefine: string;
  flashBase: number;
  flashKb: number;
  ramBase: number;
  ramKb: number;
  /** Flash page (erase granularity) in KiB. */
  pageKb: number;
  /** DBGMCU_IDCODE DEV_ID, e.g. 0x410. */
  devId: number;
}

const FLASH_BASE = 0x08000000;
const RAM_BASE = 0x20000000;

interface Row {
  id: string;
  density: Density;
  flashKb: number;
  ramKb: number;
}

// STM32F103 sub-family table (RM0008 / ST datasheets). Flash page size: 1 KiB for
// low- and medium-density parts, 2 KiB for high-density parts.
const ROWS: Row[] = [
  { id: 'STM32F103C4', density: 'low', flashKb: 16, ramKb: 6 },
  { id: 'STM32F103C6', density: 'low', flashKb: 32, ramKb: 10 },
  { id: 'STM32F103R4', density: 'low', flashKb: 16, ramKb: 6 },
  { id: 'STM32F103R6', density: 'low', flashKb: 32, ramKb: 10 },
  { id: 'STM32F103T4', density: 'low', flashKb: 16, ramKb: 6 },
  { id: 'STM32F103T6', density: 'low', flashKb: 32, ramKb: 10 },

  { id: 'STM32F103C8', density: 'medium', flashKb: 64, ramKb: 20 },
  { id: 'STM32F103CB', density: 'medium', flashKb: 128, ramKb: 20 },
  { id: 'STM32F103R8', density: 'medium', flashKb: 64, ramKb: 20 },
  { id: 'STM32F103RB', density: 'medium', flashKb: 128, ramKb: 20 },
  { id: 'STM32F103V8', density: 'medium', flashKb: 64, ramKb: 20 },
  { id: 'STM32F103VB', density: 'medium', flashKb: 128, ramKb: 20 },
  { id: 'STM32F103T8', density: 'medium', flashKb: 64, ramKb: 20 },
  { id: 'STM32F103TB', density: 'medium', flashKb: 128, ramKb: 20 },

  { id: 'STM32F103RC', density: 'high', flashKb: 256, ramKb: 48 },
  { id: 'STM32F103RD', density: 'high', flashKb: 384, ramKb: 64 },
  { id: 'STM32F103RE', density: 'high', flashKb: 512, ramKb: 64 },
  { id: 'STM32F103VC', density: 'high', flashKb: 256, ramKb: 48 },
  { id: 'STM32F103VD', density: 'high', flashKb: 384, ramKb: 64 },
  { id: 'STM32F103VE', density: 'high', flashKb: 512, ramKb: 64 },
  { id: 'STM32F103ZC', density: 'high', flashKb: 256, ramKb: 48 },
  { id: 'STM32F103ZD', density: 'high', flashKb: 384, ramKb: 64 },
  { id: 'STM32F103ZE', density: 'high', flashKb: 512, ramKb: 64 }
];

const DENSITY_META: Record<Density, { cmsisDefine: string; pageKb: number; devId: number }> = {
  low: { cmsisDefine: 'STM32F103x6', pageKb: 1, devId: 0x412 },
  medium: { cmsisDefine: 'STM32F103xB', pageKb: 1, devId: 0x410 },
  high: { cmsisDefine: 'STM32F103xE', pageKb: 2, devId: 0x414 }
};

function build(row: Row): DeviceProfile {
  const meta = DENSITY_META[row.density];
  return {
    id: row.id,
    density: row.density,
    cmsisDefine: meta.cmsisDefine,
    flashBase: FLASH_BASE,
    flashKb: row.flashKb,
    ramBase: RAM_BASE,
    ramKb: row.ramKb,
    pageKb: meta.pageKb,
    devId: meta.devId
  };
}

const DEVICES: DeviceProfile[] = ROWS.map(build);
const BY_ID = new Map(DEVICES.map((d) => [d.id.toUpperCase(), d]));

export function listDevices(): DeviceProfile[] {
  return DEVICES.slice();
}

/** Accepts 'STM32F103C8', 'stm32f103c8t6', 'STM32F103C8T6' etc. */
export function getDevice(id: string | undefined | null): DeviceProfile | undefined {
  if (!id) return undefined;
  const key = id.trim().toUpperCase();
  const direct = BY_ID.get(key);
  if (direct) return direct;
  // Strip a trailing package/code suffix (e.g. C8T6 -> C8, RBT6 -> RB).
  const m = /^(STM32F103[A-Z][0-9A-Z])/.exec(key);
  return m ? BY_ID.get(m[1]) : undefined;
}

export function densityOfDevId(devId: number): Density | undefined {
  for (const [density, meta] of Object.entries(DENSITY_META) as [Density, (typeof DENSITY_META)[Density]][]) {
    if (meta.devId === devId) return density;
  }
  return undefined;
}

/** Best-effort identification from DBGMCU DEV_ID (+ optional OpenOCD flash size in KiB). */
export function resolveByDevId(devId: number, flashKb?: number): DeviceProfile | undefined {
  const density = densityOfDevId(devId);
  if (!density) return undefined;
  const candidates = DEVICES.filter((d) => d.density === density);
  // Flash-size hint first; for medium-density parts OpenOCD often reports 128 KiB
  // even on 64 KiB silicon, so fall back to the smallest matching part.
  const exact = candidates.find((d) => d.flashKb === flashKb);
  return exact ?? candidates[0];
}
