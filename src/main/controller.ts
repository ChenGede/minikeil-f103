import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { BrowserWindow, OpenDialogOptions } from 'electron';
import { dialog, shell } from 'electron';
import type {
  AppEvent,
  AppInfo,
  BuildSummary,
  CSymbol,
  DownloadMode,
  DownloadResult,
  ErrCode,
  ImageInfo,
  LintResult,
  LlmChatRequest,
  LlmChatResponse,
  LlmConfig,
  LlmConfigPatch,
  LlmPublicConfig,
  LlmTestResult,
  PinGenResult,
  PinSetting,
  ProbeInfo,
  ProjectFile,
  ProjectManifest,
  ProjectState,
  ProjectTemplate,
  Settings,
  ToolchainInfo
} from '../shared/types';
import { detectToolchain, locateToolchainPaths, resolveExecutables, type ResolvedExecutables } from './core/toolchainLocator';
import { getDevice, listDevices } from './core/deviceDb';
import {
  importCubeProject,
  loadProjectFile,
  resolveInside,
  saveProjectFile,
  toPosix
} from './core/projectStore';
import { importUvprojxProject } from './core/uvprojxImport';
import { applyMemoryLayoutToLinkerScript } from './core/memoryLayout';
import { defaultMemoryLayout, formatHex32, formatKb, validateMemoryLayout, vtorWarning } from '../shared/memoryLayout';
import { collectProjectSymbols } from './core/cSymbols';
import {
  buildPinConfig,
  normalizePinSettings,
  PIN_CONFIG_GROUP,
  PIN_CONFIG_SOURCE_REL,
  usesStdPeriphLibrary
} from './core/pinConfig';
import {
  DEFAULT_LLM_CONFIG,
  normalizeLlmConfig,
  toPublicLlmConfig,
  validateLlmBaseConfig,
  validateLlmForChat
} from './core/llmConfig';
import { LlmError, streamChatCompletion } from './core/llmClient';
import { buildChatMessages } from './core/llmPrompt';
import { Mutex } from './core/mutex';
import { buildAll } from './build/buildAll';
import { syntaxLint } from './build/syntaxLint';
import { checkFreshness, readManifest } from './build/manifest';
import { inspectImage } from './build/artifacts';
import { checkFlashImage } from './download/imageCheck';
import { downloadFlash } from './download/flashPlugin';
import { downloadSram } from './download/sramPlugin';
import { explainOcdFailure, probeTarget } from './probe/openocd';

export interface ControllerPaths {
  userData: string;
  templatesDir: string;
  samplesDir: string;
  roots: string[];
}

interface ConfigFile extends Settings {}

const DEFAULT_SETTINGS: Settings = { defaultMode: 'flash', recentProjects: [] };

export class AppController {
  private win: BrowserWindow | null = null;
  private settings: Settings = { ...DEFAULT_SETTINGS };
  private llm: LlmConfig = { ...DEFAULT_LLM_CONFIG };
  private llmAbort: AbortController | null = null;
  private project: ProjectState | null = null;
  private buildAbort: AbortController | null = null;
  private downloadAbort: AbortController | null = null;
  private lintAbort: AbortController | null = null;
  private symbolCache: { key: string; symbols: CSymbol[] } | null = null;
  private building = false;
  private downloading = false;
  private probeLock = new Mutex();
  private toolchain: ToolchainInfo = { ok: false, problems: [] };
  private ready = false;

  constructor(private paths: ControllerPaths) {}

  attachWindow(win: BrowserWindow): void {
    this.win = win;
  }

  private send(evt: AppEvent): void {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send('app:event', evt);
  }

  private output(channel: 'build' | 'download', line: string): void {
    this.send({ type: 'output', channel, line });
  }

  async init(): Promise<void> {
    await this.loadSettings();
    await this.refreshToolchain();
    this.ready = true;
  }

  // ------------------------------------------------------------------ config --
  private configPath(): string {
    return path.join(this.paths.userData, 'config.json');
  }

  private async loadSettings(): Promise<void> {
    try {
      const raw = JSON.parse(await fs.readFile(this.configPath(), 'utf8')) as Partial<Settings> & { llm?: Partial<LlmConfig> };
      this.settings = { ...DEFAULT_SETTINGS, ...raw, recentProjects: Array.isArray(raw.recentProjects) ? raw.recentProjects.filter((p) => typeof p === 'string') : [] };
      this.llm = normalizeLlmConfig(raw.llm, DEFAULT_LLM_CONFIG);
    } catch {
      this.settings = { ...DEFAULT_SETTINGS, recentProjects: [] };
      this.llm = { ...DEFAULT_LLM_CONFIG };
    }
  }

