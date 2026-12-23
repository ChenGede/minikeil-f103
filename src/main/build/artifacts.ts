import type { ImageInfo, Segment } from '../../shared/types';
import { run, type Runner } from '../core/processRunner';

/** Parse `arm-none-eabi-readelf -l -W <elf>` program headers. */
export function parseReadelfProgramHeaders(text: string): { entry?: number; segments: Segment[] } {
  let entry: number | undefined;
  const e = /Entry point\s+(0x[0-9a-fA-F]+)/.exec(text);
  if (e) entry = Number(e[1]);

  const segments: Segment[] = [];
  for (const line of text.split(/\r?\n/)) {
    //  LOAD           0x001000 0x08000000 0x08000000 0x00394 0x00394 RWE 0x1000
    const m = /^\s*LOAD\s+(0x[0-9a-fA-F]+)\s+(0x[0-9a-fA-F]+)\s+(0x[0-9a-fA-F]+)\s+(0x[0-9a-fA-F]+)\s+(0x[0-9a-fA-F]+)\s+(\S+)\s+(0x[0-9a-fA-F]+)\s*$/.exec(line);
    if (m) {
      segments.push({
        lma: Number(m[3]),
        vma: Number(m[2]),
        filesz: Number(m[4]),
        memsz: Number(m[5]),
        flags: m[6]
      });
    }
  }
  return { entry, segments };
}

/** Extract the first words of the vector table from `objdump -s -j .isr_vector` output. */
export function parseVectorWords(objdumpText: string): number[] {
  const words: number[] = [];
  let inSection = false;
  for (const line of objdumpText.split(/\r?\n/)) {
    if (/Contents of section/i.test(line)) {
      inSection = true;
      continue;
    }
    if (!inSection) continue;
    const m = /^\s*[0-9a-fA-F]+\s+((?:[0-9a-fA-F]{8}\s+){1,4})/.exec(line);
    if (!m) continue;
    const groups = m[1].trim().split(/\s+/);
    for (const g of groups) {
      // 4 bytes little-endian
      const b = [g.slice(0, 2), g.slice(2, 4), g.slice(4, 6), g.slice(6, 8)].map((h) => parseInt(h, 16));
      if (b.some((n) => Number.isNaN(n))) continue;
      words.push(((b[3] << 24) | (b[2] << 16) | (b[1] << 8) | b[0]) >>> 0);
    }
    if (words.length >= 2) break;
  }
  return words;
}

export interface ImagePaths {
  elfPath: string;
  readelf: string;
  objdump: string;
}

/** Inspect an ELF: segments, entry, initial SP and reset vector. */
export async function inspectImage(paths: ImagePaths, runner: Runner = run): Promise<ImageInfo | undefined> {
  const ph = await runner(paths.readelf, ['-l', '-W', paths.elfPath], { timeoutMs: 20000 });
  if (ph.code !== 0) return undefined;
  const parsed = parseReadelfProgramHeaders(ph.stdout);
  if (!parsed.entry || parsed.segments.length === 0) return undefined;

  const vec = await runner(paths.objdump, ['-s', '-j', '.isr_vector', paths.elfPath], { timeoutMs: 20000 });
  const words = vec.code === 0 ? parseVectorWords(vec.stdout) : [];
  const initialSp = words[0] ?? 0;
  const resetHandler = words[1] ?? 0;
  const totalLoadSize = parsed.segments.reduce((sum, s) => sum + s.filesz, 0);

  return { entry: parsed.entry, segments: parsed.segments, initialSp, resetHandler, totalLoadSize };
}

export function hex(n: number): string {
  return `0x${(n >>> 0).toString(16).padStart(8, '0')}`;
}
