'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const execFile = require('node:util').promisify(require('node:child_process').execFile);
const { isStudioPage, parseModelUrl, RE_MODEL_URL } = require('../lib/tripo-urls');
const { pickPage } = require('../lib/cdp');

const uuid = '12345678-1234-4321-abc0-123456789abc';
const ai = 'https://studio.tripo3d.ai/zh/3d-model/test-' + uuid;
const com = 'https://studio.tripo3d.com/workspace/generate?model=' + uuid;
const unrelated = 'https://example.org/?next=' + ai;

async function mockBrowser(t, urls) {
  const pages = urls.map((url) => ({ type: 'page', url }));
  const server = http.createServer((req, res) => {
    res.end(JSON.stringify(req.url === '/json/version' ? { Browser: 'Test' } : pages));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return server.address().port;
}

test('仅识别两个 Studio 站点，排除网址参数、相似域名和非网页地址', () => {
  for (const url of [ai, com, 'https://STUDIO.TRIPO3D.AI/workspace/generate']) {
    assert.ok(isStudioPage({ url }));
  }
  for (const url of [unrelated, 'https://studio.tripo3d.ai.example.org/', 'about:blank', 'bad url']) {
    assert.ok(!isStudioPage({ url }));
  }
});

test('list 从中文模型页和工作区提取模型编号', async (t) => {
  const port = await mockBrowser(t, [unrelated, ai, com]);
  const { stdout } = await execFile(process.execPath, [
    path.join(__dirname, '..', 'grab.js'),
    'list',
    '--port',
    String(port),
  ]);
  assert.equal(stdout.split('uuid=' + uuid).length - 1, 2);
  assert.ok(stdout.includes(ai) && stdout.includes(com));
  assert.ok(!stdout.includes('example.org'));
});

test('按编号前八位选中正确的 Studio 标签页', async (t) => {
  const port = await mockBrowser(t, [unrelated, ai]);
  assert.equal((await pickPage(uuid.slice(0, 8), port, isStudioPage)).url, ai);
});

test('跨站同编号要求明确站点，完整网址能分别选择', async (t) => {
  const port = await mockBrowser(t, [ai, com]);
  await assert.rejects(pickPage(uuid, port, isStudioPage), /多个站点/);
  for (const url of [ai, com]) {
    assert.equal((await pickPage(url, port, isStudioPage)).url, url);
  }
});

test('两个域名的标准模型文件名均可解析', () => {
  for (const domain of ['ai', 'com']) {
    const url = `https://studio.cdn.tripo3d.${domain}/tripo_model_${uuid}_meshopt.glb`;
    assert.ok(RE_MODEL_URL.test(url));
    assert.equal(parseModelUrl(url).uuid, uuid);
  }
});

test('仅保留成功加载的 Tripo GLB 响应，排除失败或不相关的请求', () => {
  const { EventEmitter } = require('node:events');
  const { trackPreviewGlbs } = require('../lib/tripo-urls');
  const session = new EventEmitter();
  const complete = trackPreviewGlbs(session);
  const url = 'https://studio.cdn.tripo3d.ai/tripo_pbr_model_' + uuid + '_meshopt.glb';
  for (const [requestId, status, address] of [
    ['a', 403, url],
    ['b', 200, url.replace('tripo3d.ai', 'example.org')],
    ['c', 200, url],
    ['d', 200, url],
  ]) {
    session.emit('Network.responseReceived', { requestId, response: { status, url: address } });
    session.emit(requestId === 'd' ? 'Network.loadingFailed' : 'Network.loadingFinished', { requestId });
  }
  assert.deepEqual([...complete], [[url, 'c']]);
});

test('保留完整的 GLB 数据，拒绝截断的预览', async () => {
  const { readPreviewGlb } = require('../lib/tripo-urls');
  const bytes = Buffer.alloc(24);
  bytes.write('glTF');
  bytes.writeUInt32LE(2, 4);
  bytes.writeUInt32LE(bytes.length, 8);
  const session = { send: async () => ({ base64Encoded: true, body: bytes.toString('base64') }) };
  assert.deepEqual(await readPreviewGlb(session, 'a'), bytes);
  bytes.writeUInt32LE(98, 8);
  assert.equal(await readPreviewGlb(session, 'a'), null);
});