  private async persistSettings(): Promise<void> {
    try {
      await fs.mkdir(this.paths.userData, { recursive: true });
      await fs.writeFile(this.configPath(), JSON.stringify({ ...this.settings, llm: this.llm }, null, 2), 'utf8');
    } catch {
      /* non-fatal */
    }
  }

  private override(): { gccBinDir?: string; openocdExe?: string; openocdScriptsDir?: string } {
    return {
      gccBinDir: this.settings.gccBinDir,
      openocdExe: this.settings.openocdExe,
      openocdScriptsDir: this.settings.openocdScriptsDir
    };
  }

  async refreshToolchain(): Promise<ToolchainInfo> {
    this.toolchain = await detectToolchain({ roots: this.paths.roots, override: this.override() });
    return this.toolchain;
  }

  async appInfo(): Promise<AppInfo> {
    return {
      version: '0.1.0',
      toolchain: this.toolchain,
      settings: this.settings,
      workspace: this.paths.roots[0] ?? '',
      hasDemo: true
    };
  }

  async updateSettings(patch: Partial<Settings>): Promise<Settings> {
    this.settings = {
      ...this.settings,
      ...patch,
      recentProjects: patch.recentProjects ?? this.settings.recentProjects
    };
    await this.persistSettings();
    await this.refreshToolchain();
    return this.settings;
  }

  private exe(): ResolvedExecutables {
    const located = locateToolchainPaths({ roots: this.paths.roots, override: this.override() });
    return resolveExecutables(located);
  }

  private addRecent(filePath: string): void {
    const list = [filePath, ...this.settings.recentProjects.filter((p) => p !== filePath)].slice(0, 10);
    this.settings = { ...this.settings, recentProjects: list };
    void this.persistSettings();
  }

  // ----------------------------------------------------------------- project --
  private setProject(state: ProjectState | null): void {
    this.project = state;
    this.symbolCache = null;
    this.lintAbort?.abort();
    if (state) this.addRecent(state.filePath);
    if (state) this.send({ type: 'project-changed', state });
    else if (this.win) this.send({ type: 'project-changed', state: null as unknown as ProjectState });
  }

  getProject(): ProjectState | null {
    return this.project;
  }

  private requireProject(): ProjectState {
    if (!this.project) throw new Error('尚未打开工程');
    return this.project;
  }

