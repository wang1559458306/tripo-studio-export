'use strict';

/**
 * download.test.js —— 本地 HTTP 服务模拟 CDN，验证续传 / 重试 / 失败语义
 * 跑: node --test test/download.test.js
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { download } = require('../lib/download');

const BODY = Buffer.alloc(200000);
for (let i = 0; i < BODY.length; i++) BODY[i] = (i * 31 + 7) & 0xff;

async function serve(t, handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${server.address().port}`;
}

function tmpdir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tripo-dl-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** 标准的分段响应：Range 起点合法回 206，越界回 416 */
function sendRange(req, res, body) {
  const range = req.headers.range;
  if (!range) {
    res.writeHead(200, { 'Content-Length': body.length });
    return res.end(body);
  }
  const m = /^bytes=(\d+)-$/.exec(range);
  const start = m ? Number(m[1]) : -1;
  if (start < 0 || start >= body.length) {
    res.writeHead(416, { 'Content-Range': `bytes */${body.length}` });
    return res.end();
  }
  res.writeHead(206, {
    'Content-Length': body.length - start,
    'Content-Range': `bytes ${start}-${body.length - 1}/${body.length}`,
  });
  res.end(body.subarray(start));
}

test('正常下载：落盘内容完整，不残留 .part', async (t) => {
  const base = await serve(t, (req, res) => {
    res.writeHead(200, { 'Content-Length': BODY.length });
    res.end(BODY);
  });
  const dir = tmpdir(t);
  const dest = path.join(dir, 'model.glb');
  const r = await download(`${base}/m.glb`, dest);
  assert.equal(r.bytes, BODY.length);
  assert.equal(r.resumed, false);
  assert.deepEqual(fs.readFileSync(dest), BODY);
  assert.equal(fs.existsSync(dest + '.part'), false);
});

test('已有 .part 时带 Range 续传，只补下剩余字节', async (t) => {
  let sawRange = '';
  const base = await serve(t, (req, res) => {
    sawRange = req.headers.range || '';
    sendRange(req, res, BODY);
  });
  const dir = tmpdir(t);
  const dest = path.join(dir, 'model.glb');
  const part = dest + '.part';
  fs.writeFileSync(part, BODY.subarray(0, 70000));

  const r = await download(`${base}/m.glb`, dest);
  assert.equal(sawRange, 'bytes=70000-');
  assert.equal(r.bytes, BODY.length);
  assert.equal(r.resumed, true);
  assert.deepEqual(fs.readFileSync(dest), BODY);
  assert.equal(fs.existsSync(part), false);
});

test('服务器忽略 Range 返回 200 时从头重下，不拼接旧 .part', async (t) => {
  const base = await serve(t, (req, res) => {
    res.writeHead(200, { 'Content-Length': BODY.length });
    res.end(BODY);
  });
  const dir = tmpdir(t);
  const dest = path.join(dir, 'model.glb');
  fs.writeFileSync(dest + '.part', Buffer.alloc(70000, 0xee)); // 垃圾前缀

  const r = await download(`${base}/m.glb`, dest);
  assert.equal(r.resumed, false);
  assert.equal(r.bytes, BODY.length);
  assert.deepEqual(fs.readFileSync(dest), BODY);
});

test('5xx 自动重试后成功', async (t) => {
  let hits = 0;
  const base = await serve(t, (req, res) => {
    hits++;
    if (hits === 1) {
      res.writeHead(503);
      return res.end('busy');
    }
    res.writeHead(200, { 'Content-Length': BODY.length });
    res.end(BODY);
  });
  const dir = tmpdir(t);
  const dest = path.join(dir, 'model.glb');
  const r = await download(`${base}/m.glb`, dest);
  assert.equal(hits, 2);
  assert.equal(r.bytes, BODY.length);
});

test('403 不重试并提示 auth_key 过期', async (t) => {
  let hits = 0;
  const base = await serve(t, (req, res) => {
    hits++;
    res.writeHead(403);
    res.end('forbidden');
  });
  const dir = tmpdir(t);
  await assert.rejects(download(`${base}/m.glb`, path.join(dir, 'model.glb')), /403.*auth_key/);
  assert.equal(hits, 1);
  assert.equal(fs.existsSync(path.join(dir, 'model.glb')), false);
});

