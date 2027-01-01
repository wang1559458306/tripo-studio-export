'use strict';
/**
 * helpers.js —— macOS 外壳里不依赖 Electron 的纯逻辑（方便单测）
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

// 专用窗口用哪个 Chromium 内核浏览器：优先 Edge，其次 Chrome / Chromium / Brave
const BROWSERS = [
  { short: 'Edge', app: 'Microsoft Edge' },
  { short: 'Chrome', app: 'Google Chrome' },
  { short: 'Chromium', app: 'Chromium' },
  { short: 'Brave', app: 'Brave Browser' },
];

function defaultBases() {
  return ['/Applications', path.join(os.homedir(), 'Applications')];
}

/**
 * 在 /Applications 和 ~/Applications 里找可用的浏览器。
 * @param {object} opts { bases, exists, apps } 测试注入用
 * @returns {{short:string, app:string, bin:string}|null}
 */
function findBrowser({ bases = defaultBases(), exists = fs.existsSync, apps = BROWSERS } = {}) {
  for (const b of apps) {
    for (const base of bases) {
      const app = path.join(base, b.app + '.app');
      const bin = path.join(app, 'Contents', 'MacOS', b.app);
      if (exists(bin)) return { short: b.short, app, bin };
    }
  }
  return null;
}

/** 启动专用浏览器窗口的参数：独立 profile，不关用户日常浏览器 */
function browserArgs(profileDir, url, port = 9222) {
  return [
    `--user-data-dir=${profileDir}`,
    '--remote-debugging-address=127.0.0.1',
    `--remote-debugging-port=${port}`,
    '--no-first-run',
    '--no-default-browser-check',
    url,
  ];
}

/**
 * 推算仓库根目录：.app 放在仓库根时 .../repo/Tripo 模型下载器.app/Contents/MacOS/<exe>
 * 也认当前工作目录；支持 TRIPO_PROJECT 覆盖。
 */
function projectRootFrom(exePath, exists = fs.existsSync, cwd = process.cwd(), env = process.env) {
  const has = (dir) => !!dir && exists(path.join(dir, 'gui', 'worker.js'));
  if (env.TRIPO_PROJECT && has(env.TRIPO_PROJECT)) return env.TRIPO_PROJECT;
  const fromExe = path.resolve(path.dirname(exePath), '..', '..', '..');
  if (has(fromExe)) return fromExe;
  if (has(cwd)) return cwd;
  return null;
}

module.exports = { BROWSERS, defaultBases, findBrowser, browserArgs, projectRootFrom };
