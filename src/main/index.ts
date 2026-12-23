import { app, BrowserWindow, Menu, shell } from 'electron';
import * as path from 'node:path';
import { AppController, buildControllerPaths } from './controller';
import { registerIpc } from './ipc';

let mainWindow: BrowserWindow | null = null;
let controller: AppController | null = null;

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1060,
    minHeight: 660,
    backgroundColor: '#f4f5f7',
    title: 'MiniKeil-F103',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'));
  }
  return win;
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    const userData = app.getPath('userData');
    const appPath = app.getAppPath();
    const resourcesRoot = app.isPackaged ? process.resourcesPath : appPath;
    controller = new AppController(buildControllerPaths(appPath, resourcesRoot, app.isPackaged, userData));
    await controller.init();

    mainWindow = createWindow();
    controller.attachWindow(mainWindow);
    registerIpc(controller, () => mainWindow);

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        mainWindow = createWindow();
        controller?.attachWindow(mainWindow);
      }
    });
  });

  app.on('window-all-closed', () => {
    controller?.dispose();
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', () => {
    controller?.dispose();
  });
}
