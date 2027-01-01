'use strict';
/**
 * batch.js —— 批量导出（grab.js batch 的实现）
 *
 * 一次把浏览器里所有带独立地址的 Tripo 模型页按顺序刷新、拦截、下载：
 *   - 逐页串行（单页刷新期间浏览器只跑一个模型），页内多个链接并发下载；
 *   - 断点续传交给 lib/download.js；下载完再校验/解码/写清单；
 *   - 每处理完一个文件就原子更新 <out>/manifest.json，进程半路被杀也不丢进度；
 *   - 重跑时已存在的文件不重下，但仍会补做指纹、解码校验（上次可能只下了一半流程）。
 *
 * 所有外部动作都通过 deps 注入，测试可以完全离线跑。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { listPages } = require('./cdp');
const { isStudioPage, captureModelUrls, parseModelUrl } = require('./tripo-urls');
const { download, safeName } = require('./download');
const { fingerprint } = require('./glb');

const MANIFEST_NAME = 'manifest.json';
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** 挑出带独立模型地址的 Studio 页面，按关键词过滤并按 URL 去重 */
function selectPages(pages, keywords = []) {
  const seen = new Set();
  const out = [];
  for (const p of pages || []) {
    if (!p || !isStudioPage(p) || !UUID_RE.test(p.url)) continue;
    if (keywords.length && !keywords.some((k) => p.url.includes(k))) continue;
    if (seen.has(p.url)) continue;
    seen.add(p.url);
    out.push(p);
  }
  return out;
}

/** 流式算 SHA-256，避免大文件一次性读进内存 */
function sha256File(file) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(1 << 20);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex');
}

function readManifest(file) {
  try {
    const m = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (m && m.version === 1 && m.entries && typeof m.entries === 'object') return m;
  } catch {}
  return { version: 1, entries: {} };
}

function writeManifest(file, manifest) {
  manifest.updatedAt = new Date().toISOString();
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(manifest, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

async function pool(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await worker(items[i], i);
    }
  };
  const n = Math.min(Math.max(1, limit), items.length);
  await Promise.all(Array.from({ length: n }, run));
  return results;
}

async function defaultDecode(input, output, opts = {}) {
  const { decode } = require('../decode-meshopt.js');
  try {
    await decode(input, output, opts);
  } catch (e) {
    if (e && e.code === 'MODULE_NOT_FOUND') {
      throw new Error('缺少解码依赖：请先在仓库根目录执行 npm ci');
    }
    throw e;
  }
  return output;
}

/**
 * 处理单个模型直链：下载（或复用）→ 指纹 → 可选解码 → 写字段。
 * @returns {Promise<object>} manifest 条目（status: ok | skipped | failed）
 */
async function processUrl(u, ctx) {
  const { outDir, api, log, decode, previewGlbs } = ctx;
  const info = parseModelUrl(u);
  const name = safeName(u, `${info.uuid || 'model'}.${info.ext || 'bin'}`);
  const dest = path.join(outDir, name);
  const entry = { file: name, uuid: info.uuid || null, kind: info.kind, ext: info.ext || null };
  const failed = (message) => {
    log(`    ✗ ${name}  ${message}`);
    return { ...entry, status: 'failed', error: message };
  };

  if (fs.existsSync(dest)) {
    entry.status = 'skipped';
    entry.source = 'existing';
    log(`  = ${name}（已存在，校验并补齐解码）`);
  } else {
    try {
      const preview = previewGlbs && previewGlbs.get(u);
      if (preview) {
        fs.writeFileSync(dest, preview, { flag: 'wx' });
        previewGlbs.delete(u);
        entry.source = 'preview';
        log(`  ✓ ${name}  ${(preview.length / 1048576).toFixed(2)} MiB（浏览器预览）`);
      } else {
        const r = await api.download(u, dest);
        entry.source = 'download';
        log(`  ✓ ${name}  ${(r.bytes / 1048576).toFixed(2)} MiB${r.resumed ? '（续传完成）' : ''}`);
      }
    } catch (e) {
      return failed(e.message);
    }
    entry.status = 'ok';
  }

  try {
    entry.bytes = fs.statSync(dest).size;
    entry.sha256 = sha256File(dest);
    if (info.ext === 'glb') {
      const fp = api.fingerprint(dest);
      if (fp.bytes !== entry.bytes) {
        throw new Error(`GLB 不完整：头里写 ${fp.bytes} 字节，实际 ${entry.bytes} 字节`);
      }
      Object.assign(entry, {
        verts: fp.verts,
        tris: fp.tris,
        images: fp.images,
        skins: fp.skins,
        compressed: fp.compressed,
      });
      log(
        `    指纹: 顶点 ${fp.verts} / 面 ${fp.tris} / 贴图 ${fp.images} / 骨骼 ${fp.skins}` +
          (fp.compressed ? '  [meshopt 压缩]' : ''),
      );
      if (decode && fp.compressed) {
        const decodedName = name.replace(/\.glb$/i, '_decoded.glb');
        const decodedPath = path.join(outDir, decodedName);
        if (fs.existsSync(decodedPath)) {
          log(`    = ${decodedName}（已解码）`);
        } else {
          log(`    解码 meshopt → ${decodedName}`);
          await api.decodeFile(dest, decodedPath, { log: () => {} });
        }
        const dfp = api.fingerprint(decodedPath);
        if (dfp.compressed) throw new Error('解码结果仍带 meshopt 压缩');
        const diff = ['verts', 'tris', 'images', 'skins'].find((k) => dfp[k] !== fp[k]);
        if (diff) throw new Error(`解码前后 ${diff} 不一致（${fp[diff]} → ${dfp[diff]}）`);
        entry.decoded = decodedName;
        entry.decodedBytes = dfp.bytes;
        entry.decodedSha256 = sha256File(decodedPath);
        log(`    ✓ 解码完成 ${decodedName}  ${(dfp.bytes / 1048576).toFixed(2)} MiB`);
      }
    }
  } catch (e) {
    return failed(e.message);
  }
  entry.at = new Date().toISOString();
  return entry;
}

