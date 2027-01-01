'use strict';

/**
 * batch.test.js —— 批量导出 / 离线校验测试（全离线，本地 HTTP 模拟 CDN）
 * 跑: node --test test/batch.test.js
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { runBatch, selectPages, sha256File } = require('../lib/batch');
const { fingerprint } = require('../lib/glb');

const exec = promisify(execFile);
const GRAB = path.join(__dirname, '..', 'grab.js');

const uuidA = '11111111-1111-4111-8111-111111111111';
const uuidB = '22222222-2222-4222-8222-222222222222';
const uuidC = '33333333-3333-4333-8333-333333333333';
const uuidD = '44444444-4444-4444-8444-444444444444';
const uuidE = '55555555-5555-4555-8555-555555555555';

const pageA = { type: 'page', url: `https://studio.tripo3d.ai/zh/3d-model/a-${uuidA}` };
const pageB = { type: 'page', url: `https://studio.tripo3d.com/workspace/generate?model=${uuidB}` };

/** 最小合法 GLB（与 fingerprint.test.js 同一个构造思路） */
function makeGlb({ verts = 100, tris = 50, extra = {} } = {}) {
  const json = {
    asset: { version: '2.0' },
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, mode: 4 }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: verts, type: 'VEC3' },
      { bufferView: 1, componentType: 5125, count: tris * 3, type: 'SCALAR' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: verts * 12 },
      { buffer: 0, byteOffset: verts * 12, byteLength: tris * 12 },
    ],
    buffers: [{ byteLength: verts * 12 + tris * 12 }],
    ...extra,
  };
  const jsonBuf = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonChunk = Buffer.concat([jsonBuf, Buffer.alloc((4 - (jsonBuf.length % 4)) % 4, 0x20)]);
  const binChunk = Buffer.alloc(verts * 12 + tris * 12 + 4, 0);
  const total = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
  const head = Buffer.alloc(12);
  head.write('glTF', 0, 'ascii');
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(total, 8);
  const jHead = Buffer.alloc(8);
  jHead.writeUInt32LE(jsonChunk.length, 0);
  jHead.writeUInt32LE(0x4e4f534a, 4);
  const bHead = Buffer.alloc(8);
  bHead.writeUInt32LE(binChunk.length, 0);
  bHead.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([head, jHead, jsonChunk, bHead, binChunk]);
}

async function serveFiles(t, files) {
  const hits = new Map();
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(req.url.split('?')[0].split('/').pop() || '');
    hits.set(name, (hits.get(name) || 0) + 1);
    const body = files[name];
    if (!body) {
      res.writeHead(404);
      return res.end('not found');
    }
    res.writeHead(200, { 'Content-Length': body.length });
    res.end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { base: `http://127.0.0.1:${server.address().port}`, hits };
}

function tmpdir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tripo-batch-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fakeDeps(pages, captures) {
  return {
    listPages: async () => pages,
    capture: async (pageUrl) => captures[pageUrl] || [],
  };
}

test('selectPages 只保留带独立模型地址的 Studio 页面，支持关键词与去重', () => {
  const pages = [
    pageA,
    pageB,
    { ...pageA }, // 同地址重复标签页
    { type: 'page', url: 'https://studio.tripo3d.ai/workspace/generate' }, // 无 uuid
    { type: 'page', url: 'https://example.org/?x=' + pageA.url }, // 非 Studio
    { type: 'page', url: 'about:blank' },
  ];
  const all = selectPages(pages);
  assert.deepEqual(all.map((p) => p.url), [pageA.url, pageB.url]);
  assert.deepEqual(selectPages(pages, [uuidB]).map((p) => p.url), [pageB.url]);
  assert.deepEqual(selectPages(pages, ['不存在']), []);
});

