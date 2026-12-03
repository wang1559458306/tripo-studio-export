#!/usr/bin/env node
'use strict';
/**
 * scan-cache.js —— 懒人兜底：不碰调试端口，直接从浏览器磁盘缓存里抠 GLB
 *
 * 适用场景：
 *   模型已经在浏览器里渲染过，但不想/不能重启浏览器开调试端口。
 *
 * 原理：
 *   浏览器要渲染 GLB，必须先把文件落进磁盘缓存。
 *   GLB 有固定结构：magic "glTF" + version 2 + 文件总长 + JSON chunk 长度。
 *   按这个特征逐字节扫缓存文件，就能还原出完整可用的 GLB。
 *
 * 局限（务必知道）：
 *   1. 只能找到 GLB，找不到 FBX。智能网格（Smart Mesh）导出的是 FBX，
 *      这条路对它无效 —— 必须走 grab.js 那条 CDP 拦截。
 *   2. 缓存会被 LRU 淘汰。模型页很久没打开，文件可能已经没了。
 *   3. 拿到的 GLB 是 meshopt 压缩的，需要 decode-meshopt.js 解码。
 *   4. 无法区分"哪个是哪个模型"，只能靠面数/预览图人工辨认。
 *
 * 用法：
 *   node scan-cache.js [--out ./out] [--edge] [--chrome] [--min-bytes 100000]
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { scanBufferForGlb } = require('./lib/glb');

// 各平台浏览器 User Data 目录。只写 Windows 路径的话，macOS/Linux 上
// scan-cache 会静默扫不到任何东西（实测踩过）。
function browserRoots() {
  const home = os.homedir();
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    return {
      edge: path.join(local, 'Microsoft', 'Edge', 'User Data'),
      chrome: path.join(local, 'Google', 'Chrome', 'User Data'),
    };
  }
  if (process.platform === 'darwin') {
    return {
      edge: path.join(home, 'Library', 'Application Support', 'Microsoft Edge'),
      chrome: path.join(home, 'Library', 'Application Support', 'Google', 'Chrome'),
    };
  }
  return {
    edge: path.join(home, '.config', 'microsoft-edge'),
    chrome: path.join(home, '.config', 'google-chrome'),
  };
}

const BROWSER_ROOTS = browserRoots();

function parseArgs(argv) {
  const o = { out: './out', browsers: ['edge', 'chrome'], minBytes: 100000, maxFileBytes: 600 * 1024 * 1024 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') o.out = argv[++i];
    else if (a === '--min-bytes') o.minBytes = Number(argv[++i]);
    else if (a === '--edge') o.browsers = ['edge'];
    else if (a === '--chrome') o.browsers = ['chrome'];
  }
  return o;
}

/** 尽量用共享只读句柄打开被浏览器锁住的文件 */
function readMaybeLocked(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r');
    try {
      const st = fs.fstatSync(fd);
      const buf = Buffer.alloc(st.size);
      fs.readSync(fd, buf, 0, st.size, 0);
      return buf;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null; // Windows 上被独占锁定的文件会失败，跳过即可
  }
}

function walk(dir, onFile) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, onFile);
    else if (e.isFile()) onFile(p);
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  fs.mkdirSync(opts.out, { recursive: true });

  const seen = new Set();
  let scanned = 0;
  let saved = 0;

  for (const b of opts.browsers) {
    const root = BROWSER_ROOTS[b];
    if (!root || !fs.existsSync(root)) continue;
    console.log(`扫描 ${b}: ${root}`);

    walk(root, (file) => {
      let st;
      try { st = fs.statSync(file); } catch { return; }
      if (st.size < 4096 || st.size > opts.maxFileBytes) return;
      scanned++;

      const buf = readMaybeLocked(file);
      if (!buf) return;

      for (const hit of scanBufferForGlb(buf, opts.minBytes)) {
        const crypto = require('crypto');
        const h = crypto.createHash('sha256').update(hit.blob).digest('hex').slice(0, 8);
        if (seen.has(h)) continue;
        seen.add(h);

        const dest = path.join(opts.out, `${String(saved + 1).padStart(2, '0')}_${h}.glb`);
        fs.writeFileSync(dest, hit.blob);
        saved++;
        console.log(`  [命中] ${path.basename(dest)}  ${(hit.blob.length / 1048576).toFixed(2)} MB  <- ${path.basename(file)}`);
      }
    });
  }

  console.log(`\n扫了 ${scanned} 个缓存文件，抠出 ${saved} 个 GLB`);
  if (saved) {
    console.log(`输出目录：${path.resolve(opts.out)}`);
    console.log('下一步：node decode-meshopt.js <文件>');
  } else {
    console.log('没找到。可能：');
    console.log('  - 模型还没在浏览器里加载过（先打开模型页看清楚）');
    console.log('  - 它是 FBX（智能网格），缓存扫描无能为力，改用 grab.js');
  }
}

main();