/**
 * @param {object} opts { outDir, waitMs, port, decode, concurrency, keywords, log }
 * @param {object} deps { listPages, capture, download, fingerprint, decodeFile } 测试注入用
 * @returns {Promise<{out:string, manifest:string, pages:number, ok:number, skipped:number, failed:number, entries:object[]}>}
 */
async function runBatch(opts = {}, deps = {}) {
  const outDir = opts.outDir || './out';
  const waitMs = Number.isFinite(Number(opts.waitMs)) ? Number(opts.waitMs) : 35000;
  const decode = !!opts.decode;
  const rawConcurrency = Math.floor(Number(opts.concurrency));
  const concurrency = Math.min(8, Math.max(1, Number.isFinite(rawConcurrency) ? rawConcurrency : 2));
  const keywords = opts.keywords || [];
  const log = opts.log || ((s) => console.log(s));
  const api = {
    listPages: deps.listPages || listPages,
    capture: deps.capture || captureModelUrls,
    download: deps.download || download,
    fingerprint: deps.fingerprint || fingerprint,
    decodeFile: deps.decodeFile || defaultDecode,
  };

  fs.mkdirSync(outDir, { recursive: true });
  const manifestPath = path.join(outDir, MANIFEST_NAME);
  const manifest = readManifest(manifestPath);
  const pages = selectPages(await api.listPages(opts.port), keywords);
  const summary = {
    out: path.resolve(outDir),
    manifest: path.resolve(manifestPath),
    pages: pages.length,
    ok: 0,
    skipped: 0,
    failed: 0,
    entries: [],
  };
  if (!pages.length) return summary;

  log(`共 ${pages.length} 个模型页面 · 每页等待 ${waitMs}ms · 并发下载 ${concurrency}\n`);
  const seen = new Set();

  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    log(`[${i + 1}/${pages.length}] ${page.url.slice(0, 140)}`);
    const previewGlbs = new Map();
    let urls;
    try {
      urls = await api.capture(page.url, { waitMs, port: opts.port, previewGlbs });
    } catch (e) {
      log(`  ✗ 拦截失败：${e.message}`);
      summary.failed++;
      summary.entries.push({ page: page.url, status: 'failed', error: e.message });
      continue;
    }

    const fresh = [];
    for (const u of urls || []) {
      if (seen.has(u)) continue;
      seen.add(u);
      fresh.push(u);
    }
    if (!fresh.length) {
      log('  没有拦到新的模型链接');
      continue;
    }
    log(`  拦到 ${fresh.length} 条链接`);

    const entries = await pool(fresh, concurrency, async (u) => {
      const entry = await processUrl(u, { outDir, api, log, decode, previewGlbs });
      manifest.entries[entry.file] = entry;
      writeManifest(manifestPath, manifest);
      return entry;
    });

    for (const entry of entries) {
      if (entry.status === 'ok') summary.ok++;
      else if (entry.status === 'skipped') summary.skipped++;
      else summary.failed++;
      summary.entries.push(entry);
    }
  }

  writeManifest(manifestPath, manifest);
  return summary;
}

module.exports = {
  MANIFEST_NAME,
  selectPages,
  sha256File,
  readManifest,
  writeManifest,
  processUrl,
  runBatch,
};
