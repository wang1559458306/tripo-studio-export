#!/usr/bin/env node
'use strict';
/**
 * grab.js —— Tripo 模型导出主入口
 *
 * 用法：
 *   node grab.js list                     列出浏览器里所有 Tripo 页面
 *   node grab.js capture <uuid|关键词>     拦截该页面的模型直链
 *   node grab.js get <uuid|关键词> [-o 目录]  一步到位：拦截 → 下载 → 报指纹
 *   node grab.js batch [关键词...]           批量导出：逐个刷新模型页并下载全部模型
 *   node grab.js verify <文件...>            离线校验已下载的 GLB
 *
 * 示例：
 *   node grab.js list
 *   node grab.js get 52e474ed -o ./out
 */

const fs = require('fs');
const path = require('path');
const { listPages, isReady } = require('./lib/cdp');
const { isStudioPage, captureModelUrls, parseModelUrl } = require('./lib/tripo-urls');
const { download, safeName } = require('./lib/download');
const { fingerprint } = require('./lib/glb');
const { runBatch, sha256File } = require('./lib/batch');

function usage() {
  console.log(`
Tripo 模型导出工具

  node grab.js list                                列出所有 Tripo 页面
  node grab.js capture <uuid|关键词>                只拦截链接，不下载
  node grab.js get <uuid|关键词> [-o 目录]          拦截 + 下载 + 指纹校验
  node grab.js batch [关键词...] [-o 目录]          批量：逐个刷新模型页并下载全部模型
  node grab.js verify <文件...> [--expect 顶点,面数]  离线校验已下载的 GLB

参数：
  -o, --out <目录>     输出目录，默认 ./out
  --wait <毫秒>       刷新后等待时长，默认 35000（模型大 / 网慢就加大）
  --port <端口>       调试端口，默认 9222
  --decode            batch：下载后自动解码 meshopt 压缩的 GLB
  --concurrency <n>   batch：同时下载的文件数，默认 2（上限 8）
  --json              batch：stdout 只输出 JSON 汇总，过程日志走 stderr
  --expect a,b        verify：期望的 顶点数,面数，对不上退出码 1

支持 studio.tripo3d.ai 和 studio.tripo3d.com。请在专用 Edge 窗口登录对应站点。
`);
}

async function cmdList(opts) {
  if (!(await isReady(opts.port))) {
    console.error(`调试端口 ${opts.port} 无响应。请通过图形版或调试启动脚本打开浏览器。`);
    process.exit(2);
  }
  const pages = await listPages(opts.port);
  const tripo = pages.filter(isStudioPage);
  if (!tripo.length) {
    console.log('请先在专用浏览器中打开 studio.tripo3d.ai 或 studio.tripo3d.com。');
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
    if (!opts.previewGlbs) console.log(`  ${u}\n`);
  }
  return urls;
}

async function cmdGet(keyword, opts) {
  fs.mkdirSync(opts.outDir, { recursive: true });
  const previewGlbs = new Map();
  const urls = await cmdCapture(keyword, { ...opts, previewGlbs, hardReload: false });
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
      const data = previewGlbs.get(u);
      let bytes;
      if (data) {
        fs.writeFileSync(dest, data, { flag: 'wx' });
        bytes = data.length;
        previewGlbs.delete(u);
      } else {
        bytes = (await download(u, dest)).bytes;
      }
      console.log(`  ✓ ${name}  ${(bytes / 1048576).toFixed(2)} MiB${data ? '（浏览器预览）' : ''}`);
      if (info.ext === 'glb') {
        const fp = fingerprint(dest);
        console.log(`    指纹: 顶点 ${fp.verts} / 面 ${fp.tris}` +
          ` / 贴图 ${fp.images} / 骨骼 ${fp.skins}` +
          (fp.compressed ? '  [meshopt 压缩，需解码]' : ''));
      }
    } catch (e) {
      process.exitCode = 1;
      console.error(`  ✗ ${name}: ${e.message}`);
    }
  }
}

