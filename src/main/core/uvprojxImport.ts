/**
 * Keil uVision project (.uvprojx / .uvproj) importer.
 *
 * Reads a Keil MDK 5 project file (XML), maps its target/files/includes/defines
 * onto the MiniKeil `.mkproj` model, and writes a GCC-compatible project next to
 * the original sources without touching the Keil project itself:
 *
 *   <projectRoot>/<TargetName>.mkproj        generated project file
 *   <projectRoot>/.minikeil/                  generated compatibility assets
 *       startup_stm32f10x_md.s                GCC (GNU as) vector table + startup
 *       core_cm3.c                            CMSIS core with GCC 15 safe strex asm
 *       system_stm32f10x.c                    only when the Keil project lacks one
 *       STM32F103xx_FLASH.ld / _SRAM.ld       GNU ld scripts sized for the device
 *
 * Why substitutions are needed:
 *   - Keil startup files are ARMASM syntax (`AREA`, `EXPORT`, ...), which GNU as
 *     cannot assemble.
 *   - Keil scatters (.sct) are not GNU ld scripts; we derive the memory layout
 *     from the device profile instead.
 *   - The vendor core_cm3.c uses `strex` inline asm that GCC >= 15 rejects
 *     ("registers may not be the same"); the bundled copy has the early-clobber
 *     constraint fix.
 *   - Keil static libraries (.lib) and object files cannot be linked by GCC and
 *     are skipped with a note.
 */
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { DownloadMode, MemoryLayout, MemoryRegion, ProjectFile, ProjectState } from '../../shared/types';
import {
  defaultMemoryLayout,
  formatHex32,
  formatKb,
  isDefaultMemoryLayout,
  validateMemoryLayout,
  vtorWarning
} from '../../shared/memoryLayout';
import { getDevice } from './deviceDb';
import { patchLinkerScriptText } from './memoryLayout';
import {
  defaultDownloadConfig,
  loadProjectFile,
  saveProjectFile,
  toPosix
} from './projectStore';

// ----------------------------------------------------------------- XML parser --

export interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeXmlEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (all, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
    }
    const named = NAMED_ENTITIES[body];
    return named ?? all;
  });
}

/**
 * Minimal, dependency-free XML reader sufficient for Keil project files:
 * elements, attributes (single/double quoted), text, CDATA, comments, PIs and
 * DOCTYPE are handled. Mixed content is flattened into node.text.
 */
export function parseXml(source: string): XmlNode {
  const src = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  const doc: XmlNode = { name: '#document', attrs: {}, children: [], text: '' };
  const stack: XmlNode[] = [doc];
  const top = (): XmlNode => stack[stack.length - 1];
  const appendText = (raw: string): void => {
    if (raw) top().text += decodeXmlEntities(raw);
  };

  let i = 0;
  const n = src.length;
  while (i < n) {
    const lt = src.indexOf('<', i);
    if (lt < 0) {
      appendText(src.slice(i));
      break;
    }
    if (lt > i) appendText(src.slice(i, lt));

    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (src.startsWith('<![CDATA[', lt)) {
      const end = src.indexOf(']]>', lt + 9);
      appendText(src.slice(lt + 9, end < 0 ? n : end));
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (src.startsWith('<?', lt)) {
      const end = src.indexOf('?>', lt + 2);
      i = end < 0 ? n : end + 2;
      continue;
    }
    if (src.startsWith('<!', lt)) {
      // DOCTYPE or other declarations: skip to the closing '>' outside [...]
      let j = lt + 2;
      let depth = 0;
      while (j < n) {
        const c = src[j];
        if (c === '[') depth++;
        else if (c === ']') depth = Math.max(0, depth - 1);
        else if (c === '>' && depth === 0) break;
        j++;
      }
      i = j + 1;
      continue;
    }

    // Find the end of the tag, respecting quoted attribute values.
    let j = lt + 1;
    let quote = '';
    while (j < n) {
      const c = src[j];
      if (quote) {
        if (c === quote) quote = '';
      } else if (c === '"' || c === "'") {
        quote = c;
      } else if (c === '>') {
        break;
      }
      j++;
    }
    if (j >= n) break;
    const raw = src.slice(lt + 1, j);
    i = j + 1;

    if (raw.startsWith('/')) {
      const name = raw.slice(1).trim();
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].name === name) {
          stack.length = k;
          break;
        }
      }
      continue;
    }

    const selfClosing = /\/\s*$/.test(raw);
    const body = selfClosing ? raw.replace(/\/\s*$/, '') : raw;
    const nameMatch = /^([^\s/>]+)/.exec(body);
    if (!nameMatch) continue;
    const name = nameMatch[1];
    const attrText = body.slice(nameMatch[0].length);
    const attrs: Record<string, string> = {};
    const attrRe = /([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
    let am: RegExpExecArray | null;
    while ((am = attrRe.exec(attrText))) {
      attrs[am[1]] = decodeXmlEntities(am[3] ?? am[4] ?? '');
    }
    const node: XmlNode = { name, attrs, children: [], text: '' };
    top().children.push(node);
    if (!selfClosing) stack.push(node);
  }
  return doc;
}