test('连接中途断开：保留 .part，重试时从断点续传成功', async (t) => {
  const cut = 90000;
  let hits = 0;
  let secondRange = '';
  const base = await serve(t, (req, res) => {
    hits++;
    if (hits === 1) {
      res.writeHead(200, { 'Content-Length': BODY.length });
      res.write(BODY.subarray(0, cut), () => res.socket.destroy());
      return;
    }
    secondRange = req.headers.range || '';
    sendRange(req, res, BODY);
  });
  const dir = tmpdir(t);
  const dest = path.join(dir, 'model.glb');
  const r = await download(`${base}/m.glb`, dest);
  assert.equal(hits, 2);
  assert.match(secondRange, /^bytes=\d+-$/);
  assert.equal(r.resumed, true);
  assert.deepEqual(fs.readFileSync(dest), BODY);
});

test('重试耗尽仍失败：不产生成品，.part 留作下次续传', async (t) => {
  let hits = 0;
  const base = await serve(t, (req, res) => {
    hits++;
    res.writeHead(200, { 'Content-Length': BODY.length });
    res.write(BODY.subarray(0, 50000), () => res.socket.destroy());
  });
  const dir = tmpdir(t);
  const dest = path.join(dir, 'model.glb');
  await assert.rejects(download(`${base}/m.glb`, dest, { retries: 1 }), /连接中断|下载不完整/);
  assert.equal(hits, 2);
  assert.equal(fs.existsSync(dest), false);
  const partSize = fs.statSync(dest + '.part').size;
  assert.ok(partSize > 0 && partSize < BODY.length, `.part 应保留部分数据，实际 ${partSize}`);
});

test('416 且 .part 已等于总长：直接发布为成品', async (t) => {
  const base = await serve(t, (req, res) => sendRange(req, res, BODY));
  const dir = tmpdir(t);
  const dest = path.join(dir, 'model.glb');
  fs.writeFileSync(dest + '.part', BODY);

  const r = await download(`${base}/m.glb`, dest);
  assert.equal(r.bytes, BODY.length);
  assert.equal(r.resumed, true);
  assert.deepEqual(fs.readFileSync(dest), BODY);
  assert.equal(fs.existsSync(dest + '.part'), false);
});

test('416 且 .part 与文件对不上：删除坏 .part 后重下', async (t) => {
  let hits = 0;
  const base = await serve(t, (req, res) => {
    hits++;
    sendRange(req, res, BODY);
  });
  const dir = tmpdir(t);
  const dest = path.join(dir, 'model.glb');
  fs.writeFileSync(dest + '.part', Buffer.alloc(BODY.length + 100, 0x11)); // 比文件还长

  const r = await download(`${base}/m.glb`, dest);
  assert.ok(hits >= 2, '应先收到 416，再从头下');
  assert.equal(r.bytes, BODY.length);
  assert.deepEqual(fs.readFileSync(dest), BODY);
});

test('跟随相对 Location 重定向', async (t) => {
  const base = await serve(t, (req, res) => {
    if (req.url === '/redir') {
      res.writeHead(302, { Location: '/final/m.glb' });
      return res.end();
    }
    res.writeHead(200, { 'Content-Length': BODY.length });
    res.end(BODY);
  });
  const dir = tmpdir(t);
  const dest = path.join(dir, 'model.glb');
  const r = await download(`${base}/redir`, dest);
  assert.equal(r.bytes, BODY.length);
  assert.deepEqual(fs.readFileSync(dest), BODY);
});

test('AbortSignal 取消：抛 AbortError，不产生成品', async (t) => {
  const base = await serve(t, (req, res) => {
    res.writeHead(200, { 'Content-Length': BODY.length });
    res.write(BODY.subarray(0, 1000));
    // 故意不结束，等客户端取消
  });
  const dir = tmpdir(t);
  const dest = path.join(dir, 'model.glb');
  const ctl = new AbortController();
  const pending = download(`${base}/m.glb`, dest, { signal: ctl.signal, retries: 0 });
  setTimeout(() => ctl.abort(), 50);
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(fs.existsSync(dest), false);
});
