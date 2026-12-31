'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { describe, fileStem, verify, decodeAndSave } = require('../gui/worker');
const { Document, NodeIO } = require('@gltf-transform/core');
const uuid = '12345678-1234-4321-abcd-123456789abc';
const page = {
  id: 'one',
  url: 'https://studio.tripo3d.ai/zh/3d-model/test-' + uuid,
  title: '角色3D模型: 原画',
};
test('同名标签页和切换后的地址具有独立标识', () => {
  const a = describe(page);
  assert.equal(a.title, '角色');
  assert.equal(a.uuid, uuid);
  assert.notEqual(a.key, describe({ ...page, id: 'two' }).key);
  assert.notEqual(a.key, describe({ ...page, url: page.url + '?v=2' }).key);
});
test('保存文件名不含 Windows 路径符号', () => {
  const name = fileStem('../角:色*?<>|"/', uuid);
  assert.equal(path.basename(name), name);
  assert.doesNotMatch(name, /[<>:"/\\|?*]/);
  assert.match(name, /12345678$/);
});
async function sample(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tripo-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const doc = new Document();
  const buf = doc.createBuffer();
  const a = doc
    .createAccessor()
    .setType('VEC3')
    .setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]))
    .setBuffer(buf);
  const indices = doc
    .createAccessor()
    .setType('SCALAR')
    .setArray(new Uint16Array([0, 1, 2]))
    .setBuffer(buf);
  const prim = doc.createPrimitive().setAttribute('POSITION', a).setIndices(indices);
  doc.createScene().addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(prim)));
  const file = path.join(dir, 'source.glb');
  await new NodeIO().write(file, doc);
  return { dir, file };
}
test('标准 GLB 自动跳过解码并保护同名文件', async (t) => {
  const { file, dir } = await sample(t);
  const orig = path.join(dir, '模型.glb');
  fs.writeFileSync(orig, 'existing');
  const r = await decodeAndSave(file, dir, '模型', new AbortController().signal);
  assert.equal(r.decoded, false);
  assert.equal(r.file, path.join(dir, '模型 (1).glb'));
  assert.equal(fs.readFileSync(orig, 'utf8'), 'existing');
  assert.equal(verify(r.file).tris, 1);
});
test('取消后不发布文件', async (t) => {
  const { file, dir } = await sample(t);
  const ctl = new AbortController();
  ctl.abort();
  await assert.rejects(decodeAndSave(file, dir, 'cancel', ctl.signal), { name: 'AbortError' });
  assert.deepEqual(fs.readdirSync(dir), ['source.glb']);
});
test('截断的 GLB 不会发布', async (t) => {
  const { file, dir } = await sample(t);
  fs.truncateSync(file, fs.statSync(file).size - 4);
  await assert.rejects(decodeAndSave(file, dir, 'bad', new AbortController().signal), /不完整/);
  assert.deepEqual(fs.readdirSync(dir), ['source.glb']);
});

test('Meshopt 压缩三角形通过 GUI 解码，输出保留几何数据', async (t) => {
  const { file, dir } = await sample(t);
  const { EXTMeshoptCompression } = require('@gltf-transform/extensions');
  const { MeshoptEncoder } = await import('meshoptimizer');
  await MeshoptEncoder.ready;
  const io = new NodeIO()
    .registerExtensions([EXTMeshoptCompression])
    .registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
  const doc = await io.read(file);
  doc.createExtension(EXTMeshoptCompression).setRequired(true);
  const packed = path.join(dir, '输入 文件.glb');
  await io.write(packed, doc);
  assert.equal(verify(packed).compressed, true);
  const result = await decodeAndSave(packed, dir, '输出 文件', new AbortController().signal);
  assert.equal(result.decoded, true);
  assert.equal(verify(result.file).compressed, false);
  const mesh = (await new NodeIO().read(result.file)).getRoot().listMeshes()[0];
  const primitive = mesh.listPrimitives()[0];
  assert.deepEqual(Array.from(primitive.getIndices().getArray()), [0, 1, 2]);
  assert.deepEqual(Array.from(primitive.getAttribute('POSITION').getArray()), [0, 0, 0, 1, 0, 0, 0, 1, 0]);
});