function child(node: XmlNode | undefined, name: string): XmlNode | undefined {
  return node?.children.find((c) => c.name === name);
}

function childText(node: XmlNode | undefined, name: string): string {
  const c = child(node, name);
  return c ? c.text.trim() : '';
}

function walk(node: XmlNode | undefined, ...names: string[]): XmlNode | undefined {
  let cur = node;
  for (const name of names) {
    cur = child(cur, name);
    if (!cur) return undefined;
  }
  return cur;
}

function childrenNamed(node: XmlNode | undefined, name: string): XmlNode[] {
  return node ? node.children.filter((c) => c.name === name) : [];
}

// -------------------------------------------------------------- path helpers --

function isInsideOrEqual(root: string, abs: string): boolean {
  const rel = path.relative(root, abs);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function commonAncestor(dirs: string[]): string | undefined {
  if (dirs.length === 0) return undefined;
  const resolved = dirs.map((d) => path.resolve(d));
  const parsed = resolved.map((d) => path.parse(d));
  if (new Set(parsed.map((p) => p.root.toLowerCase())).size > 1) return undefined;
  const parts = resolved.map((d) => d.split(path.sep));
  const first = parts[0];
  let len = first.length;
  for (let pi = 1; pi < parts.length; pi++) {
    let k = 0;
    const other = parts[pi];
    const max = Math.min(len, other.length);
    while (k < max && first[k].toLowerCase() === other[k].toLowerCase()) k++;
    len = k;
  }
  if (len === 0) return undefined;
  const joined = first.slice(0, len).join(path.sep);
  return joined === '' ? path.parse(resolved[0]).root : joined;
}

function sanitizeProjectName(raw: string, fallback: string): string {
  const s = raw.trim().replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, ' ').slice(0, 80).trim();
  return s || fallback;
}

function sanitizeFileStem(raw: string, fallback: string): string {
  const s = raw.trim().replace(/[^A-Za-z0-9_.-]+/g, '_').replace(/^[._]+|[._]+$/g, '');
  return s || fallback;
}

function extOf(p: string): string {
  return path.extname(p).toLowerCase();
}

// ------------------------------------------------------------ import options --

export interface UvprojxImportOptions {
  /** Directory holding the template tree (resources/templates). */
  templatesDir: string;
  defaultMode?: DownloadMode;
  /** Regenerate even when the target .mkproj already exists. */
  force?: boolean;
}

