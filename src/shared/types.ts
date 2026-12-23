/**
 * Types shared between the Electron main process, preload and renderer.
 * Keep this file free of runtime imports so it can be pulled into any bundle.
 */

export type DownloadMode = 'flash' | 'sram';
export type ProjectTemplate = 'min' | 'stdperiph';

/** Per-pin electrical mode configured in the graphical pinout view. */
export type PinMode =
  | 'reset'
  | 'in_float'
  | 'in_pu'
  | 'in_pd'
  | 'analog'
  | 'out_pp'
  | 'out_od'
  | 'af_pp'
  | 'af_od';
export type PinSpeed = '2MHz' | '10MHz' | '50MHz';
export type PinLevel = 'low' | 'high';

export interface PinSetting {
  mode: PinMode;
  /** Drive speed for output / alternate-function modes (default 2MHz). */
  speed?: PinSpeed;
  /** Initial output level for output modes (default low). */
  initial?: PinLevel;
  /** Optional C identifier used to emit <LABEL>_PORT / <LABEL>_PIN macros. */
  label?: string;
  /** Optional alternate-function annotation, e.g. USART1_TX (informational). */
  signal?: string;
}

export interface PinoutConfig {
  /** Keyed by GPIO name, e.g. "PA0", "PB12". Unconfigured pins are omitted. */
  pins: Record<string, PinSetting>;
}

export interface PinGenFile {
  rel: string;
  content: string;
}

export interface PinGenResult {
  ok: boolean;
  files: PinGenFile[];
  warnings: string[];
  error?: string;
  /** Updated project state (only when files were actually written). */
  state?: ProjectState;
}
export type Severity = 'error' | 'warning' | 'note';

export type ErrCode =
  | 'E_TOOLCHAIN_NOT_FOUND'
  | 'E_PROBE_NOT_FOUND'
  | 'E_TARGET_NOT_CONNECTED'
  | 'E_BUILD_STALE'
  | 'E_NO_IMAGE'
  | 'E_BUILD_FAILED'
  | 'E_SRAM_OVERFLOW'
  | 'E_IMAGE_OUT_OF_RANGE'
  | 'E_VERIFY_MISMATCH'
  | 'E_OPENOCD_FAILED'
  | 'E_CANCELLED'
  | 'E_TIMEOUT'
  | 'E_NO_PROJECT';

export interface Diagnostic {
  file: string;
  line: number;
  column?: number;
  severity: Severity;
  message: string;
  source: 'gcc' | 'ld' | 'driver';
}

export interface CompileResult {
  ok: boolean;
  objectPath?: string;
  diagnostics: Diagnostic[];
  rawLog: string;
  durationMs: number;
}

export interface MemoryUsage {
  flashUsed: number;
  flashTotal: number;
  ramUsed: number;
  ramTotal: number;
  flashUsedText?: string;
  flashTotalText?: string;
  ramUsedText?: string;
  ramTotalText?: string;
}

export interface LintResult {
  diagnostics: Diagnostic[];
  cancelled: boolean;
  durationMs: number;
  /** Non-diagnostic failure (spawn error, temp file write failure). */
  error?: string;
}

export type CSymbolKind = 'function' | 'macro' | 'type' | 'struct' | 'enum' | 'enumerator' | 'variable';

export interface CSymbol {
  name: string;
  kind: CSymbolKind;
  /** Human readable signature / declaration shown next to the completion item. */
  signature?: string;
  /** Snippet or plain text inserted on accept (without the leading word). */
  insertText?: string;
  /** Short detail (e.g. macro value). */
  detail?: string;
}

export interface LinkResult {
  ok: boolean;
  elf?: string;
  hex?: string;
  bin?: string;
  map?: string;
  diagnostics: Diagnostic[];
  memory?: MemoryUsage;
  rawLog: string;
  durationMs: number;
}

export interface Segment {
  lma: number;
  vma: number;
  filesz: number;
  memsz: number;
  flags: string;
}

export interface ImageInfo {
  entry: number;
  segments: Segment[];
  initialSp: number;
  resetHandler: number;
  totalLoadSize: number;
}

export interface ProbeInfo {
  adapter: string;
  dpidr?: string;
  deviceId?: string;
  flashSizeKb?: number;
  matchedDevice?: string;
  warnings: string[];
}

export type DownloadStage = 'prepare' | 'connect' | 'erase' | 'program' | 'verify' | 'reset' | 'load' | 'done';

export interface DownloadResult {
  ok: boolean;
  mode: DownloadMode;
  verified: boolean;
  bytesWritten: number;
  durationMs: number;
  errorCode?: ErrCode;
  message?: string;
  log: string;
}