  async newProject(opts: { name: string; dir: string; device: string; template?: ProjectTemplate }): Promise<ProjectState> {
    const name = opts.name.trim().replace(/[\\/:*?"<>|]/g, '_');
    if (!name) throw new Error('工程名不能为空');
    const device = getDevice(opts.device);
    if (!device) throw new Error(`不支持的芯片型号：${opts.device}`);
    if (!['STM32F103C8', 'STM32F103CB'].includes(device.id)) {
      throw new Error('新建工程模板目前仅支持 STM32F103C8（64K Flash）与 STM32F103CB（128K Flash）');
    }

    const dir = path.join(path.resolve(opts.dir), name);
    try {
      const entries = await fs.readdir(dir);
      if (entries.length > 0) throw new Error(`目录已存在且非空：${dir}`);
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('目录已存在')) throw err;
      // ENOENT is fine: we create it below
    }
    await fs.mkdir(dir, { recursive: true });

    const tplName = opts.template === 'stdperiph' ? 'stm32f103-stdperiph' : 'stm32f103-min';
    const tplRoot = path.join(this.paths.templatesDir, tplName);
    // Copy every template entry except the project-file template, which is rendered below.
    for (const item of await fs.readdir(tplRoot)) {
      if (item === 'project.mkproj.tpl') continue;
      await fs.cp(path.join(tplRoot, item), path.join(dir, item), { recursive: true });
    }

    const tpl = await fs.readFile(path.join(tplRoot, 'project.mkproj.tpl'), 'utf8');
    const projectText = tpl.replace(/\{\{NAME\}\}/g, name).replace(/\{\{DEVICE\}\}/g, device.id);
    const data = JSON.parse(projectText) as ProjectFile;
    data.download.mode = this.settings.defaultMode;
    data.output.name = name.replace(/[^A-Za-z0-9_]/g, '_').toLowerCase() || 'firmware';
    // Record the chip default layout in .mkproj and apply it to the Flash linker
    // script (C8: 64K, CB: 128K, RAM 20K; _estack follows automatically).
    data.memory = defaultMemoryLayout(device);
    const applied = await applyMemoryLayoutToLinkerScript(dir, data, data.memory);
    if (!applied.ok) throw new Error(`写入 Flash 链接脚本失败：${applied.error ?? '未知错误'}`);
    const filePath = path.join(dir, `${name}.mkproj`);
    const state = await saveProjectFile(filePath, data);
    this.setProject(state);
    return state;
  }

  async openProject(filePath?: string): Promise<ProjectState | null> {
    let target = filePath;
    if (!target) {
      const options: OpenDialogOptions = {
        title: '打开工程',
        filters: [{ name: 'MiniKeil / Keil 工程 (*.mkproj, *.uvprojx, *.uvproj)', extensions: ['mkproj', 'uvprojx', 'uvproj'] }],
        properties: ['openFile']
      };
      const res = this.win ? await dialog.showOpenDialog(this.win, options) : await dialog.showOpenDialog(options);
      if (res.canceled || res.filePaths.length === 0) return null;
      target = res.filePaths[0];
    }
    let state: ProjectState;
    if (/\.(uvprojx|uvproj)$/i.test(target)) {
      // Keil uVision project: convert to a neighbouring .mkproj without touching
      // the original Keil files, then treat it like any other MiniKeil project.
      const imported = await importUvprojxProject(target, {
        templatesDir: this.paths.templatesDir,
        defaultMode: this.settings.defaultMode
      });
      state = imported.state;
    } else {
      state = await loadProjectFile(target);
    }
    await this.validateProjectFiles(state);
    this.setProject(state);
    return state;
  }

  /** Flag missing source files / linker scripts referenced by a project state. */
  private async validateProjectFiles(state: ProjectState): Promise<void> {
    const problems = [...state.problems];
    for (const rel of [...state.data.groups.flatMap((g) => g.files), state.data.linker.flash, state.data.linker.sram ?? '']) {
      if (!rel) continue;
      try {
        await fs.access(path.resolve(state.dir, rel));
      } catch {
        problems.push(`缺少文件：${rel}`);
      }
    }
    state.valid = problems.length === 0;
    state.problems = problems;
  }

  async openDemo(): Promise<ProjectState> {
    const demoDir = path.join(this.paths.userData, 'demo', 'stm32-pc13');
    const marker = path.join(demoDir, 'stm32-pc13.mkproj');
    let needsCopy = true;
    try {
      await fs.access(marker);
      needsCopy = false;
    } catch {
      /* copy fresh */
    }
    if (needsCopy) {
      await fs.rm(demoDir, { recursive: true, force: true });
      await fs.cp(path.join(this.paths.samplesDir, 'stm32-pc13'), demoDir, { recursive: true });
    } else {
      // refresh generated build products copy state only if sources are missing
      try {
        await fs.access(path.join(demoDir, 'Core', 'Src', 'main.c'));
      } catch {
        await fs.rm(demoDir, { recursive: true, force: true });
        await fs.cp(path.join(this.paths.samplesDir, 'stm32-pc13'), demoDir, { recursive: true });
      }
    }
    return (await this.openProject(marker))!;
  }

  async importCube(): Promise<ProjectState | null> {
    const options: OpenDialogOptions = { title: '选择 STM32Cube 风格工程目录', properties: ['openDirectory'] };
    const res = this.win ? await dialog.showOpenDialog(this.win, options) : await dialog.showOpenDialog(options);
    if (res.canceled || res.filePaths.length === 0) return null;
    const dir = res.filePaths[0];
    const data = await importCubeProject(dir, { defaultMode: this.settings.defaultMode });
    data.download.mode = this.settings.defaultMode;
    const base = path.basename(dir).replace(/[\\/:*?"<>|]/g, '_') || 'imported';
    const filePath = path.join(dir, `${base}.mkproj`);
    const state = await saveProjectFile(filePath, data);
    this.setProject(state);
    return state;
  }

  async saveProject(data: ProjectFile): Promise<ProjectState> {
    const cur = this.requireProject();
    data.download.mode = data.download.mode === 'sram' ? 'sram' : 'flash';
    const device = getDevice(data.device);
    if (!device) throw new Error(`未知芯片型号：${data.device}`);
    if (data.memory) {
      const problems = validateMemoryLayout(data.memory, device);
      if (problems.length) throw new Error(`内存布局无效：${problems.join('；')}`);
      // Flash mode layout lives in the project's Flash linker script (MEMORY + _estack).
      const applied = await applyMemoryLayoutToLinkerScript(cur.dir, data, data.memory);
      if (!applied.ok) throw new Error(`更新链接脚本失败：${applied.error ?? '未知错误'}`);
    }
    const state = await saveProjectFile(cur.filePath, data);
    const problems = [...state.problems];
    state.valid = problems.length === 0;
    state.problems = problems;
    this.project = state;
    this.symbolCache = null;
    this.send({ type: 'project-changed', state });
    return state;
  }

  async addFiles(): Promise<ProjectState> {
    const cur = this.requireProject();
    const options: OpenDialogOptions = {
      title: '添加源文件',
      defaultPath: cur.dir,
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'C/汇编源文件', extensions: ['c', 'cpp', 'cc', 's', 'S'] }]
    };
    const res = this.win ? await dialog.showOpenDialog(this.win, options) : await dialog.showOpenDialog(options);
    if (res.canceled || res.filePaths.length === 0) return cur;
    const data: ProjectFile = JSON.parse(JSON.stringify(cur.data));
    for (const abs of res.filePaths) {
      const rel = toPosix(path.relative(cur.dir, abs));
      if (rel.startsWith('..') || path.isAbsolute(rel)) {
        throw new Error(`只能添加工程目录内的文件：${abs}`);
      }
      if (data.groups.some((g) => g.files.includes(rel))) continue;
      const groupName = toPosix(path.dirname(rel)) || 'Source';
      const group = data.groups.find((g) => g.name === groupName);
      if (group) group.files.push(rel);
      else data.groups.push({ name: groupName, files: [rel] });
    }
    return this.saveProject(data);
  }

  async removeFile(rel: string): Promise<ProjectState> {
    const cur = this.requireProject();
    const data: ProjectFile = JSON.parse(JSON.stringify(cur.data));
    for (const g of data.groups) g.files = g.files.filter((f) => f !== rel);
    data.groups = data.groups.filter((g) => g.files.length > 0);
    return this.saveProject(data);
  }

  async readFile(rel: string): Promise<string> {
    const cur = this.requireProject();
    return fs.readFile(resolveInside(cur.dir, rel), 'utf8');
  }

  async writeFile(rel: string, content: string): Promise<void> {
    const cur = this.requireProject();
    await fs.writeFile(resolveInside(cur.dir, rel), content, 'utf8');
    if (/\.(h|hh|hpp)$/i.test(rel)) this.symbolCache = null;
  }

  // ----------------------------------------------------- graphical pinout --
  /** Persist the graphical pin configuration into the project file. */
  async updatePinout(pins: Record<string, PinSetting>): Promise<ProjectState> {
    const cur = this.requireProject();
    const data: ProjectFile = JSON.parse(JSON.stringify(cur.data));
    const normalized = normalizePinSettings(pins);
    if (Object.keys(normalized).length > 0) data.pinout = { pins: normalized };
    else delete data.pinout;
    return this.saveProject(data);
  }

  /**
   * Generate pin_config.h/.c from the pin configuration.
   * With dryRun the files are only returned (for the preview pane) and nothing is written.
   */
  async generatePinConfig(pins: Record<string, PinSetting>, dryRun = false): Promise<PinGenResult> {
    const cur = this.requireProject();
    const normalized = normalizePinSettings(pins);
    const result = buildPinConfig(cur.data.device, normalized, { stdPeriph: usesStdPeriphLibrary(cur.data) });
    if (!result.ok) return { ok: false, files: [], warnings: result.warnings, error: result.error };
    if (dryRun) return { ok: true, files: result.files, warnings: result.warnings };

    for (const file of result.files) {
      const abs = resolveInside(cur.dir, file.rel);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, file.content, 'utf8');
    }
    const data: ProjectFile = JSON.parse(JSON.stringify(cur.data));
    if (Object.keys(normalized).length > 0) data.pinout = { pins: normalized };
    else delete data.pinout;
    if (!data.includes.includes('Core/Inc')) data.includes.push('Core/Inc');
    for (const g of data.groups) g.files = g.files.filter((f) => f !== PIN_CONFIG_SOURCE_REL);
    data.groups = data.groups.filter((g) => g.files.length > 0);
    const group = data.groups.find((g) => g.name === PIN_CONFIG_GROUP);
    if (group) {
      if (!group.files.includes(PIN_CONFIG_SOURCE_REL)) group.files.push(PIN_CONFIG_SOURCE_REL);
    } else {
      data.groups.push({ name: PIN_CONFIG_GROUP, files: [PIN_CONFIG_SOURCE_REL] });
    }
    const state = await this.saveProject(data);
    return { ok: true, files: result.files, warnings: result.warnings, state };
  }