export interface UvprojxImportResult {
  state: ProjectState;
  /** Absolute path of the generated (or reused) .mkproj. */
  mkprojPath: string;
  /** Directory treated as the project root (dirname of the .mkproj). */
  projectRoot: string;
  /** Human-readable import notes / substitutions / skipped items. */
  notes: string[];
  /** True when an existing generated .mkproj was opened instead of regenerating. */
  reusedExisting: boolean;
}

interface RawInclude {
  raw: string;
  abs: string;
  exists: boolean;
}

interface RawFile {
  group: string;
  raw: string;
  abs: string;
  exists: boolean;
  ext: string;
  /** Classified later, once file contents can be read. */
  kind: 'source' | 'startup-gnu' | 'startup-arm' | 'corecm3' | 'header' | 'ignored';
}

const GCC_C_FLAGS = ['-std=gnu11', '-O2', '-g3', '-Wall', '-ffunction-sections', '-fdata-sections', '-fno-common'];
const GCC_LD_FLAGS = ['-Wl,--gc-sections', '-Wl,--print-memory-usage', '-Wl,--no-warn-rwx-segments', '-specs=nano.specs'];

const COMPAT_DIR = '.minikeil';
const STARTUP_NAME = 'startup_stm32f10x_md.s';
const CORE_CM3_NAME = 'core_cm3.c';
const SYSTEM_NAME = 'system_stm32f10x.c';

async function exists(p: string): Promise<boolean> {
  try {
    await fs.stat(p);
    return true;
  } catch {
    return false;
  }
}

async function readTextSafe(p: string): Promise<string | null> {
  try {
    return await fs.readFile(p, 'utf8');
  } catch {
    return null;
  }
}

function replaceRegionLength(ld: string, region: 'FLASH' | 'RAM', lengthKb: number): string {
  // Lines look like: "FLASH (rx)      : ORIGIN = 0x08000000, LENGTH = 64K"
  const re = new RegExp(`(${region}\\s*\\([^)]*\\)\\s*:\\s*ORIGIN\\s*=\\s*0x[0-9a-fA-F]+\\s*,\\s*LENGTH\\s*=\\s*)\\d+\\s*K`, 'g');
  return ld.replace(re, `$1${lengthKb}K`);
}

function replaceStackTop(ld: string, stackTop: number): string {
  const hex = `0x${stackTop.toString(16).toUpperCase().padStart(8, '0')}`;
  return ld.replace(/(_estack\s*=\s*)0x[0-9a-fA-F]+(\s*;)/g, `$1${hex}$2`);
}

function parseKeilMemRegion(node: XmlNode | undefined): MemoryRegion | undefined {
  if (!node) return undefined;
  const origin = Number(childText(node, 'StartAddress'));
  const size = Number(childText(node, 'Size'));
  if (!Number.isInteger(origin) || !Number.isInteger(size) || origin < 0 || size <= 0) return undefined;
  return { origin, size };
}

// ------------------------------------------------------------------ importer --