async function cmdBatch(opts) {
  if (!(await isReady(opts.port))) {
    console.error(`调试端口 ${opts.port} 无响应。请通过图形版或调试启动脚本打开浏览器。`);
    process.exit(2);
  }
  const log = opts.json ? (...a) => console.error(...a) : (...a) => console.log(...a);
  const summary = await runBatch({
    outDir: opts.outDir,
    waitMs: opts.waitMs,
    port: opts.port,
    decode: opts.decode,
    concurrency: opts.concurrency,
    keywords: opts.keywords,
    log,
  });
  if (!summary.pages) {
    console.error('没有找到带独立模型地址的 Tripo 页面。请先在专用浏览器里逐个打开模型详情页。');
    process.exitCode = 1;
    return;
  }
  if (opts.json) {
    process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
    return;
  }
  console.log('\n' + '='.repeat(60));
  console.log(`批量导出完成：成功 ${summary.ok} · 跳过 ${summary.skipped} · 失败 ${summary.failed}`);
  console.log(`清单：${summary.manifest}`);
  if (summary.failed) process.exitCode = 1;
}

function cmdVerify(files, opts) {
  if (!files.length) return usage();
  let bad = 0;
  for (const f of files) {
    try {
      const st = fs.statSync(f);
      const fp = fingerprint(f);
      if (fp.bytes !== st.size) {
        throw new Error(`GLB 不完整：头里写 ${fp.bytes} 字节，实际 ${st.size} 字节`);
      }
      console.log(`${fp.file}  ${(st.size / 1048576).toFixed(2)} MiB`);
      console.log(
        `  顶点 ${fp.verts} / 面 ${fp.tris} / 贴图 ${fp.images} / 骨骼 ${fp.skins}` +
          (fp.compressed ? '  [meshopt 压缩，需解码]' : ''),
      );
      console.log(`  sha256 ${sha256File(f)}`);
      if (opts.expect) {
        const [v, t] = String(opts.expect).split(',').map((x) => Number(x.trim()));
        if (Number.isFinite(v) && v > 0 && fp.verts !== v) {
          throw new Error(`顶点数不符：期望 ${v}，实际 ${fp.verts}`);
        }
        if (Number.isFinite(t) && t > 0 && fp.tris !== t) {
          throw new Error(`面数不符：期望 ${t}，实际 ${fp.tris}`);
        }
      }
    } catch (e) {
      bad++;
      console.error(`✗ ${f}: ${e.message}`);
    }
  }
  if (bad) process.exitCode = 1;
}

async function main() {
  const argv = process.argv.slice(2);
  if (!argv.length || argv[0] === '-h' || argv[0] === '--help') return usage();

  const cmd = argv[0];
  const opts = {
    outDir: './out',
    waitMs: 35000,
    port: 9222,
    decode: false,
    concurrency: 2,
    json: false,
    expect: null,
    keywords: [],
  };
  const positional = [];

  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-o' || a === '--out') opts.outDir = argv[++i];
    else if (a === '--wait') opts.waitMs = Number(argv[++i]);
    else if (a === '--port') opts.port = Number(argv[++i]);
    else if (a === '--decode') opts.decode = true;
    else if (a === '--concurrency') opts.concurrency = Number(argv[++i]);
    else if (a === '--json') opts.json = true;
    else if (a === '--expect') opts.expect = argv[++i];
    else positional.push(a);
  }
  opts.keywords = positional;

  switch (cmd) {
    case 'list':
      return cmdList(opts);
    case 'capture':
      if (!positional[0]) return usage();
      return cmdCapture(positional[0], opts);
    case 'get':
      if (!positional[0]) return usage();
      return cmdGet(positional[0], opts);
    case 'batch':
      return cmdBatch(opts);
    case 'verify':
      return cmdVerify(positional, opts);
    default:
      usage();
      process.exit(1);
  }
}

main().catch((e) => {
  console.error('出错：', e.message);
  process.exit(1);
});