  // ------------------------------------------------------- AI assistant (LLM) --
  /** Current LLM settings with the API key masked. */
  llmConfig(): LlmPublicConfig {
    return toPublicLlmConfig(this.llm);
  }

  /** Persist LLM settings; a non-empty apiKey replaces the stored key, clearApiKey removes it. */
  async updateLlmConfig(patch: LlmConfigPatch): Promise<LlmPublicConfig> {
    const p = patch ?? {};
    const apiKey = p.clearApiKey ? '' : typeof p.apiKey === 'string' && p.apiKey.trim() ? p.apiKey : this.llm.apiKey;
    const next = normalizeLlmConfig({ ...p, apiKey }, this.llm);
    const problem = validateLlmBaseConfig(next);
    if (problem) throw new Error(problem);
    this.llm = next;
    await this.persistSettings();
    return toPublicLlmConfig(this.llm);
  }

  /** Send a tiny prompt to verify URL / API key / model. */
  async testLlm(override?: LlmConfigPatch): Promise<LlmTestResult> {
    const started = Date.now();
    const o = override ?? {};
    const apiKey = o.clearApiKey ? '' : typeof o.apiKey === 'string' && o.apiKey.trim() ? o.apiKey : this.llm.apiKey;
    const draft = normalizeLlmConfig({ ...o, apiKey }, this.llm);
    const problem = validateLlmForChat(draft);
    if (problem) return { ok: false, error: problem, errorCode: 'E_LLM_NOT_CONFIGURED', latencyMs: 0 };
    try {
      const res = await streamChatCompletion({
        baseUrl: draft.baseUrl,
        apiKey: draft.apiKey,
        model: draft.model,
        messages: [{ role: 'user', content: '请只回复两个字母：ok' }],
        maxTokens: 16,
        timeoutMs: 20_000
      });
      return { ok: true, reply: (res.content ?? '').trim().slice(0, 200), latencyMs: Date.now() - started, model: draft.model };
    } catch (err) {
      const code = err instanceof LlmError ? err.code : 'E_LLM_NETWORK';
      const error = err instanceof Error ? err.message : String(err);
      return { ok: false, error, errorCode: code, latencyMs: Date.now() - started, model: draft.model };
    }
  }

