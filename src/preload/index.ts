import { contextBridge, ipcRenderer } from 'electron';
import type { AppEvent, MiniKeilApi } from '../shared/types';

const api: MiniKeilApi = {
  app: {
    info: () => ipcRenderer.invoke('app:info'),
    pickDirectory: (title?: string) => ipcRenderer.invoke('app:pickDirectory', title),
    pickOpenFile: (filters) => ipcRenderer.invoke('app:pickOpenFile', filters),
    openExternal: (url: string) => ipcRenderer.invoke('app:openExternal', url)
  },
  toolchain: {
    detect: (override) => ipcRenderer.invoke('toolchain:detect', override),
    chooseGccDir: () => ipcRenderer.invoke('toolchain:chooseGcc'),
    chooseOpenOcdExe: () => ipcRenderer.invoke('toolchain:chooseOpenOcd')
  },
  project: {
    newProject: (opts) => ipcRenderer.invoke('project:new', opts),
    open: (path?: string) => ipcRenderer.invoke('project:open', path),
    openDemo: () => ipcRenderer.invoke('project:openDemo'),
    openSample: (path: string) => ipcRenderer.invoke('project:openSample', path),
    importCube: () => ipcRenderer.invoke('project:importCube'),
    save: (data) => ipcRenderer.invoke('project:save', data),
    addFiles: () => ipcRenderer.invoke('project:addFiles'),
    removeFile: (rel: string) => ipcRenderer.invoke('project:removeFile', rel),
    readFile: (rel: string) => ipcRenderer.invoke('project:readFile', rel),
    writeFile: (rel: string, content: string) => ipcRenderer.invoke('project:writeFile', rel, content),
    close: () => ipcRenderer.invoke('project:close'),
    state: () => ipcRenderer.invoke('project:state')
  },
  build: {
    build: (mode, opts) => ipcRenderer.invoke('build:build', mode, opts),
    clean: (mode) => ipcRenderer.invoke('build:clean', mode),
    cancel: () => ipcRenderer.invoke('build:cancel')
  },
  download: {
    setMode: (mode) => ipcRenderer.invoke('download:setMode', mode),
    probe: () => ipcRenderer.invoke('download:probe'),
    start: (mode) => ipcRenderer.invoke('download:start', mode),
    cancel: () => ipcRenderer.invoke('download:cancel')
  },
  settings: {
    update: (patch) => ipcRenderer.invoke('settings:update', patch)
  },
  devices: {
    list: () => ipcRenderer.invoke('devices:list')
  },
  lint: {
    check: (rel, content) => ipcRenderer.invoke('lint:check', rel, content)
  },
  symbols: {
    list: () => ipcRenderer.invoke('symbols:list')
  },
  pinout: {
    update: (pins) => ipcRenderer.invoke('pinout:update', pins),
    generate: (pins, dryRun) => ipcRenderer.invoke('pinout:generate', pins, dryRun)
  },
  llm: {
    getConfig: () => ipcRenderer.invoke('llm:getConfig'),
    setConfig: (patch) => ipcRenderer.invoke('llm:setConfig', patch),
    test: (override) => ipcRenderer.invoke('llm:test', override),
    chat: (req) => ipcRenderer.invoke('llm:chat', req),
    cancel: () => ipcRenderer.invoke('llm:cancel')
  },
  onEvent: (listener: (evt: AppEvent) => void) => {
    const wrapped = (_e: Electron.IpcRendererEvent, evt: AppEvent): void => listener(evt);
    ipcRenderer.on('app:event', wrapped);
    return () => ipcRenderer.removeListener('app:event', wrapped);
  }
};

contextBridge.exposeInMainWorld('minikeil', api);
