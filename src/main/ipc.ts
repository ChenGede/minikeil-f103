import { BrowserWindow, dialog, ipcMain } from 'electron';
import type { AppController } from './controller';
import type { DownloadMode, LlmChatRequest, LlmConfigPatch, PinSetting, ProjectFile, Settings } from '../shared/types';

export function registerIpc(ctrl: AppController, getWin: () => BrowserWindow | null): void {
  const handle = (channel: string, fn: (...args: never[]) => unknown): void => {
    ipcMain.handle(channel, async (_event, ...args) => fn(...(args as never[])));
  };

  handle('app:info', () => ctrl.appInfo());
  handle('app:pickDirectory', async (title?: string) => {
    const win = getWin();
    const options = { title: title ?? '选择目录', properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[] };
    const res = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    return res.canceled ? null : res.filePaths[0];
  });
  handle('app:pickOpenFile', async (filters?: { name: string; extensions: string[] }[]) => {
    const win = getWin();
    const options = { title: '选择文件', properties: ['openFile'] as 'openFile'[], filters };
    const res = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    return res.canceled ? null : res.filePaths[0];
  });
  handle('app:openExternal', (url: string) => ctrl.openExternal(url));

  handle('toolchain:detect', async (override?: { gccBinDir?: string; openocdExe?: string }) => {
    if (override) await ctrl.updateSettings(override);
    return ctrl.refreshToolchain();
  });
  handle('toolchain:chooseGcc', async () => {
    const win = getWin();
    const options = { title: '选择 arm-none-eabi-gcc 所在的 bin 目录', properties: ['openDirectory'] as 'openDirectory'[] };
    const res = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    if (res.canceled || res.filePaths.length === 0) return ctrl.refreshToolchain();
    return ctrl.updateSettings({ gccBinDir: res.filePaths[0] }).then(() => ctrl.refreshToolchain());
  });
  handle('toolchain:chooseOpenOcd', async () => {
    const win = getWin();
    const options = {
      title: '选择 openocd.exe',
      properties: ['openFile'] as 'openFile'[],
      filters: [{ name: 'OpenOCD', extensions: ['exe'] }]
    };
    const res = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    if (res.canceled || res.filePaths.length === 0) return ctrl.refreshToolchain();
    return ctrl.updateSettings({ openocdExe: res.filePaths[0] }).then(() => ctrl.refreshToolchain());
  });

  handle('project:new', (opts: { name: string; dir: string; device: string }) => ctrl.newProject(opts));
  handle('project:open', (filePath?: string) => ctrl.openProject(filePath));
  handle('project:openDemo', () => ctrl.openDemo());
  handle('project:openSample', (filePath: string) => ctrl.openProject(filePath));
  handle('project:importCube', () => ctrl.importCube());
  handle('project:save', (data: ProjectFile) => ctrl.saveProject(data));
  handle('project:addFiles', () => ctrl.addFiles());
  handle('project:removeFile', (rel: string) => ctrl.removeFile(rel));
  handle('project:readFile', (rel: string) => ctrl.readFile(rel));
  handle('project:writeFile', (rel: string, content: string) => ctrl.writeFile(rel, content));
  handle('project:close', () => ctrl.closeProject());
  handle('project:state', () => ctrl.getProject());

  handle('build:build', (mode: DownloadMode, opts?: { clean?: boolean }) => ctrl.build(mode, opts));
  handle('build:clean', (mode: DownloadMode) => ctrl.clean(mode));
  handle('build:cancel', () => ctrl.cancelBuild());

  handle('download:setMode', (mode: DownloadMode) => ctrl.setMode(mode));
  handle('download:probe', () => ctrl.probe());
  handle('download:start', (mode: DownloadMode) => ctrl.startDownload(mode));
  handle('download:cancel', () => ctrl.cancelDownload());

  handle('settings:update', (patch: Partial<Settings>) => ctrl.updateSettings(patch));
  handle('devices:list', () => ctrl.devices());

  handle('lint:check', (rel: string, content: string) => ctrl.checkSyntax(rel, content));
  handle('symbols:list', () => ctrl.cSymbols());

  handle('pinout:update', (pins: Record<string, PinSetting>) => ctrl.updatePinout(pins));
  handle('pinout:generate', (pins: Record<string, PinSetting>, dryRun?: boolean) => ctrl.generatePinConfig(pins, dryRun));

  handle('llm:getConfig', () => ctrl.llmConfig());
  handle('llm:setConfig', (patch: LlmConfigPatch) => ctrl.updateLlmConfig(patch));
  handle('llm:test', (override?: LlmConfigPatch) => ctrl.testLlm(override));
  handle('llm:chat', (req: LlmChatRequest) => ctrl.llmChat(req));
  handle('llm:cancel', () => ctrl.cancelLlm());
}