  /**
   * Stream a chat completion: answer chunks are pushed to the renderer as `llm-delta`
   * events (id = request id) and the final text is returned when the stream ends.
   */
  async llmChat(req: LlmChatRequest): Promise<LlmChatResponse> {
    const started = Date.now();
    const id = typeof req?.id === 'string' && req.id ? req.id : `llm-${started}`;
    const fail = (errorCode: LlmError['code'], error: string): LlmChatResponse => ({
      id,
      ok: false,
      error,
      errorCode,
      durationMs: Date.now() - started
    });
    const history = Array.isArray(req?.messages) ? req.messages : [];
    if (!history.some((m) => m && m.role === 'user' && typeof m.content === 'string' && m.content.trim())) {
      return fail('E_LLM_NOT_CONFIGURED', '消息内容为空');
    }
    const problem = validateLlmForChat(this.llm);
    if (problem) return fail('E_LLM_NOT_CONFIGURED', problem);

    this.llmAbort?.abort();
    const ac = new AbortController();
    this.llmAbort = ac;
    try {
      const messages = buildChatMessages({ history, context: req.context });
      const result = await streamChatCompletion({
        baseUrl: this.llm.baseUrl,
        apiKey: this.llm.apiKey,
        model: this.llm.model,
        messages,
        temperature: this.llm.temperature,
        maxTokens: this.llm.maxTokens,
        signal: ac.signal,
        onDelta: (text) => this.send({ type: 'llm-delta', id, text })
      });
      return { id, ok: true, content: result.content, durationMs: Date.now() - started };
    } catch (err) {
      const code = err instanceof LlmError ? err.code : 'E_LLM_NETWORK';
      const error = err instanceof Error ? err.message : String(err);
      return fail(code, error);
    } finally {
      if (this.llmAbort === ac) this.llmAbort = null;
    }
  }

  cancelLlm(): void {
    this.llmAbort?.abort();
  }

  // ------------------------------------------------------------ editor aid --
  /** Real-time syntax check of an editor buffer with the project's GCC flags. */
  async checkSyntax(rel: string, content: string): Promise<LintResult> {
    const cur = this.project;
    if (!cur) return { diagnostics: [], cancelled: false, durationMs: 0 };
    const device = getDevice(cur.data.device);
    if (!device) return { diagnostics: [], cancelled: false, durationMs: 0 };
    let exe: ResolvedExecutables;
    try {
      exe = this.exe();
    } catch {
      return { diagnostics: [], cancelled: false, durationMs: 0 };
    }
    this.lintAbort?.abort();
    const ac = new AbortController();
    this.lintAbort = ac;
    try {
      return await syntaxLint({
        projectDir: cur.dir,
        project: cur.data,
        device,
        mode: cur.data.download.mode,
        gcc: exe.gcc,
        rel,
        content,
        signal: ac.signal
      });
    } finally {
      if (this.lintAbort === ac) this.lintAbort = null;
    }
  }

  /** Header-derived completion symbols for the current project (cached until the project/headers change). */
  async cSymbols(): Promise<CSymbol[]> {
    const cur = this.project;
    if (!cur) return [];
    const key = `${cur.filePath}|${cur.data.includes.join(';')}`;
    if (this.symbolCache?.key === key) return this.symbolCache.symbols;
    const symbols = await collectProjectSymbols(cur.dir, cur.data);
    // Only cache if the project did not change while scanning.
    if (this.project?.filePath === cur.filePath) this.symbolCache = { key, symbols };
    return symbols;
  }

