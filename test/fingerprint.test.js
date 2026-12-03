'use strict';
/**
 * fingerprint.test.js —— 用真实的 Tripo GLB 头验证指纹算法
 *
 * 跑: node test/fingerprint.test.js
 *
 * 这里用构造的假 GLB 头做单元测试（不需要真模型文件），
 * 验证 scanBufferForGlb 的三层校验逻辑和 fingerprint 的统计逻辑。
 */

const assert = require('assert');
const { scanBufferForGlb } = require('../lib/glb');

/** 构造一个最小合法 GLB */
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
  const jsonPad = Buffer.alloc((4 - (jsonBuf.length % 4)) % 4, 0x20);
  const jsonChunk = Buffer.concat([jsonBuf, jsonPad]);

  const binChunk = Buffer.alloc(verts * 12 + tris * 12, 0);
  const binPad = Buffer.alloc((4 - (binChunk.length % 4)) % 4, 0);
  const bin = Buffer.concat([binChunk, binPad]);

  const total = 12 + 8 + jsonChunk.length + 8 + bin.length;
  const head = Buffer.alloc(12);
  head.write('glTF', 0, 'ascii');
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(total, 8);

  const jHead = Buffer.alloc(8);
  jHead.writeUInt32LE(jsonChunk.length, 0);
  jHead.writeUInt32LE(0x4e4f534a, 4); // 'JSON'

  const bHead = Buffer.alloc(8);
  bHead.writeUInt32LE(bin.length, 0);
  bHead.writeUInt32LE(0x004e4942, 4); // 'BIN\0'

  return Buffer.concat([head, jHead, jsonChunk, bHead, bin]);
}

let pass = 0;
let fail = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
    pass++;
  } catch (e) {
    console.log(`  ✗ ${name}`);
    console.log(`      ${e.message}`);
    fail++;
  }
}

console.log('\nscanBufferForGlb 测试\n');

test('能在纯 GLB 里找到自己', () => {
  const glb = makeGlb({ verts: 1000, tris: 500 });
  const hits = scanBufferForGlb(glb, 100);
  assert.strictEqual(hits.length, 1);
  assert.strictEqual(hits[0].offset, 0);
  assert.strictEqual(hits[0].blob.length, glb.length);
});

test('能在垃圾前缀里定位 GLB', () => {
  const glb = makeGlb({ verts: 1000, tris: 500 });
  const junk = Buffer.alloc(5000, 0xab);
  const combined = Buffer.concat([junk, glb]);
  const hits = scanBufferForGlb(combined, 100);
  assert.strictEqual(hits.length, 1);
  assert.strictEqual(hits[0].offset, 5000);
});

test('能在 GLB 后面跟垃圾的情况下还原', () => {
  const glb = makeGlb({ verts: 1000, tris: 500 });
  const combined = Buffer.concat([glb, Buffer.alloc(3000, 0xcd)]);
  const hits = scanBufferForGlb(combined, 100);
  assert.strictEqual(hits.length, 1);
  assert.strictEqual(hits[0].blob.length, glb.length);
});

test('拒绝版本号错误的伪 GLB', () => {
  const bad = makeGlb({ verts: 100, tris: 50 });
  bad.writeUInt32LE(3, 4); // 版本改成 3
  const hits = scanBufferForGlb(bad, 10);
  assert.strictEqual(hits.length, 0, '版本不是 2 应该被拒绝');
});

test('拒绝声明长度超出实际数据的截断 GLB', () => {
  const glb = makeGlb({ verts: 1000, tris: 500 });
  const truncated = glb.slice(0, glb.length - 100);
  const hits = scanBufferForGlb(truncated, 10);
  assert.strictEqual(hits.length, 0, '截断的应该被拒绝');
});

test('拒绝 JSON chunk 不可解析的假 GLB', () => {
  const fake = Buffer.alloc(2000, 0);
  fake.write('glTF', 0, 'ascii');
  fake.writeUInt32LE(2, 4);
  fake.writeUInt32LE(2000, 8);
  fake.writeUInt32LE(100, 12); // JSON 长度 100
  fake.writeUInt32LE(0x4e4f534a, 16);
  // JSON 区域全是 0，parse 会失败
  const hits = scanBufferForGlb(fake, 10);
  assert.strictEqual(hits.length, 0, 'JSON 不合法应该被拒绝');
});

test('minBytes 过滤掉小碎片', () => {
  const small = makeGlb({ verts: 10, tris: 5 });
  const hits = scanBufferForGlb(small, 1024 * 1024);
  assert.strictEqual(hits.length, 0, '小于 minBytes 应该被过滤');
});

test('能在一个 buffer 里找到多个 GLB', () => {
  const a = makeGlb({ verts: 500, tris: 250 });
  const b = makeGlb({ verts: 800, tris: 400 });
  const combined = Buffer.concat([a, Buffer.alloc(100, 0), b]);
  const hits = scanBufferForGlb(combined, 100);
  assert.strictEqual(hits.length, 2, `应该找到 2 个，实际 ${hits.length}`);
});

console.log('\nfingerprint 测试\n');

// fingerprint 需要真实文件，这里用临时文件测
const fs = require('fs');
const os = require('os');
const path = require('path');
const { fingerprint } = require('../lib/glb');

test('能正确统计顶点/面数', () => {
  const glb = makeGlb({ verts: 1930088, tris: 1930088 / 3 });
  const tmp = path.join(os.tmpdir(), `fp-test-${Date.now()}.glb`);
  fs.writeFileSync(tmp, glb);
  try {
    const fp = fingerprint(tmp);
    assert.strictEqual(fp.verts, 1930088, `顶点应为 1930088，实际 ${fp.verts}`);
    assert.strictEqual(fp.tris, Math.floor(1930088 / 3), `面数不符，实际 ${fp.tris}`);
    assert.strictEqual(fp.meshes, 1);
    assert.strictEqual(fp.skins, 0);
  } finally {
    fs.unlinkSync(tmp);
  }
});

test('能读出 skins 数量（判断有无骨骼）', () => {
  const glb = makeGlb({
    verts: 1000,
    tris: 500,
    extra: {
      skins: [{ joints: [0] }],
      images: [{ uri: 'a.png' }, { uri: 'b.png' }],
    },
  });
  const tmp = path.join(os.tmpdir(), `fp-test2-${Date.now()}.glb`);
  fs.writeFileSync(tmp, glb);
  try {
    const fp = fingerprint(tmp);
    assert.strictEqual(fp.skins, 1, '应该检测到 1 个 skin');
    assert.strictEqual(fp.images, 2, '应该检测到 2 张图');
  } finally {
    fs.unlinkSync(tmp);
  }
});

console.log(`\n结果: ${pass} 通过, ${fail} 失败\n`);
process.exit(fail ? 1 : 0);