export interface BuildSummary {
  ok: boolean;
  mode: DownloadMode;
  diagnostics: Diagnostic[];
  memory?: MemoryUsage;
  elf?: string;
  hex?: string;
  bin?: string;
  map?: string;
  durationMs: number;
  errorCode?: ErrCode;
  message?: string;
}

export interface ToolchainInfo {
  ok: boolean;
  gccBinDir?: string;
  gccVersion?: string;
  openocdExe?: string;
  openocdScriptsDir?: string;
  openocdVersion?: string;
  problems: string[];
}

export interface ProjectDownloadConfig {
  mode: DownloadMode;
  probe: 'stlink' | 'jlink';
  interface: 'swd';
  adapterSpeedKhz: number;
  sramBoot: 'debugger' | 'bootpins';
  autoBuild: boolean;
}

/** One contiguous memory region (addresses/sizes in bytes). */
export interface MemoryRegion {
  /** Start address, e.g. 0x08000000. */
  origin: number;
  /** Size in bytes, e.g. 65536. */
  size: number;
}

/**
 * IROM / IRAM layout configured in the project (Keil Target-style).
 * Applied to the Flash-mode linker script (MEMORY FLASH/RAM + _estack);
 * SRAM mode keeps using the chip's default RAM layout.
 */
export interface MemoryLayout {
  /** Code region (IROM1 / FLASH). */
  flash: MemoryRegion;
  /** Data region (IRAM1 / RAM). */
  ram: MemoryRegion;
}

export interface ProjectFile {
  schemaVersion: 1;
  name: string;
  device: string;
  groups: { name: string; files: string[] }[];
  includes: string[];
  defines: string[];
  linker: { flash: string; sram?: string };
  cFlags: string[];
  ldFlags: string[];
  output: { name: string; dir: string };
  download: ProjectDownloadConfig;
  /** Graphical pin configuration (optional; added by the Pinout view). */
  pinout?: PinoutConfig;
  /** Custom IROM/IRAM layout for the Flash build (optional; defaults to the device profile). */
  memory?: MemoryLayout;
}

export interface ProjectState {
  filePath: string;
  dir: string;
  data: ProjectFile;
  valid: boolean;
  problems: string[];
  /** Non-fatal notices from the last import (e.g. Keil .uvprojx compatibility substitutions). */
  notes?: string[];
}

export interface ProjectManifest {
  mode: DownloadMode;
  elf: string;
  bin?: string;
  hex?: string;
  size: number;
  sha256: string;
  device: string;
  linkerScript: string;
  builtAt: string;
}

export interface Settings {
  gccBinDir?: string;
  openocdExe?: string;
  openocdScriptsDir?: string;
  defaultMode: DownloadMode;
  recentProjects: string[];
}

export interface AppInfo {
  version: string;
  toolchain: ToolchainInfo;
  settings: Settings;
  workspace: string;
  hasDemo: boolean;
}

export interface BuildOutputEvent {
  channel: 'build' | 'download';
  line: string;
}

export type LlmPreset = 'deepseek' | 'qwen' | 'moonshot' | 'zhipu' | 'openai' | 'ollama' | 'custom';

export type LlmErrorCode =
  | 'E_LLM_NOT_CONFIGURED'
  | 'E_LLM_AUTH'
  | 'E_LLM_NETWORK'
  | 'E_LLM_HTTP'
  | 'E_LLM_TIMEOUT'
  | 'E_LLM_CANCELLED'
  | 'E_LLM_BAD_RESPONSE';

/** Full LLM connection settings. The API key is kept in the main process config.json only. */
export interface LlmConfig {
  preset: LlmPreset;
  baseUrl: string;
  model: string;
  apiKey: string;
  /** Sampling temperature (0–2); omitted → provider default. */
  temperature?: number;
  /** Max output tokens; omitted → provider default. */
  maxTokens?: number;
}

/** Partial update accepted from the renderer. Non-empty apiKey replaces the stored key. */
export type LlmConfigPatch = Partial<LlmConfig> & { clearApiKey?: boolean };

/** Renderer-safe view: the API key itself is never sent to the renderer. */
export interface LlmPublicConfig {
  preset: LlmPreset;
  baseUrl: string;
  model: string;
  /** Masked hint such as "sk-••••abcd"; empty when no key stored. */
  apiKeyHint: string;
  hasApiKey: boolean;
  temperature?: number;
  maxTokens?: number;
}

export interface LlmChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** Project context attached to a chat request (built by the renderer from current editor state). */
export interface LlmContextPayload {
  projectName?: string;
  device?: string;
  file?: { rel: string; content: string };
  diagnostics?: Diagnostic[];
  buildLogTail?: string[];
}