  async closeProject(): Promise<void> {
    this.lintAbort?.abort();
    this.symbolCache = null;
    this.project = null;
    if (this.win) this.send({ type: 'project-changed', state: null as unknown as ProjectState });
  }

  // ------------------------------------------------------------------- build --
  private async runBuild(mode: DownloadMode, opts: { clean?: boolean } = {}): Promise<BuildSummary> {
    const cur = this.requireProject();
    const started = Date.now();
    let exe: ResolvedExecutables;
    try {
      exe = this.exe();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.output('build', `错误：${message}`);
      return { ok: false, mode, diagnostics: [], durationMs: Date.now() - started, errorCode: 'E_TOOLCHAIN_NOT_FOUND', message };
    }
    const device = getDevice(cur.data.device);
    if (!device) {
      const message = `未知芯片型号：${cur.data.device}`;
      this.output('build', `错误：${message}`);
      return { ok: false, mode, diagnostics: [], durationMs: Date.now() - started, errorCode: 'E_BUILD_FAILED', message };
    }

    this.building = true;
    this.buildAbort = new AbortController();
    this.output('build', `==== 开始构建（${mode === 'sram' ? 'SRAM' : 'Flash'} 模式） ${new Date().toLocaleTimeString()} ====`);
    this.output('build', `芯片：${device.id}（Flash ${device.flashKb}K / RAM ${device.ramKb}K，页 ${device.pageKb}K）`);
    if (cur.data.memory) {
      const mem = cur.data.memory;
      this.output(
        'build',
        `内存布局：IROM ${formatHex32(mem.flash.origin)} / ${formatKb(mem.flash.size)} KiB，IRAM ${formatHex32(mem.ram.origin)} / ${formatKb(mem.ram.size)} KiB（Flash 模式）`
      );
      const vtor = vtorWarning(mem, device);
      if (vtor) this.output('build', `提示：${vtor}`);
    }
    try {
      if (opts.clean) {
        const dir = path.join(cur.dir, cur.data.output.dir, mode);
        await fs.rm(dir, { recursive: true, force: true });
        this.output('build', `已清理 ${toPosix(path.relative(cur.dir, dir))}`);
      }
      const outcome = await buildAll({
        projectDir: cur.dir,
        project: cur.data,
        device,
        mode,
        toolchain: exe,
        signal: this.buildAbort.signal,
        onLine: (line) => this.output('build', line)
      });
      const s = outcome.summary;
      s.diagnostics.forEach((d) => {
        const loc = d.file ? `${d.file}${d.line ? `:${d.line}` : ''}${d.column ? `:${d.column}` : ''}` : '';
        this.output('build', `${loc ? loc + ': ' : ''}${d.severity}: ${d.message}`);
      });
      if (s.ok) {
        const m = s.memory;
        if (m) {
          this.output('build', `程序大小：Flash ${m.flashUsed} B / ${m.flashTotal} B（${((m.flashUsed / Math.max(1, m.flashTotal)) * 100).toFixed(2)}%），RAM ${m.ramUsed} B / ${m.ramTotal} B（${((m.ramUsed / Math.max(1, m.ramTotal)) * 100).toFixed(2)}%）`);
        }
        this.output('build', `输出：${toPosix(path.relative(cur.dir, s.elf ?? ''))}`);
        this.output('build', `==== 构建成功，用时 ${(s.durationMs / 1000).toFixed(2)} s ====`);
      } else {
        this.output('build', `错误：${s.message ?? '构建失败'}`);
        this.output('build', `==== 构建失败（${s.diagnostics.filter((d) => d.severity === 'error').length} 个错误） ====`);
      }
      this.send({ type: 'build-done', result: s });
      return s;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const summary: BuildSummary = { ok: false, mode, diagnostics: [], durationMs: Date.now() - started, errorCode: 'E_BUILD_FAILED', message };
      this.output('build', `错误：${message}`);
      this.send({ type: 'build-done', result: summary });
      return summary;
    } finally {
      this.building = false;
      this.buildAbort = null;
    }
  }

  async build(mode: DownloadMode, opts: { clean?: boolean } = {}): Promise<BuildSummary> {
    if (this.building) {
      const summary: BuildSummary = { ok: false, mode, diagnostics: [], durationMs: 0, errorCode: 'E_BUILD_FAILED', message: '正在构建中，请等待当前构建完成' };
      return summary;
    }
    return this.runBuild(mode, opts);
  }

  async clean(mode: DownloadMode): Promise<void> {
    const cur = this.requireProject();
    const dir = path.join(cur.dir, cur.data.output.dir, mode);
    await fs.rm(dir, { recursive: true, force: true });
    this.output('build', `已清理构建目录：${toPosix(path.relative(cur.dir, dir))}`);
  }

