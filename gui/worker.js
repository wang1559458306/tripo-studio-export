'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const { listPages, connect, evaluate, sleep } = require('../lib/cdp');
const { isStudioPage, trackPreviewGlbs, readPreviewGlb, parseModelUrl } = require('../lib/tripo-urls');
const { fingerprint, readGlbJson } = require('../lib/glb');
const port = 9222;
const uuidPattern = /[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/i;
const send = (message) => require.main === module && process.stdout.write(JSON.stringify(message) + '\n');
const stage = (step, text) => send({ type: 'stage', step, text });

function describe(page) {
  const url = new URL(page.url);
  const uuid = (page.url.match(uuidPattern) || [])[0] || '';
  const title = (page.title || '')
    .split(/\s+[|｜]\s+|3D模型[:：]/i)[0]
    .trim()
    .slice(0, 64);
  const model = /\/3d-model\//.test(url.pathname);
  const key = createHash('sha256')
    .update(page.id + '\n' + page.url)
    .digest('hex');
  return { key, uuid, host: url.hostname, title: title || (model ? '未命名模型' : 'Tripo 工作台'), model };
}

async function tabs() {
  return (await listPages(port)).filter(isStudioPage).filter((p) => uuidPattern.test(p.url));
}

async function selected(key) {
  const page = (await tabs()).find((t) => describe(t).key === key);
  if (!page) throw Error('原标签页已关闭或切换了模型，请重新选择。');
  const session = await connect(page);
  try {
    if ((await evaluate(session, 'location.href')) !== page.url) throw Error('页面已切换，请重新选择。');
    return { page, session };
  } catch (e) {
    session.close();
    throw e;
  }
}

// 只在所选的模型标签页中读取画布位置和公开的网格统计。
function inspectPage() {
  const lines = (document.body?.innerText || '').split(/\n/).map((s) => s.trim());
  const count = (re) => {
    const i = lines.findIndex((t) => re.test(t));
    return i < 0 ? 0 : Number((lines[i + 1] || '').replace(/[,，\s]/g, '')) || 0;
  };
  const rect = Array.from(document.querySelectorAll('canvas'), (el) => el.getBoundingClientRect())
    .filter(
      (r) =>
        r.width > 180 &&
        r.height > 140 &&
        r.bottom > 0 &&
        r.right > 0 &&
        r.top < innerHeight &&
        r.left < innerWidth,
    )
    .sort((a, b) => b.width * b.height - a.width * a.height)[0];
  let clip = null;
  if (rect) {
    const x = Math.max(0, rect.left),
      y = Math.max(0, rect.top);
    const width = Math.min(innerWidth, rect.right) - x,
      height = Math.min(innerHeight, rect.bottom) - y;
    if (width > 160 && height > 120)
      clip = { x: x + scrollX, y: y + scrollY, width, height, scale: Math.min(1, 640 / width, 450 / height) };
  }
  return {
    clip,
    tris: count(/^(面|Faces|Triangles)$/i),
    verts: count(/^(顶点|Vertices)$/i),
    challenge: /请稍候|Just a moment|安全验证/i.test(document.title),
  };
}

async function inspect(session) {
  return evaluate(session, '(' + inspectPage.toString() + ')()');
}

async function preview(key) {
  const { session } = await selected(key);
  try {
    const meta = await inspect(session);
    let image = '';
    if (meta.clip) {
      const shot = await session.send('Page.captureScreenshot', {
        format: 'jpeg',
        quality: 80,
        clip: meta.clip,
        captureBeyondViewport: false,
      });
      image = shot.data;
    }
    return { type: 'preview', key, image, tris: meta.tris, verts: meta.verts, challenge: meta.challenge };
  } finally {
    session.close();
  }
}

function fileStem(title, uuid) {
  const clean = title
    .normalize('NFC')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/[.\s]+$/g, '')
    .trim();
  return (
    Array.from(clean || 'Tripo')
      .slice(0, 32)
      .join('') +
    '_' +
    (uuid || 'model').slice(0, 8)
  );
}

