'use strict';

/**
 * macos.test.js —— macOS 外壳纯逻辑测试（不启动 Electron）
 * 跑: node --test test/macos.test.js
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { findBrowser, browserArgs, projectRootFrom } = require('../gui/macos/helpers');

test('优先选 Edge，其次 Chrome / Chromium / Brave', () => {
  const only = (...names) => (p) => names.some((n) => p.includes(`/${n}.app/Contents/MacOS/`));

  const all = findBrowser({ bases: ['/Applications'], exists: only('Microsoft Edge', 'Google Chrome') });
  assert.equal(all.short, 'Edge');
  assert.equal(all.bin, '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');

  const chrome = findBrowser({ bases: ['/Applications'], exists: only('Google Chrome', 'Chromium') });
  assert.equal(chrome.short, 'Chrome');

  const home = findBrowser({
    bases: ['/Applications', '/Users/me/Applications'],
    exists: (p) => p.startsWith('/Users/me/Applications/') && only('Brave Browser')(p),
  });
  assert.equal(home.short, 'Brave');
  assert.equal(home.bin, '/Users/me/Applications/Brave Browser.app/Contents/MacOS/Brave Browser');

  assert.equal(findBrowser({ bases: ['/Applications'], exists: () => false }), null);
});

test('启动参数用独立 profile 并打开 9222 调试端口', () => {
  const args = browserArgs('/tmp/profile', 'https://studio.tripo3d.ai/workspace/generate');
  assert.ok(args.includes('--user-data-dir=/tmp/profile'));
  assert.ok(args.includes('--remote-debugging-address=127.0.0.1'));
  assert.ok(args.includes('--remote-debugging-port=9222'));
  assert.ok(args.includes('--no-first-run'));
  assert.equal(args[args.length - 1], 'https://studio.tripo3d.ai/workspace/generate');
});

test('仓库根目录定位：.app 在仓库根 / 当前目录 / TRIPO_PROJECT', () => {
  const repo = '/Users/me/tripo-studio-export';
  const exe = path.join(repo, 'Tripo 模型下载器.app', 'Contents', 'MacOS', 'Electron');
  const hasWorker = (p) => p === path.join(repo, 'gui', 'worker.js');

  assert.equal(projectRootFrom(exe, hasWorker, '/tmp', {}), repo);
  assert.equal(projectRootFrom('/Applications/X.app/Contents/MacOS/Electron', hasWorker, repo, {}), repo);
  assert.equal(
    projectRootFrom('/Applications/X.app/Contents/MacOS/Electron', hasWorker, '/tmp', { TRIPO_PROJECT: repo }),
    repo,
  );
  assert.equal(projectRootFrom('/Applications/X.app/Contents/MacOS/Electron', () => false, '/tmp', {}), null);
});