test('批量导出：跨页去重、落盘、指纹与 manifest 一次写全', async (t) => {
  const nameModel = `tripo_model_${uuidA}_meshopt.glb`;
  const namePbr = `tripo_pbr_model_${uuidB}_meshopt.glb`;
  const files = {
    [nameModel]: makeGlb({ verts: 300, tris: 100 }),
    [namePbr]: makeGlb({ verts: 600, tris: 200 }),
  };
  const { base, hits } = await serveFiles(t, files);
  const urlModel = `${base}/cdn/${nameModel}`;
  const urlPbr = `${base}/cdn/${namePbr}`;
  const out = tmpdir(t);
  const lines = [];

  const summary = await runBatch(
    { outDir: out, waitMs: 0, concurrency: 2, log: (s) => lines.push(s) },
    fakeDeps([pageA, pageB], {
      [pageA.url]: [urlModel, urlPbr],
      [pageB.url]: [urlPbr, urlModel], // 与上页重复
    }),
  );

  assert.equal(summary.pages, 2);
  assert.equal(summary.ok, 2);
  assert.equal(summary.skipped, 0);
  assert.equal(summary.failed, 0);
  assert.equal(hits.get(nameModel), 1, '重复链接只应下载一次');
  assert.equal(hits.get(namePbr), 1);

  for (const [name, verts, tris] of [[nameModel, 300, 100], [namePbr, 600, 200]]) {
    const dest = path.join(out, name);
    assert.deepEqual(fs.readFileSync(dest), files[name]);
    const entry = summary.entries.find((e) => e.file === name);
    assert.equal(entry.status, 'ok');
    assert.equal(entry.verts, verts);
    assert.equal(entry.tris, tris);
    assert.equal(entry.source, 'download');
    assert.equal(entry.sha256, sha256File(dest));
    assert.equal(entry.bytes, files[name].length);
  }
  assert.equal(summary.entries.find((e) => e.file === nameModel).uuid, uuidA);
  assert.equal(summary.entries.find((e) => e.file === namePbr).kind, 'pbr');

  const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  assert.equal(manifest.version, 1);
  assert.deepEqual(Object.keys(manifest.entries).sort(), [nameModel, namePbr].sort());
  assert.equal(manifest.entries[nameModel].sha256, sha256File(path.join(out, nameModel)));
  assert.equal(fs.existsSync(path.join(out, 'manifest.json.tmp')), false);
});

test('重跑：已存在的文件不重下，标记 skipped 且不再打 CDN', async (t) => {
  const name = `tripo_model_${uuidA}_meshopt.glb`;
  const files = { [name]: makeGlb({ verts: 30, tris: 10 }) };
  const { base, hits } = await serveFiles(t, files);
  const out = tmpdir(t);
  const deps = fakeDeps([pageA], { [pageA.url]: [`${base}/cdn/${name}`] });

  const first = await runBatch({ outDir: out, waitMs: 0, log: () => {} }, deps);
  assert.equal(first.ok, 1);

  const second = await runBatch({ outDir: out, waitMs: 0, log: () => {} }, deps);
  assert.equal(second.ok, 0);
  assert.equal(second.skipped, 1);
  assert.equal(second.failed, 0);
  assert.equal(second.entries[0].status, 'skipped');
  assert.equal(second.entries[0].verts, 30);
  assert.equal(hits.get(name), 1, '第二次不应再请求 CDN');
});

test('单条 404 只记该条失败，其余照常完成；.part 不残留成品', async (t) => {
  const okName = `tripo_model_${uuidA}_meshopt.glb`;
  const badName = `tripo_rigging_${uuidC}_meshopt.glb`;
  const files = { [okName]: makeGlb({ verts: 10, tris: 3 }) };
  const { base } = await serveFiles(t, files);
  const out = tmpdir(t);

  const summary = await runBatch(
    { outDir: out, waitMs: 0, log: () => {} },
    fakeDeps([pageA], { [pageA.url]: [`${base}/cdn/${okName}`, `${base}/cdn/${badName}`] }),
  );
  assert.equal(summary.ok, 1);
  assert.equal(summary.failed, 1);
  const bad = summary.entries.find((e) => e.file === badName);
  assert.equal(bad.status, 'failed');
  assert.match(bad.error, /HTTP 404/);
  assert.equal(fs.existsSync(path.join(out, badName)), false);
  assert.equal(fs.existsSync(path.join(out, okName)), true);
  const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  assert.equal(manifest.entries[badName].status, 'failed');
});

test('已存在但被截断的 GLB 不会冒充成功，记为失败', async (t) => {
  const name = `tripo_texture_${uuidD}_meshopt.glb`;
  const out = tmpdir(t);
  const good = makeGlb({ verts: 50, tris: 20 });
  fs.writeFileSync(path.join(out, name), good.subarray(0, good.length - 160));

  const summary = await runBatch(
    { outDir: out, waitMs: 0, log: () => {} },
    fakeDeps([pageA], { [pageA.url]: [`http://127.0.0.1:1/cdn/${name}`] }),
  );
  assert.equal(summary.ok + summary.skipped, 0);
  assert.equal(summary.failed, 1);
  assert.equal(summary.entries[0].status, 'failed');
  assert.match(summary.entries[0].error, /不完整/);
});