export interface LlmChatRequest {
  id: string;
  /** Conversation history ending with the new user message (no system prompt). */
  messages: LlmChatMessage[];
  context?: LlmContextPayload;
}

export interface LlmChatResponse {
  id: string;
  ok: boolean;
  content?: string;
  error?: string;
  errorCode?: LlmErrorCode;
  durationMs: number;
}

export interface LlmTestResult {
  ok: boolean;
  reply?: string;
  error?: string;
  errorCode?: LlmErrorCode;
  latencyMs: number;
  model?: string;
}

export type AppEvent =
  | { type: 'output'; channel: 'build' | 'download'; line: string }
  | { type: 'build-done'; result: BuildSummary }
  | { type: 'progress'; mode: DownloadMode; stage: DownloadStage; percent: number; message: string }
  | { type: 'download-done'; result: DownloadResult }
  | { type: 'project-changed'; state: ProjectState }
  | { type: 'mode-changed'; mode: DownloadMode }
  | { type: 'probe'; info: ProbeInfo & { ok: boolean; errorCode?: ErrCode; log: string } }
  | { type: 'llm-delta'; id: string; text: string };

export interface ApiResult<T> {
  ok: boolean;
  data?: T;
  error?: string;
}

export interface MiniKeilApi {
  app: {
    info(): Promise<AppInfo>;
    pickDirectory(title?: string): Promise<string | null>;
    pickOpenFile(filters?: { name: string; extensions: string[] }[]): Promise<string | null>;
    openExternal(url: string): Promise<void>;
  };
  toolchain: {
    detect(override?: { gccBinDir?: string; openocdExe?: string }): Promise<ToolchainInfo>;
    chooseGccDir(): Promise<ToolchainInfo>;
    chooseOpenOcdExe(): Promise<ToolchainInfo>;
  };
  project: {
    newProject(opts: { name: string; dir: string; device: string; template?: ProjectTemplate }): Promise<ProjectState>;
    open(path?: string): Promise<ProjectState | null>;
    openDemo(): Promise<ProjectState>;
    openSample(path: string): Promise<ProjectState>;
    importCube(): Promise<ProjectState | null>;
    save(data: ProjectFile): Promise<ProjectState>;
    addFiles(): Promise<ProjectState>;
    removeFile(rel: string): Promise<ProjectState>;
    readFile(rel: string): Promise<string>;
    writeFile(rel: string, content: string): Promise<void>;
    close(): Promise<void>;
    state(): Promise<ProjectState | null>;
  };
  build: {
    build(mode: DownloadMode, opts?: { clean?: boolean }): Promise<BuildSummary>;
    clean(mode: DownloadMode): Promise<void>;
    cancel(): Promise<void>;
  };
  download: {
    setMode(mode: DownloadMode): Promise<void>;
    probe(): Promise<ProbeInfo & { ok: boolean; errorCode?: ErrCode; log: string }>;
    start(mode: DownloadMode): Promise<DownloadResult>;
    cancel(): Promise<void>;
  };
  settings: {
    update(patch: Partial<Settings>): Promise<Settings>;
  };
  devices: {
    list(): Promise<{ id: string; flashKb: number; ramKb: number; pageKb: number; density: string; flashBase: number; ramBase: number }[]>;
  };
  /** Fast GCC `-fsyntax-only` check of an unsaved buffer (real-time editor diagnostics). */
  lint: {
    check(rel: string, content: string): Promise<LintResult>;
  };
  /** Function/macro/type inventory parsed from the project headers (C/C++ completion). */
  symbols: {
    list(): Promise<CSymbol[]>;
  };
  /** Graphical pinout configuration and StdPeriph/CMSIS code generation. */
  pinout: {
    /** Persist pin settings into the current project (.mkproj) without generating files. */
    update(pins: Record<string, PinSetting>): Promise<ProjectState>;
    /** Generate pin_config.h/.c; with dryRun only returns the files for preview. */
    generate(pins: Record<string, PinSetting>, dryRun?: boolean): Promise<PinGenResult>;
  };
  /** Built-in AI assistant backed by an OpenAI-compatible chat completions endpoint. */
  llm: {
    getConfig(): Promise<LlmPublicConfig>;
    setConfig(patch: LlmConfigPatch): Promise<LlmPublicConfig>;
    /** Send a tiny prompt to verify URL / key / model; optional override tests unsaved form values. */
    test(override?: LlmConfigPatch): Promise<LlmTestResult>;
    /** Streams answer deltas via AppEvent `llm-delta` (id = request.id) and resolves with the final text. */
    chat(req: LlmChatRequest): Promise<LlmChatResponse>;
    cancel(): Promise<void>;
  };
  onEvent(listener: (evt: AppEvent) => void): () => void;
}
