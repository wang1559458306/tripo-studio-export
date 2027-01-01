'use strict';
/**
 * main.js —— macOS 外壳主进程（Electron）
 *
 * 职责：
 *   - 开一个窗口加载 renderer/index.html（界面与 Windows 版一致）；
 *   - 用 Electron 自带的 Node 运行时起 `gui/worker.js`（不用系统装 Node）；
 *   - 用独立 profile 启动 Edge / Chrome 并开 9222 调试端口；
 *   - 目录选择、打开文件夹、在访达中定位文件。
 *
 * 界面 ↔ worker 的消息协议与 Windows 版完全相同（JSON 行），
 * 所以 worker.js 两边共用，只此一份。
 */

const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { findBrowser, browserArgs, projectRootFrom } = require('./helpers');

const DEFAULT_URL = 'https://studio.tripo3d.ai/workspace/generate';
const ROOT = projectRootFrom(process.execPath, fs.existsSync, process.cwd(), process.env);

let win = null;
let worker = null;
let folder = root_folder_default();

function root_folder_default() {
  return ROOT ? path.join(ROOT, 'out') : path.join(app.getPath('documents'), 'TripoModels');
}

function settingsFile() {
  return path.join(app.getPath('userData'), 'folder.txt');
}

function loadFolder() {
  try {
    const saved = fs.readFileSync(settingsFile(), 'utf8').trim();
    if (saved) return saved;
  } catch {}
  return root_folder_default();
}

function saveFolder(dir) {
  try {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    fs.writeFileSync(settingsFile(), dir);
  } catch {}
}

function sendToRenderer(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function sendToWorker(msg) {
  if (!worker || !worker.stdin || !worker.stdin.writable) return;
  try {
    worker.stdin.write(JSON.stringify(msg) + '\n');
  } catch {}
}

function startWorker() {
  if (!ROOT) return;
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  worker = spawn(process.execPath, [path.join(ROOT, 'gui', 'worker.js')], {
    cwd: ROOT,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const lines = readline.createInterface({ input: worker.stdout });
  lines.on('line', (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      sendToRenderer('worker-message', { type: 'error', text: '无法读取返回数据，请刷新后重试。' });
      return;
    }
    sendToRenderer('worker-message', msg);
  });
  worker.stderr.on('data', (chunk) => process.stderr.write(chunk));
  worker.on('exit', () => {
    worker = null;
    sendToRenderer('worker-exit');
  });
}

function stopWorker() {
  if (!worker) return;
  try {
    worker.stdin.end();
  } catch {}
  try {
    worker.kill();
  } catch {}
  worker = null;
}

function createWindow() {
  win = new BrowserWindow({
    width: 980,
    height: 700,
    minWidth: 840,
    minHeight: 620,
    title: 'Tripo 模型下载器',
    backgroundColor: '#F3F5FA',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    win = null;
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

// ───────────── IPC ─────────────

ipcMain.handle('init', () => {
  folder = loadFolder();
  const browser = findBrowser();
  return { root: ROOT, folder, browser: browser ? browser.short : null };
});

ipcMain.handle('choose-folder', async () => {
  const picked = await dialog.showOpenDialog(win, {
    title: '选择 GLB 模型保存目录',
    defaultPath: folder,
    properties: ['openDirectory', 'createDirectory'],
  });
  if (picked.canceled || !picked.filePaths[0]) return null;
  folder = picked.filePaths[0];
  saveFolder(folder);
  return folder;
});

ipcMain.handle('open-folder', async () => {
  try {
    fs.mkdirSync(folder, { recursive: true });
    await shell.openPath(folder);
    return true;
  } catch {
    return false;
  }
});

ipcMain.handle('reveal', async (_e, file) => {
  try {
    if (file && fs.existsSync(file)) {
      shell.showItemInFolder(file);
      return true;
    }
    fs.mkdirSync(folder, { recursive: true });
    await shell.openPath(folder);
    return true;
  } catch {
    return false;
  }
});

ipcMain.handle('open-tripo', () => {
  const browser = findBrowser();
  if (!browser) return { ok: false, error: '未找到 Microsoft Edge 或 Chrome，请先安装其中之一。' };
  try {
    const profile = path.join(app.getPath('userData'), 'BrowserProfile');
    fs.mkdirSync(profile, { recursive: true });
    const child = spawn(browser.bin, browserArgs(profile, DEFAULT_URL), {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    return { ok: true };
  } catch {
    return { ok: false, error: '浏览器启动失败，请重试。' };
  }
});

ipcMain.on('worker-send', (_e, msg) => {
  if (!msg || typeof msg !== 'object') return;
  sendToWorker(msg);
});

// ───────────── 应用生命周期 ─────────────

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        {
          label: app.name,
          submenu: [
            { role: 'about' },
            { type: 'separator' },
            { role: 'hide' },
            { role: 'hideOthers' },
            { type: 'separator' },
            { role: 'quit' },
          ],
        },
        {
          label: '编辑',
          submenu: [{ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }],
        },
        {
          label: '窗口',
          submenu: [{ role: 'minimize' }, { role: 'close' }],
        },
      ]),
    );
    createWindow();
    startWorker();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
        if (!worker) startWorker();
      }
    });
  });

  app.on('window-all-closed', () => {
    stopWorker();
    app.quit();
  });

  app.on('before-quit', stopWorker);
}
