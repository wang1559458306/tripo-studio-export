#!/usr/bin/env node
'use strict';
/**
 * grab.js —— Tripo 模型导出主入口
 *
 * 用法：
 *   node grab.js list                     列出浏览器里所有 Tripo 页面
 *   node grab.js capture <uuid|关键词>     拦截该页面的模型直链
 *   node grab.js get <uuid|关键词> [-o 目录]  一步到位：拦截 → 下载 → 报指纹
 *
 * 示例：
 *   node grab.js list
 *   node grab.js get 52e474ed -o ./out
 */

const fs = require('fs');
const path = require('path');
const { listPages, isReady, pickPage } = require('./lib/cdp');
const { captureModelUrls, parseModelUrl } = require('./lib/tripo-urls');
const { download, safeName } = require('./lib/download');
const { fingerprint } = require('./lib/glb');

function usage() {
  console.log(`
Tripo 模型导出工具

  node grab.js list                         列出所有 Tripo 页面
  node grab.js capture <uuid|关键词>         只拦截链接，不下载
  node grab.js get <uuid|关键词> [-o 目录]    拦截 + 下载 + 指纹校验

参数：
  -o, --out <目录>   输出目录，默认 ./out
  --wait <毫秒>      刷新后等待时长，默认 35000（模型大 / 网慢就加大）
  --port <端口>      调试端口，默认 9222

前提：Edge 必须带 --remote-debugging-port=9222 启动，且已登录 Tripo。
`);
}

async function cmdList(opts) {
  if (!(await isReady(opts.port))) {
    console.error(`调试端口 ${opts.port} 无响应。请用 debug-edge 脚本启动 Edge。`);
    process.exit(2);
  }
  const pages = await listPages(opts.port);
  const tripo = pages.filter((p) => /tripo3d\.com/.test(p.url));
  if (!tripo.length) {
    console.log('没有 Tripo 页面。先在浏览器里打开 studio.tripo3d.com。');
    return;
  }
  console.log(`找到 ${tripo.length} 个 Tripo 页面：\n`);
  for (const p of tripo) {
    const m = p.url.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
    console.log(`  uuid=${m ? m[1] : '(无)'}`);
    console.log(`  ${p.url.slice(0, 130)}\n`);
  }
}

async function cmdCapture(keyword, opts) {
  console.log(`正在拦截（页面关键词: ${keyword}），等待 ${opts.waitMs}ms ...`);
  const urls = await captureModelUrls(keyword, opts);
  if (!urls.length) {
    console.error('\n没拦到模型链接。常见原因：');
    console.error('  1. 页面还在加载 —— 加大 --wait');
    console.error('  2. 模型还没在页面上显示出来 —— 手动点一下那个模型');
    console.error('  3. 登录态失效 —— 页面顶部会显示"注册/登录"');
    process.exit(1);
  }
  console.log(`\n拦到 ${urls.length} 条：\n`);
  for (const u of urls) {
    const info = parseModelUrl(u);
    console.log(`  [${info.kind}] ${info.ext}  uuid=${info.uuid}`);
    console.log(`  ${u}\n`);
  }
  return urls;
}

async function cmdGet(keyword, opts) {
  fs.mkdirSync(opts.outDir, { recursive: true });
  const urls = await cmdCapture(keyword, opts);
  if (!urls || !urls.length) return;

  console.log('='.repeat(60));
  console.log('开始下载');
  console.log('='.repeat(60));

  for (const u of urls) {
    const info = parseModelUrl(u);
    const name = safeName(u, `${info.uuid || 'model'}.${info.ext || 'bin'}`);
    const dest = path.join(opts.outDir, name);
    if (fs.existsSync(dest)) {
      console.log(`  跳过（已存在）: ${name}`);
      continue;
    }
    try {
      const r = await download(u, dest);
      console.log(`  ✓ ${name}  ${(r.bytes / 1048576).toFixed(2)} MB`);
      if (info.ext === 'glb' || info.ext === 'gltf') {
        const fp = fingerprint(dest);
        console.log(`    指纹: 顶点 ${fp.verts} / 面 ${fp.tris}` +
          ` / 贴图 ${fp.images} / 骨骼 ${fp.skins}` +
          (fp.compressed ? '  [meshopt 压缩，需解码]' : ''));
      }
    } catch (e) {
      console.error(`  ✗ ${name}: ${e.message}`);
    }
  }
}

async function main() {
  const argv = process.argv.slice(2);
  if (!argv.length || argv[0] === '-h' || argv[0] === '--help') return usage();

  const cmd = argv[0];
  const opts = { outDir: './out', waitMs: 35000, port: 9222 };
  const positional = [];

  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-o' || a === '--out') opts.outDir = argv[++i];
    else if (a === '--wait') opts.waitMs = Number(argv[++i]);
    else if (a === '--port') opts.port = Number(argv[++i]);
    else positional.push(a);
  }

  switch (cmd) {
    case 'list':
      return cmdList(opts);
    case 'capture':
      if (!positional[0]) return usage();
      return cmdCapture(positional[0], opts);
    case 'get':
      if (!positional[0]) return usage();
      return cmdGet(positional[0], opts);
    default:
      usage();
      process.exit(1);
  }
}

main().catch((e) => {
  console.error('出错：', e.message);
  process.exit(1);
});