export async function importUvprojxProject(uvprojxPath: string, opts: UvprojxImportOptions): Promise<UvprojxImportResult> {
  const fileAbs = path.resolve(uvprojxPath);
  const ext = extOf(fileAbs);
  if (ext !== '.uvprojx' && ext !== '.uvproj') {
    throw new Error(`不是 Keil 工程文件（需要 .uvprojx 或 .uvproj）：${fileAbs}`);
  }
  const notes: string[] = [];
  let xmlText: string;
  try {
    xmlText = await fs.readFile(fileAbs, 'utf8');
  } catch (err) {
    throw new Error(`无法读取 Keil 工程文件：${fileAbs}（${err instanceof Error ? err.message : String(err)}）`);
  }
  const doc = parseXml(xmlText);
  const projectNode = doc.children.find((c) => c.name === 'Project') ?? child(doc, 'Project');
  if (!projectNode) throw new Error(`不是有效的 Keil 工程 XML（缺少 <Project>）：${fileAbs}`);

  const targets = childrenNamed(walk(projectNode, 'Targets'), 'Target');
  if (targets.length === 0) throw new Error('Keil 工程中没有找到 <Target>（可能不是 uVision 工程文件）');
  const target = targets[0];
  if (targets.length > 1) {
    const names = targets.map((t) => childText(t, 'TargetName') || '?').join('、');
    notes.push(`Keil 工程包含 ${targets.length} 个 Target（${names}），已使用第一个：${childText(target, 'TargetName') || '(未命名)'}`);
  }

  // ---- target identity / device ------------------------------------------
  const uvDir = path.dirname(fileAbs);
  const targetName = sanitizeProjectName(childText(target, 'TargetName') || path.basename(fileAbs, ext), 'KeilProject');
  const common = walk(target, 'TargetOption', 'TargetCommonOption');
  const deviceText = childText(common, 'Device');
  const device = getDevice(deviceText);
  if (!device) throw new Error(`无法识别 Keil 工程中的器件：${deviceText || '(空)'}。当前器件库支持 STM32F103 系列。`);
  if (device.density !== 'medium') {
    throw new Error(
      `当前仅支持中容量 STM32F103 工程（C8/CB/R8/RB/V8/VB/T8/TB，器件库识别为 ${device.id}），` +
        `Keil 工程器件为 ${deviceText}。高/低容量型号的 GCC 启动文件尚未内置。`
    );
  }
  if (deviceText.toUpperCase() !== device.id) {
    notes.push(`Keil 器件 "${deviceText}" 已映射到器件库型号 ${device.id}（Flash ${device.flashKb}K / RAM ${device.ramKb}K）。`);
  }
  const cpuText = childText(common, 'Cpu');
  // Keil Target memory layout: <OnChipMemories><IROM>/<IRAM> StartAddress/Size.
  const memNode = walk(target, 'TargetOption', 'TargetArmAds', 'ArmAdsMisc', 'OnChipMemories');
  const keilIrom = parseKeilMemRegion(child(memNode, 'IROM'));
  const keilIram = parseKeilMemRegion(child(memNode, 'IRAM'));
  const defaultLayout = defaultMemoryLayout(device);
  let memory: MemoryLayout = defaultLayout;
  if (keilIrom || keilIram) {
    const candidate: MemoryLayout = { flash: keilIrom ?? defaultLayout.flash, ram: keilIram ?? defaultLayout.ram };
    const memProblems = validateMemoryLayout(candidate, device);
    if (memProblems.length === 0) {
      memory = candidate;
      if (!isDefaultMemoryLayout(candidate, device)) {
        notes.push(
          `已继承 Keil 内存布局：IROM ${formatHex32(candidate.flash.origin)} / ${formatKb(candidate.flash.size)} KiB，` +
            `IRAM ${formatHex32(candidate.ram.origin)} / ${formatKb(candidate.ram.size)} KiB。`
        );
        const vtor = vtorWarning(candidate, device);
        if (vtor) notes.push(vtor);
      }
    } else {
      notes.push(`Keil Target 的 IROM/IRAM 布局不可用（${memProblems.join('；')}），已按器件 ${device.id} 的默认容量生成链接脚本。`);
    }
  } else {
    const irom = /IROM\s*\(\s*0x[0-9a-fA-F]+\s*-\s*0x([0-9a-fA-F]+)\s*\)/.exec(cpuText);
    if (irom) {
      const end = parseInt(irom[1], 16);
      const sizeKb = Math.round((end + 1 - 0x08000000) / 1024);
      if (sizeKb > 0 && sizeKb !== device.flashKb) {
        notes.push(`Keil Target 的 IROM 配置为 ${sizeKb} KB，与器件 ${device.id} 的 ${device.flashKb} KB 不一致；已按器件库容量生成链接脚本。`);
      }
    }
  }

  const armAds = walk(target, 'TargetOption', 'TargetArmAds');
  const cads = child(armAds, 'Cads');
  const ldads = child(armAds, 'LDads');
  const ctrl = child(cads, 'VariousControls');
  const miscControls = childText(ctrl, 'MiscControls');
  const undefineText = childText(ctrl, 'Undefine');
  const definesText = childText(ctrl, 'Define');
  const includeText = childText(ctrl, 'IncludePath');
  const scatterFile = childText(ldads, 'ScatterFile');
  const useUlib = childText(child(armAds, 'ArmAdsMisc'), 'useUlib') === '1';

  if (miscControls) notes.push(`已忽略 Keil C 编译器附加选项（MiscControls，仅适用于 ARMCC）：${miscControls}`);
  if (undefineText) notes.push(`已忽略 Keil 的 Undefine 列表：${undefineText}`);
  if (useUlib) notes.push('Keil 工程启用了 MicroLIB；MiniKeil 使用 newlib-nano，printf 等需要自行重定向 _write。');
  if (scatterFile) notes.push(`已忽略 Keil 分散加载文件（${scatterFile}），已按 ${device.id} 的 Flash/RAM 容量生成 GNU 链接脚本。`);

  // ---- defines ------------------------------------------------------------
  const defines: string[] = [];
  for (const token of definesText.split(/[,;\s]+/)) {
    const d = token.trim();
    if (d && !defines.includes(d)) defines.push(d);
  }

  // ---- includes -----------------------------------------------------------
  const rawIncludes: RawInclude[] = [];
  for (const piece of includeText.split(/[;\r\n]+/)) {
    const raw = piece.trim();
    if (!raw) continue;
    const abs = path.resolve(uvDir, raw.replace(/\\/g, '/'));
    const ok = await exists(abs);
    if (!ok) notes.push(`包含路径不存在，已跳过：${raw}`);
    rawIncludes.push({ raw, abs, exists: ok });
  }

  // ---- groups / files (pass 1: collect and classify by extension) ---------
  const rawGroups: { name: string; files: RawFile[] }[] = [];
  for (const groupNode of childrenNamed(walk(target, 'Groups'), 'Group')) {
    const groupName = sanitizeProjectName(childText(groupNode, 'GroupName') || '', 'Sources');
    const files: RawFile[] = [];
    for (const fileNode of childrenNamed(walk(groupNode, 'Files'), 'File')) {
      const rawPath = childText(fileNode, 'FilePath');
      const fileName = childText(fileNode, 'FileName');
      const raw = rawPath || fileName;
      if (!raw) continue;
      const abs = path.resolve(uvDir, raw.replace(/\\/g, '/'));
      const fileExt = extOf(raw.replace(/\\/g, '/')) || extOf(fileName);
      const ok = await exists(abs);
      files.push({ group: groupName, raw, abs, exists: ok, ext: fileExt, kind: 'ignored' });
    }
    if (files.length > 0) rawGroups.push({ name: groupName, files });
  }

  const classify = async (f: RawFile): Promise<void> => {
    if (!f.exists) {
      const extNow = f.ext;
      if (['.c', '.cc', '.cpp', '.cxx', '.s', '.asm'].includes(extNow)) {
        notes.push(`文件不存在，已跳过：${f.raw}`);
      } else if (['.lib', '.a', '.o', '.obj'].includes(extNow)) {
        notes.push(`文件不存在，已跳过：${f.raw}`);
      }
      return;
    }
    const isDir = (await fs.stat(f.abs)).isDirectory();
    if (isDir) {
      notes.push(`目录不是源文件，已跳过：${f.raw}`);
      return;
    }
    const base = path.basename(f.abs).toLowerCase();
    switch (f.ext) {
      case '.c':
      case '.cc':
      case '.cpp':
      case '.cxx':
        f.kind = base === CORE_CM3_NAME ? 'corecm3' : 'source';
        return;
      case '.h':
      case '.hpp':
      case '.inc':
        f.kind = 'header'; // listed in Keil groups but never compiled
        return;
      case '.s':
      case '.asm': {
        const text = await readTextSafe(f.abs);
        if (text && /^\s*\.syntax\s+unified/im.test(text)) {
          f.kind = 'startup-gnu';
        } else if (/^\s*(AREA|EXPORT|IMPORT|PRESERVE8|THUMB)\b/m.test(text ?? '') || /^startup/i.test(path.basename(f.abs))) {
          f.kind = 'startup-arm';
        } else {
          f.kind = 'source';
        }
        return;
      }
      case '.lib':
      case '.a':
        f.kind = 'ignored';
        notes.push(`已跳过 ARM 静态库（GCC 无法链接）：${f.raw}`);
        return;
      case '.o':
      case '.obj':
        f.kind = 'ignored';
        notes.push(`已跳过 Keil 目标文件：${f.raw}`);
        return;
      default:
        f.kind = 'ignored';
        return;
    }
  };

  for (const g of rawGroups) {
    for (const f of g.files) await classify(f);
  }

  const sourceItems = rawGroups.flatMap((g) => g.files).filter((f) => f.kind !== 'header' && f.kind !== 'ignored');
  if (sourceItems.length === 0) {
    throw new Error('Keil 工程中没有可编译的 C/汇编源文件（请确认 Target 的 Groups 中列出了 .c/.s 文件）。');
  }

  // ---- project root -------------------------------------------------------
  // The root is the deepest directory containing the uvprojx and every source
  // file, so all paths fit the editor's "inside project directory" rule.
  const candidateDirs = [uvDir, ...sourceItems.filter((f) => f.exists).map((f) => path.dirname(f.abs))];
  let root = commonAncestor(candidateDirs) ?? uvDir;
  if (root === path.parse(root).root) root = uvDir;

  // ---- compat template assets --------------------------------------------
  const tplRoot = path.join(opts.templatesDir, 'stm32f103-stdperiph');
  const tplStartup = path.join(tplRoot, 'Core', 'Startup', STARTUP_NAME);
  const tplCore = path.join(tplRoot, 'Libraries', 'CMSIS', 'CM3', 'CoreSupport', CORE_CM3_NAME);
  const tplSystem = path.join(tplRoot, 'Core', 'Src', SYSTEM_NAME);
  const tplLdFlash = path.join(tplRoot, 'STM32F103C8_FLASH.ld');
  const tplLdSram = path.join(tplRoot, 'STM32F103C8_SRAM.ld');
  for (const p of [tplStartup, tplCore, tplSystem, tplLdFlash, tplLdSram]) {
    if (!(await exists(p))) throw new Error(`内置兼容模板文件缺失：${p}`);
  }
  const flashPatched = patchLinkerScriptText(await fs.readFile(tplLdFlash, 'utf8'), memory);
  if (!flashPatched.ok || flashPatched.text === undefined) {
    throw new Error(`生成 Flash 链接脚本失败：${flashPatched.error ?? '未知错误'}`);
  }
  const flashLdText = flashPatched.text;
  // SRAM mode always uses the chip's default RAM layout (not the Flash-mode IRAM setting).
  const sramLdText = replaceStackTop(
    replaceRegionLength(await fs.readFile(tplLdSram, 'utf8'), 'RAM', device.ramKb),
    device.ramBase + device.ramKb * 1024
  );

  const compatDir = path.join(root, COMPAT_DIR);
  const flashLdName = `${device.id}_FLASH.ld`;
  const sramLdName = `${device.id}_SRAM.ld`;

  // ---- reconcile files against root, substitute Keil-specific pieces ------
  const compatRel = (name: string): string => `${COMPAT_DIR}/${name}`;
  const outsideExt = async (abs: string): Promise<string> => {
    // Copy a source that lives outside the project root into .minikeil/ext/.
    const parent = sanitizeFileStem(path.basename(path.dirname(abs)), 'dir');
    const base = sanitizeFileStem(path.basename(abs), 'file');
    const rel = `${COMPAT_DIR}/ext/${parent}/${base}`;
    const dest = path.join(root, rel);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.copyFile(abs, dest);
    return rel;
  };

  const groups: { name: string; files: string[] }[] = [];
  const seenFiles = new Set<string>();
  let usedStartup = false;
  let usedStartupCompat = false;
  let usedCoreCompat = false;
  let hasSystem = false;
  let skippedCoreDuplicates = 0;
  let skippedStartupDuplicates = 0;

  for (const g of rawGroups) {
    const outFiles: string[] = [];
    for (const f of g.files) {
      if (!f.exists || f.kind === 'header' || f.kind === 'ignored') continue;
      let rel: string;
      if (f.kind === 'startup-arm') {
        if (usedStartupCompat) {
          skippedStartupDuplicates++;
          continue;
        }
        usedStartupCompat = true;
        usedStartup = true;
        rel = compatRel(STARTUP_NAME);
        notes.push(`启动文件 ${f.raw} 为 Keil/ARM 汇编语法，编译时改用内置 GCC 启动文件 ${rel}（原文件未修改）。`);
      } else if (f.kind === 'corecm3') {
        if (usedCoreCompat) {
          skippedCoreDuplicates++;
          continue;
        }
        usedCoreCompat = true;
        rel = compatRel(CORE_CM3_NAME);
        notes.push(`内核文件 ${f.raw} 已改用内置 GCC 15 兼容副本 ${rel}（修正 strex 内联汇编约束 "=&r"，原文件未修改）。`);
      } else {
        const inside = path.relative(root, f.abs);
        if (inside.startsWith('..') || path.isAbsolute(inside)) {
          rel = await outsideExt(f.abs);
          notes.push(`文件位于工程目录之外，已复制到 ${rel}：${f.raw}`);
        } else {
          rel = toPosix(inside);
        }
        if (path.basename(f.abs).toLowerCase() === SYSTEM_NAME) hasSystem = true;
        if (f.kind === 'startup-gnu') usedStartup = true;
        if (f.ext === '.cpp' || f.ext === '.cc' || f.ext === '.cxx') {
          notes.push(`工程含 C++ 源文件 ${f.raw}；链接时不自动加入 libstdc++，如用到标准 C++ 库需自行处理。`);
        }
        if ((f.ext === '.s' || f.ext === '.asm') && f.kind === 'source') {
          notes.push(`汇编文件 ${f.raw} 不是识别出的 Keil 启动文件，已按 GNU 汇编原样加入；若为 ARMCC 语法需改写。`);
        }
      }
      if (seenFiles.has(rel)) continue;
      seenFiles.add(rel);
      outFiles.push(rel);
    }
    if (outFiles.length > 0) groups.push({ name: g.name, files: outFiles });
  }
  if (skippedStartupDuplicates > 0) notes.push(`工程中还有 ${skippedStartupDuplicates} 个多余启动文件，已忽略（Keil 也只链接选中的那个）。`);
  if (skippedCoreDuplicates > 0) notes.push(`工程中还有 ${skippedCoreDuplicates} 个重复的 ${CORE_CM3_NAME}，已忽略。`);

  // Ensure a startup file is present (RTE projects often don't list it in Groups).
  if (!usedStartup) {
    usedStartupCompat = true;
    const rel = compatRel(STARTUP_NAME);
    const startupGroup = groups.find((g) => /startup/i.test(g.name)) ?? groups.find((g) => /cmsis/i.test(g.name));
    if (startupGroup) startupGroup.files.push(rel);
    else groups.push({ name: 'Startup', files: [rel] });
    notes.push(`Keil 工程没有显式列出启动文件（可能使用 RTE 组件），已自动加入内置 GCC 启动文件 ${rel}。`);
  }
  if (!hasSystem) {
    const rel = compatRel(SYSTEM_NAME);
    const sysGroup = groups.find((g) => /cmsis/i.test(g.name)) ?? groups[0];
    if (sysGroup) sysGroup.files.push(rel);
    else groups.push({ name: 'CMSIS', files: [rel] });
    notes.push(`工程未包含 ${SYSTEM_NAME}，已加入内置副本 ${rel}（SystemInit 等系统初始化）。`);
  }

  // ---- includes relative to root -----------------------------------------
  const includes: string[] = [];
  for (const inc of rawIncludes) {
    if (!inc.exists) continue;
    let entry: string;
    if (isInsideOrEqual(root, inc.abs)) {
      const rel = toPosix(path.relative(root, inc.abs));
      entry = rel || '.';
    } else {
      // Outside the project root: GCC accepts absolute include dirs, and include
      // directories are never opened through the editor's path guard.
      entry = toPosix(inc.abs);
      notes.push(`包含目录位于工程目录之外，保留为绝对路径：${inc.raw}`);
    }
    if (!includes.includes(entry)) includes.push(entry);
  }

  // ---- assemble project file ---------------------------------------------
  const rawOutName = childText(common, 'OutputName') || targetName;
  const outputName = sanitizeFileStem(rawOutName, 'firmware');
  const mkprojName = `${sanitizeFileStem(targetName, 'KeilProject')}.mkproj`;
  const mkprojPath = path.join(root, mkprojName);

  if (!opts.force && (await exists(mkprojPath))) {
    try {
      const existingState = await loadProjectFile(mkprojPath);
      existingState.notes = [
        `已存在由 Keil 工程生成的同名工程文件，已直接打开：${mkprojPath}`,
        '如需按当前 .uvprojx 重新导入，请先删除或改名这个 .mkproj 后再打开 .uvprojx。'
      ];
      return { state: existingState, mkprojPath, projectRoot: root, notes: existingState.notes, reusedExisting: true };
    } catch {
      notes.push(`已有的 ${mkprojName} 无法解析，已按 Keil 工程重新生成。`);
    }
  }

  // Write compatibility assets (only what the generated project references).
  await fs.mkdir(compatDir, { recursive: true });
  await fs.writeFile(path.join(compatDir, flashLdName), flashLdText, 'utf8');
  await fs.writeFile(path.join(compatDir, sramLdName), sramLdText, 'utf8');
  if (usedStartupCompat) await fs.copyFile(tplStartup, path.join(compatDir, STARTUP_NAME));
  if (usedCoreCompat) await fs.copyFile(tplCore, path.join(compatDir, CORE_CM3_NAME));
  if (!hasSystem) await fs.copyFile(tplSystem, path.join(compatDir, SYSTEM_NAME));
  await fs.writeFile(
    path.join(compatDir, 'import-notes.txt'),
    [
      `Imported from: ${fileAbs}`,
      `Project root: ${root}`,
      `Device: ${device.id} (Flash ${device.flashKb}K / RAM ${device.ramKb}K)`,
      `Imported at: ${new Date().toISOString()}`,
      '',
      ...notes.map((n) => `- ${n}`)
    ].join('\n') + '\n',
    'utf8'
  );

  const data: ProjectFile = {
    schemaVersion: 1,
    name: targetName,
    device: device.id,
    groups,
    includes,
    defines,
    linker: { flash: compatRel(flashLdName), sram: compatRel(sramLdName) },
    cFlags: [...GCC_C_FLAGS],
    ldFlags: [...GCC_LD_FLAGS],
    output: { name: outputName, dir: 'build' },
    download: defaultDownloadConfig(opts.defaultMode ?? 'flash'),
    memory
  };

  const state = await saveProjectFile(mkprojPath, data);
  state.notes = notes;
  return { state, mkprojPath, projectRoot: root, notes, reusedExisting: false };
}
