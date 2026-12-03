'use strict';
/**
 * glb.js —— 纯 Node 读 GLB 头，用来统计面数/顶点/贴图数，判断"是不是我要的模型"
 *
 * 为什么需要这个：
 *   Tripo 页面左上角显示 "面 1930088 / 顶点 1011552"，
 *   而 GLB 里的 accessor count 能算出同样的数字。
 *   抓下来先对指纹，就能确认抓到的是页面上那个模型，
 *   而不是缓存里同名的另一个（这种情况真实发生过）。
 *
 * 计算方式：
 *   顶点 = 所有 primitive 的 POSITION accessor.count 之和
 *   面   = 所有 primitive 的 indices accessor.count / 3 之和
 *   （Tripo 输出全是三角面；非三角 primitive 会被单独标出）
 */

const fs = require('fs');
const path = require('path');

const MAGIC = 0x46546c67; // 'glTF' little-endian

/** 读一个 GLB 文件的 JSON chunk */
function readGlbJson(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const head = Buffer.alloc(12);
    fs.readSync(fd, head, 0, 12, 0);
    if (head.readUInt32LE(0) !== MAGIC) throw new Error('不是 GLB（magic 不匹配）');
    const version = head.readUInt32LE(4);
    const totalLen = head.readUInt32LE(8);
    if (version !== 2) throw new Error(`GLB 版本 ${version}，只支持 2`);

    const chunkHead = Buffer.alloc(8);
    fs.readSync(fd, chunkHead, 0, 8, 12);
    const jsonLen = chunkHead.readUInt32LE(0);
    const jsonType = chunkHead.readUInt32LE(4);
    if (jsonType !== 0x4e4f534a) throw new Error('第一个 chunk 不是 JSON');

    const jsonBuf = Buffer.alloc(jsonLen);
    fs.readSync(fd, jsonBuf, 0, jsonLen, 20);
    return { json: JSON.parse(jsonBuf.toString('utf8')), totalLen };
  } finally {
    fs.closeSync(fd);
  }
}

/** 统计指纹 */
function fingerprint(filePath) {
  const { json, totalLen } = readGlbJson(filePath);
  const accessors = json.accessors || [];
  let verts = 0;
  let tris = 0;
  let nonTriangle = 0;

  for (const mesh of json.meshes || []) {
    for (const prim of mesh.primitives || []) {
      const pa = prim.attributes && prim.attributes.POSITION;
      if (typeof pa === 'number' && accessors[pa]) verts += accessors[pa].count || 0;

      const mode = prim.mode === undefined ? 4 : prim.mode; // 4 = TRIANGLES
      if (mode !== 4) { nonTriangle++; continue; }
      const ia = prim.indices;
      if (typeof ia === 'number' && accessors[ia]) tris += Math.floor((accessors[ia].count || 0) / 3);
    }
  }

  return {
    file: path.basename(filePath),
    bytes: totalLen,
    verts,
    tris,
    nonTrianglePrims: nonTriangle,
    meshes: (json.meshes || []).length,
    materials: (json.materials || []).length,
    images: (json.images || []).length,
    skins: (json.skins || []).length,
    animations: (json.animations || []).length,
    extensions: json.extensionsUsed || [],
    compressed: (json.extensionsUsed || []).includes('EXT_meshopt_compression'),
  };
}

/**
 * 扫描任意二进制里内嵌的完整 GLB 块（浏览器缓存取证用）
 * 校验：magic + version==2 + 长度自洽 + JSON chunk 可解析
 */
function scanBufferForGlb(buf, minBytes = 1024) {
  const hits = [];
  let pos = 0;
  while (pos < buf.length) {
    const i = buf.indexOf('glTF', pos, 'ascii');
    if (i < 0) break;
    pos = i + 4;
    if (i + 20 > buf.length) continue;
    const version = buf.readUInt32LE(i + 4);
    const length = buf.readUInt32LE(i + 8);
    if (version !== 2 || length < minBytes) continue;
    if (i + length > buf.length) continue;
    const jsonLen = buf.readUInt32LE(i + 12);
    if (jsonLen <= 0 || 20 + jsonLen > length) continue;
    try {
      JSON.parse(buf.slice(i + 20, i + 20 + jsonLen).toString('utf8'));
    } catch {
      continue;
    }
    hits.push({ offset: i, blob: buf.slice(i, i + length) });
  }
  return hits;
}

module.exports = { readGlbJson, fingerprint, scanBufferForGlb };