test('--decode：meshopt 压缩 GLB 自动解码并校验前后几何一致', async (t) => {
  const { Document, NodeIO } = require('@gltf-transform/core');
  const { EXTMeshoptCompression } = require('@gltf-transform/extensions');
  const { MeshoptEncoder } = await import('meshoptimizer');
  await MeshoptEncoder.ready;

  const dir = tmpdir(t);
  const doc = new Document();
  const buf = doc.createBuffer();
  const pos = doc
    .createAccessor()
    .setType('VEC3')
    .setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]))
    .setBuffer(buf);
  const idx = doc
    .createAccessor()
    .setType('SCALAR')
    .setArray(new Uint16Array([0, 1, 2]))
    .setBuffer(buf);
  const prim = doc.createPrimitive().setAttribute('POSITION', pos).setIndices(idx);
  doc.createScene().addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(prim)));
  const plain = path.join(dir, 'plain.glb');
  await new NodeIO().write(plain, doc);
  const enc = new NodeIO()
    .registerExtensions([EXTMeshoptCompression])
    .registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
  const packedDoc = await enc.read(plain);
  packedDoc.createExtension(EXTMeshoptCompression).setRequired(true);
  const packed = Buffer.from(await enc.writeBinary(packedDoc));

  const name = `tripo_pbr_model_${uuidE}_meshopt.glb`;
  const { base } = await serveFiles(t, { [name]: packed });
  const out = tmpdir(t);
  const deps = fakeDeps([pageA], { [pageA.url]: [`${base}/cdn/${name}`] });

  const run = await runBatch({ outDir: out, waitMs: 0, decode: true, log: () => {} }, deps);
  assert.equal(run.ok, 1);
  assert.equal(run.failed, 0);
  const entry = run.entries[0];
  assert.equal(entry.compressed, true);
  assert.equal(entry.decoded, name.replace(/\.glb$/i, '_decoded.glb'));
  assert.equal(entry.verts, 3);
  const decodedPath = path.join(out, entry.decoded);
  const dfp = fingerprint(decodedPath);
  assert.equal(dfp.compressed, false);
  assert.equal(dfp.verts, 3);
  assert.equal(dfp.tris, 1);
  assert.equal(entry.decodedSha256, sha256File(decodedPath));

  const mtime = fs.statSync(decodedPath).mtimeMs;
  const again = await runBatch({ outDir: out, waitMs: 0, decode: true, log: () => {} }, deps);
  assert.equal(again.skipped, 1);
  assert.equal(again.failed, 0);
  assert.equal(fs.statSync(decodedPath).mtimeMs, mtime, '已解码文件不应重写');
});

async function mockList(t, pages) {
  const server = http.createServer((req, res) => {
    res.end(JSON.stringify(req.url === '/json/version' ? { Browser: 'Test' } : pages));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  return server.address().port;
}

test('CLI batch：没有模型页面时退出码 1 并提示', async (t) => {
  const port = await mockList(t, [{ type: 'page', url: 'https://studio.tripo3d.ai/workspace/generate' }]);
  const out = tmpdir(t);
  await assert.rejects(
    exec(process.execPath, [GRAB, 'batch', '--port', String(port), '-o', out, '--wait', '0']),
    (e) => e.code === 1 && /没有找到带独立模型地址/.test(e.stderr),
  );
});

test('CLI verify：正常 GLB 退出码 0，截断与 --expect 不符退出码 1', async (t) => {
  const dir = tmpdir(t);
  const good = path.join(dir, 'tripo_model_ok.glb');
  fs.writeFileSync(good, makeGlb({ verts: 120, tris: 40 }));

  const okRes = await exec(process.execPath, [GRAB, 'verify', good]);
  assert.match(okRes.stdout, /顶点 120 \/ 面 40/);
  assert.match(okRes.stdout, new RegExp(sha256File(good)));

  const expectOk = await exec(process.execPath, [GRAB, 'verify', good, '--expect', '120,40']);
  assert.equal(expectOk.stderr, '');

  await assert.rejects(
    exec(process.execPath, [GRAB, 'verify', good, '--expect', '999,40']),
    (e) => e.code === 1 && /顶点数不符/.test(e.stderr),
  );

  const bad = path.join(dir, 'tripo_model_bad.glb');
  fs.writeFileSync(bad, fs.readFileSync(good).subarray(0, fs.statSync(good).size - 100));
  await assert.rejects(
    exec(process.execPath, [GRAB, 'verify', bad]),
    (e) => e.code === 1 && /不完整/.test(e.stderr),
  );
});
