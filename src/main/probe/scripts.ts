export type ProbeAdapter = 'stlink' | 'jlink';

/** OpenOCD forwards -c/-f/-l arguments through Tcl, which eats backslashes. Always use '/'. */
export function toOcdPath(p: string): string {
  return p.replace(/\\/g, '/');
}

export interface OcdScriptOptions {
  adapter: ProbeAdapter;
  adapterSpeedKhz?: number;
  commands: string[];
}

/** Interface config file name for the selected probe. */
export function interfaceCfg(adapter: ProbeAdapter): string {
  return adapter === 'jlink' ? 'interface/jlink.cfg' : 'interface/stlink.cfg';
}

export function targetCfg(): string {
  return 'target/stm32f1x.cfg';
}

/** Assemble the one-shot OpenOCD Tcl script (no shell quoting involved: passed via -f). */
export function buildOcdScript(opts: OcdScriptOptions): string {
  const lines: string[] = [`# MiniKeil-F103 generated OpenOCD script (${opts.adapter})`];
  if (opts.adapterSpeedKhz && opts.adapterSpeedKhz > 0) {
    lines.push(`adapter speed ${Math.round(opts.adapterSpeedKhz)}`);
  }
  lines.push(...opts.commands);
  return lines.join('\n') + '\n';
}

export function buildOcdArgs(opts: {
  scriptsDir: string;
  adapter: ProbeAdapter;
  scriptPath: string;
  logPath: string;
}): string[] {
  return [
    '-l',
    toOcdPath(opts.logPath),
    '-s',
    toOcdPath(opts.scriptsDir),
    '-f',
    interfaceCfg(opts.adapter),
    '-f',
    targetCfg(),
    '-f',
    toOcdPath(opts.scriptPath)
  ];
}

/** Strip characters that OpenOCD might choke on / that break ASCII staging names. */
export function sanitizeAsciiName(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]/g, '_');
}