  cancelBuild(): void {
    this.buildAbort?.abort();
  }

  // ---------------------------------------------------------------- download --
  async setMode(mode: DownloadMode): Promise<void> {
    if (this.project) {
      if (this.project.data.download.mode !== mode) {
        const data: ProjectFile = JSON.parse(JSON.stringify(this.project.data));
        data.download.mode = mode;
        const state = await saveProjectFile(this.project.filePath, data);
        state.valid = this.project.valid;
        state.problems = this.project.problems;
        this.project = state;
        this.send({ type: 'project-changed', state });
      }
    } else {
      this.settings = { ...this.settings, defaultMode: mode };
      await this.persistSettings();
    }
    this.send({ type: 'mode-changed', mode });
  }

  async probe(): Promise<ProbeInfo & { ok: boolean; errorCode?: ErrCode; log: string }> {
    const cur = this.project;
    const empty: ProbeInfo = { adapter: cur?.data.download.probe ?? 'stlink', warnings: [] };
    const fail = (errorCode: ErrCode, message: string, log = ''): ProbeInfo & { ok: boolean; errorCode?: ErrCode; log: string } => {
      const info = { ok: false, ...empty, warnings: [message], errorCode, log };
      this.send({ type: 'probe', info });
      return info;
    };
    let exe: ResolvedExecutables;
    try {
      exe = this.exe();
    } catch (err) {
      return fail('E_TOOLCHAIN_NOT_FOUND', err instanceof Error ? err.message : String(err));
    }
    this.output('download', '正在探测目标芯片 …');
    const res = await this.probeLock.runExclusive(() =>
      probeTarget(
        { openocdExe: exe.openocdExe, scriptsDir: exe.openocdScriptsDir },
        { adapter: cur?.data.download.probe ?? 'stlink', adapterSpeedKhz: cur?.data.download.adapterSpeedKhz ?? 1000 }
      )
    );
    if (!res.ok) {
      const msg = explainOcdFailure(res.log);
      this.output('download', `探测失败：${msg}`);
      const info: ProbeInfo & { ok: boolean; errorCode?: ErrCode; log: string } = {
        ok: false,
        ...res.info,
        warnings: [...res.info.warnings, msg],
        errorCode: res.errorCode,
        log: res.log
      };
      this.send({ type: 'probe', info });
      return info;
    }
    const info: ProbeInfo & { ok: boolean; errorCode?: ErrCode; log: string } = { ok: true, ...res.info, log: res.log };
    this.output('download', `识别到目标：${info.matchedDevice ?? '未知型号'}（DEV_ID ${info.deviceId ?? '?'}，Flash ${info.flashSizeKb ?? '?'} KiB）`);
    info.warnings.forEach((w) => this.output('download', `提示：${w}`));
    this.send({ type: 'probe', info });
    return info;
  }

  cancelDownload(): void {
    this.downloadAbort?.abort();
  }

