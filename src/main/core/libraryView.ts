import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { run, type Runner } from './processRunner';

/**
 * GNU ld (binutils) shipped with the xPack arm-none-eabi toolchain fails to open
 * files whose absolute path contains non-ASCII characters (e.g. a toolchain
 * installed under a Chinese folder name): gcc itself compiles fine, but ld
 * cannot read crt0.o / libc_nano.a from the install prefix.
 *
 * Fix: link through an ASCII-only "library view" made of directory junctions
 * (created automatically under %TEMP%/minikeil-f103/libview). The link then runs
 * gcc -nostdlib with explicit crt objects and ASCII -L dirs, so neither the
 * driver nor ld is ever handed a non-ASCII path.
 */
export interface LibraryView {
  /** true when the explicit -nostdlib link layout is used. */
  explicit: boolean;
  libcDir: string;
  libgccDir: string;
  /** ASCII-safe paths of the crt objects that exist in this toolchain. */
  crt: { crti?: string; crtbegin?: string; crt0?: string; crtend?: string; crtn?: string };
  libcFile: string;
  hasNano: boolean;
  hasLibm: boolean;
  hasNosys: boolean;
}

const ASCII = /^[\x20-\x7e]+$/;
const cache = new Map<string, Promise<LibraryView | undefined>>();

function exists(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

async function printFileName(gcc: string, flag: string, runner: Runner): Promise<string | undefined> {
  const r = await runner(gcc, ['-mcpu=cortex-m3', '-mthumb', flag], { timeoutMs: 15000 });
  if (r.code !== 0) return undefined;
  const out = r.stdout.trim().split(/\r?\n/)[0]?.trim();
  if (!out) return undefined;
  return path.resolve(out);
}

function ensureJunction(linkPath: string, target: string): boolean {
  try {
    const st = fs.lstatSync(linkPath);
    if (st.isSymbolicLink() || st.isDirectory()) {
      // Already present: verify it still points at the expected target.
      try {
        if (fs.realpathSync(linkPath).toLowerCase() === fs.realpathSync(target).toLowerCase()) return true;
      } catch {
        /* fallthrough: recreate */
      }
      fs.rmSync(linkPath, { recursive: true, force: true });
    }
  } catch {
    /* not present */
  }
  try {
    fs.mkdirSync(path.dirname(linkPath), { recursive: true });
    fs.symlinkSync(path.win32.resolve(target), linkPath, 'junction');
    return true;
  } catch {
    return false;
  }
}

async function buildLibraryView(gcc: string, runner: Runner): Promise<LibraryView | undefined> {
  const libgccFile = await printFileName(gcc, '-print-libgcc-file-name', runner);
  if (!libgccFile || !exists(libgccFile)) return undefined;
  const libgccDirReal = path.dirname(libgccFile);

  let libcFile = await printFileName(gcc, '-print-file-name=libc_nano.a', runner);
  let hasNano = !!libcFile && exists(libcFile);
  if (!hasNano) {
    libcFile = await printFileName(gcc, '-print-file-name=libc.a', runner);
    if (!libcFile || !exists(libcFile)) return undefined;
  }
  if (!libcFile) return undefined;
  const libcDirReal = path.dirname(libcFile);

  const libmFile = await printFileName(gcc, '-print-file-name=libm.a', runner);
  const nosysFile = await printFileName(gcc, '-print-file-name=libnosys.a', runner);

  let libcDir = libcDirReal;
  let libgccDir = libgccDirReal;
  if (!ASCII.test(libcDirReal) || !ASCII.test(libgccDirReal)) {
    const key = createHash('sha1').update(`${libgccDirReal}|${libcDirReal}`).digest('hex').slice(0, 12);
    const viewRoot = path.join(os.tmpdir(), 'minikeil-f103', 'libview', key);
    const libgccLink = path.join(viewRoot, 'libgcc');
    const libcLink = path.join(viewRoot, 'libc');
    if (!ensureJunction(libgccLink, libgccDirReal) || !ensureJunction(libcLink, libcDirReal)) {
      // Cannot create a junction: fall back to the default driver link and hope for the best.
      return undefined;
    }
    libgccDir = libgccLink;
    libcDir = libcLink;
  }

  const crtFile = (dir: string, name: string): string | undefined => {
    const p = path.join(dir, name);
    return exists(p) ? p : undefined;
  };

  return {
    explicit: true,
    libgccDir,
    libcDir,
    crt: {
      crti: crtFile(libgccDir, 'crti.o'),
      crtbegin: crtFile(libgccDir, 'crtbegin.o'),
      crt0: crtFile(libcDir, 'crt0.o'),
      crtend: crtFile(libgccDir, 'crtend.o'),
      crtn: crtFile(libgccDir, 'crtn.o')
    },
    libcFile: hasNano ? 'c_nano' : 'c',
    hasNano,
    hasLibm: !!libmFile && exists(libmFile),
    hasNosys: !!nosysFile && exists(nosysFile)
  };
}

/** Resolve (and cache) the ASCII library view for a gcc executable. */
export function resolveLibraryView(gcc: string, runner: Runner = run): Promise<LibraryView | undefined> {
  const key = path.resolve(gcc);
  if (!cache.has(key)) cache.set(key, buildLibraryView(gcc, runner));
  return cache.get(key)!;
}

/** Drop entries that only make sense with the default driver link. */
export function stripSpecFlags(ldFlags: string[]): string[] {
  return ldFlags.filter((f) => !/^-specs=/.test(f));
}