function publish(file, dir, base) {
  for (let i = 0; i < 10000; i++) {
    const dest = path.join(dir, base + (i ? ' (' + i + ')' : '') + '.glb');
    try {
      fs.copyFileSync(file, dest, fs.constants.COPYFILE_EXCL);
      return dest;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
  throw Error('同名文件过多，请选择其他目录。');
}

function verify(file) {
  const fp = fingerprint(file);
  if (fp.bytes !== fs.statSync(file).size || !fp.verts || !fp.meshes)
    throw Error('模型不完整，请等待网页预览加载完成后重试。');
  const { json } = readGlbJson(file);
  if ([...(json.buffers || []), ...(json.images || [])].some((v) => v.uri && !v.uri.startsWith('data:')))
    throw Error('该模型包含外部文件，无法作为独立 GLB 安全解码。');
  return fp;
}

async function decodeAndSave(file, dir, base, signal) {
  const fp = verify(file);
  let output = file;
  if (fp.compressed) {
    stage(3, '正在解码 Meshopt 压缩模型…');
    output = path.join(path.dirname(file), 'decoded.glb');
    const cli = path.resolve(__dirname, '../decode-meshopt.js');
    try {
      await promisify(execFile)(process.execPath, [cli, file, output], {
        windowsHide: true,
        signal,
        timeout: 300000,
      });
    } catch (e) {
      if (signal.aborted) throw e;
      throw Error('自动解码失败，请检查磁盘空间和解码组件。');
    }
  } else stage(3, '已是标准 GLB，正在检查文件…');
  signal.throwIfAborted();
  const result = verify(output);
  if (result.compressed || ['verts', 'tris', 'images', 'skins'].some((k) => fp[k] !== result[k]))
    throw Error('解码后的模型数据不一致，已停止保存。');
  stage(4, '正在保存已校验的 GLB 文件…');
  const dest = publish(output, dir, base);
  return {
    type: 'done',
    file: dest,
    verts: result.verts,
    tris: result.tris,
    bytes: result.bytes,
    decoded: fp.compressed,
  };
}

async function exportModel(key, dir, signal) {
  stage(1, '正在确认所选模型…');
  fs.mkdirSync(dir, { recursive: true });
  fs.accessSync(dir, fs.constants.W_OK);
  const { page, session } = await selected(key);
  const info = describe(page);
  const abort = () => session.close();
  signal.addEventListener('abort', abort, { once: true });
  let temp;
  try {
    signal.throwIfAborted();
    const meta = await inspect(session);
    if (meta.challenge) throw Error('请先在专用 Edge 窗口完成网站验证。');
    if (!info.uuid) throw Error('请先打开带独立地址的模型详情页。');
    temp = fs.mkdtempSync(path.join(dir, '.tripo-'));
    const input = path.join(temp, 'source.glb');
    const files = trackPreviewGlbs(session);
    await session.send('Network.enable', { maxTotalBufferSize: 260000000, maxResourceBufferSize: 200000000 });
    await session.send('Page.enable');
    stage(2, '正在刷新所选标签页并下载模型…');
    await session.send('Page.reload', { ignoreCache: false });
    const start = Date.now();
    let lastReport = 0,
      match = null;
    const checked = new Set();
    while (Date.now() - start < 100000) {
      signal.throwIfAborted();
      if (session.ws.readyState !== WebSocket.OPEN) throw Error('模型标签页已关闭，请重新打开。');
      const elapsed = Math.floor((Date.now() - start) / 1000);
      if (elapsed >= lastReport + 5) {
        lastReport = elapsed;
        stage(2, '等待模型加载 · ' + elapsed + ' 秒');
        const current = await inspect(session).catch(() => null);
        if (current?.challenge) throw Error('请在专用 Edge 完成网站验证，再重新下载。');
      }
      for (const [url, rid] of files) {
        if (checked.has(rid)) continue;
        const asset = parseModelUrl(url);
        if (!meta.verts && !meta.tris && asset.uuid !== info.uuid) {
          const loaded = await inspect(session).catch(() => null);
          if (!loaded || (!loaded.verts && !loaded.tris)) continue;
          meta.verts = loaded.verts;
          meta.tris = loaded.tris;
        }
        checked.add(rid);
        const data = await readPreviewGlb(session, rid).catch(() => null);
        if (!data) continue;
        fs.writeFileSync(input, data);
        const fp = verify(input);
        if ((meta.verts && fp.verts !== meta.verts) || (meta.tris && fp.tris !== meta.tris)) continue;
        match = fp;
        break;
      }
      if (match) break;
      await sleep(350);
    }
    if (!match)
      throw Error(
        checked.size
          ? '没有找到与选中模型面数、顶点数一致的 GLB。'
          : '未收到可用的 GLB，请在专用 Edge 确认模型能正常预览后重试。',
      );
    if ((await evaluate(session, 'location.href')) !== page.url)
      throw Error('下载期间页面已切换，请重新选择。');
    session.close();
    return await decodeAndSave(input, dir, fileStem(info.title, info.uuid), signal);
  } finally {
    signal.removeEventListener('abort', abort);
    session.close();
    if (temp) fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
  }
}

let running = null,
  scanning = false;
async function handle(msg) {
  if (msg.cmd === 'cancel') return running?.abort();
  if (running) return;
  if (msg.cmd === 'scan') {
    if (scanning) return;
    scanning = true;
    try {
      send({ type: 'tabs', online: true, items: (await tabs()).map(describe) });
    } catch {
      send({ type: 'tabs', online: false, items: [] });
    } finally {
      scanning = false;
    }
  } else if (msg.cmd === 'preview') {
    try {
      send(await preview(msg.key));
    } catch {
      send({ type: 'preview', key: msg.key, image: '' });
    }
  } else if (msg.cmd === 'get') {
    running = new AbortController();
    try {
      send(await exportModel(msg.key, msg.dir, running.signal));
    } catch (e) {
      let reason = e.message;
      if (e.code === 'ENOSPC') reason = '磁盘空间不足，请选择其他目录。';
      else if (['EACCES', 'EPERM', 'ENOENT', 'ENAMETOOLONG'].includes(e.code))
        reason = '无法写入保存位置，请更换目录。';
      else if (e.code === 'ECONNREFUSED') reason = '请先打开专用 Edge 窗口。';
      else if (!/[\u4e00-\u9fff]/.test(reason)) reason = '未能读取完整模型，请确认页面已加载并重试。';
      send({ type: 'error', text: running.signal.aborted ? '已取消下载。' : reason });
    } finally {
      running = null;
    }
  }
}
if (require.main === module) {
  const reader = require('node:readline').createInterface({ input: process.stdin });
  reader.on('line', (line) => {
    try {
      handle(JSON.parse(line)).catch(() => send({ type: 'error', text: '操作失败，请重试。' }));
    } catch {}
  });
  reader.on('close', () => {
    running?.abort();
    process.exitCode = 0;
  });
}
module.exports = { describe, fileStem, verify, decodeAndSave, handle, publish };