  async startDownload(mode: DownloadMode): Promise<DownloadResult> {
    const started = Date.now();
    const fail = (errorCode: ErrCode, message: string, log = ''): DownloadResult => {
      const r: DownloadResult = { ok: false, mode, verified: false, bytesWritten: 0, durationMs: Date.now() - started, errorCode, message, log };
      this.output('download', `错误：${message}`);
      this.send({ type: 'download-done', result: r });
      return r;
    };
    if (this.downloading) return fail('E_OPENOCD_FAILED', '已有下载任务正在进行，请稍候');
    const cur = this.project;
    if (!cur) return fail('E_NO_PROJECT', '尚未打开工程');
    const device = getDevice(cur.data.device);
    if (!device) return fail('E_BUILD_FAILED', `未知芯片型号：${cur.data.device}`);
    let exe: ResolvedExecutables;
    try {
      exe = this.exe();
    } catch (err) {
      return fail('E_TOOLCHAIN_NOT_FOUND', err instanceof Error ? err.message : String(err));
    }

    this.downloading = true;
    this.downloadAbort = new AbortController();
    const signal = this.downloadAbort.signal;
    try {
      this.output('download', `==== 下载（${mode === 'sram' ? 'SRAM' : 'Flash'} 模式） ${new Date().toLocaleTimeString()} ====`);

      // 1. Make sure build/<mode>/ is up to date.
      const fresh = await checkFreshness(cur.dir, cur.data, mode, device.id);
      if (!fresh.fresh) {
        if (!cur.data.download.autoBuild) {
          return fail('E_BUILD_STALE', `映像不是最新的（${fresh.reason}）。请先构建，或在工程选项中开启“下载前自动构建”。`);
        }
        this.output('download', `映像需要更新（${fresh.reason}），先执行构建 …`);
        if (this.building) return fail('E_OPENOCD_FAILED', '正在构建中，请稍后再下载');
        const summary = await this.runBuild(mode);
        if (!summary.ok) return fail(summary.errorCode ?? 'E_BUILD_FAILED', '构建失败，已中止下载');
      }

      const manifest = (await readManifest(cur.dir, cur.data, mode)) as (ProjectManifest & { configHash?: string }) | undefined;
      if (!manifest) return fail('E_NO_IMAGE', '找不到构建清单 manifest.json，请重新构建');
      const elfPath = path.resolve(cur.dir, manifest.elf);
      const binPath = manifest.bin ? path.resolve(cur.dir, manifest.bin) : undefined;
      const image: ImageInfo | undefined = await inspectImage({ elfPath, readelf: exe.readelf, objdump: exe.objdump });
      if (!image) return fail('E_NO_IMAGE', '无法解析 ELF 映像（readelf/objdump 失败）');

      const cfg = { openocdExe: exe.openocdExe, scriptsDir: exe.openocdScriptsDir };
      const adapter = cur.data.download.probe;
      const speed = cur.data.download.adapterSpeedKhz;

      let result: DownloadResult;
      if (mode === 'flash') {
        const range = checkFlashImage(image, device, cur.data.memory);
        if (!range.ok) return fail(range.code, range.message);
        result = await this.probeLock.runExclusive(() =>
          downloadFlash({
            cfg,
            adapter,
            adapterSpeedKhz: speed,
            elfPath,
            deviceName: device.id,
            verify: true,
            resetAfter: true,
            signal,
            runner: undefined,
            onLine: (line) => this.output('download', line),
            onProgress: (stage, percent, message) => {
              this.send({ type: 'progress', mode, stage, percent, message });
              this.output('download', `[${percent}%] ${message}`);
            }
          })
        );
      } else {
        if (!binPath) return fail('E_NO_IMAGE', '缺少 SRAM 二进制映像（.bin），请重新构建');
        result = await this.probeLock.runExclusive(() =>
          downloadSram({
            cfg,
            adapter,
            adapterSpeedKhz: speed,
            binPath,
            image,
            device,
            bootMode: cur.data.download.sramBoot,
            verify: true,
            signal,
            onLine: (line) => this.output('download', line),
            onProgress: (stage, percent, message) => {
              this.send({ type: 'progress', mode, stage, percent, message });
              this.output('download', `[${percent}%] ${message}`);
            }
          })
        );
      }
      if (result.ok) {
        this.output('download', `==== ${result.message ?? '下载成功'}（${(result.durationMs / 1000).toFixed(2)} s，${result.bytesWritten} 字节） ====`);
        this.send({ type: 'progress', mode, stage: 'done', percent: 100, message: result.message ?? '下载完成' });
      } else {
        this.output('download', `==== 下载失败：${result.message ?? result.errorCode} ====`);
      }
      this.send({ type: 'download-done', result });
      return result;
    } catch (err) {
      return fail('E_OPENOCD_FAILED', err instanceof Error ? err.message : String(err));
    } finally {
      this.downloading = false;
      this.downloadAbort = null;
    }
  }

  devices() {
    return listDevices().map((d) => ({
      id: d.id,
      flashKb: d.flashKb,
      ramKb: d.ramKb,
      pageKb: d.pageKb,
      density: d.density,
      flashBase: d.flashBase,
      ramBase: d.ramBase
    }));
  }

  async openExternal(url: string): Promise<void> {
    if (/^https?:\/\//i.test(url)) await shell.openExternal(url);
  }

  dispose(): void {
    this.buildAbort?.abort();
    this.downloadAbort?.abort();
    this.lintAbort?.abort();
    this.llmAbort?.abort();
  }
}

/** Expand each directory with its ancestors so a double-clicked exe (cwd = install dir) still finds a workspace `.tools` folder. */
function withAncestors(dirs: string[], levels = 6): string[] {
  const out: string[] = [];
  for (const d of dirs) {
    let cur = path.resolve(d);
    for (let i = 0; i <= levels; i++) {
      out.push(cur);
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  return out;
}

export function buildControllerPaths(appPath: string, resourcesRoot: string, isPackaged: boolean, userData: string): ControllerPaths {
  const roots = Array.from(
    new Set(
      withAncestors([appPath, process.cwd(), path.dirname(appPath), path.dirname(process.cwd()), resourcesRoot, path.dirname(resourcesRoot)].filter(Boolean))
    )
  );
  return {
    userData,
    templatesDir: isPackaged ? path.join(resourcesRoot, 'templates') : path.join(appPath, 'resources', 'templates'),
    samplesDir: isPackaged ? path.join(resourcesRoot, 'samples') : path.join(appPath, 'samples'),
    roots
  };
}
