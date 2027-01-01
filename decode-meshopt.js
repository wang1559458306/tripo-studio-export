#!/usr/bin/env node
'use strict';
/**
 * decode-meshopt.js —— 解开 EXT_meshopt_compression
 *
 * Tripo 的 GLB 全部用 meshopt 压缩过。直接拖进 Blender 会报：
 *   EXT_meshopt_compression is not available
 * 用 glTF Transform 和 MeshoptDecoder可以无损解码（体积会涨约 3.5 倍，正常）。
 *
 * 用法：
 *   node decode-meshopt.js <输入.glb> [输出.glb]
 *   node decode-meshopt.js ./out/*.glb          （逐个解码，追加 _decoded 后缀）
 */

const fs = require('fs');
const path = require('path');

async function decode(input, output, { log = console.log } = {}) {
  const { NodeIO } = require('@gltf-transform/core');
  const { ALL_EXTENSIONS, EXTMeshoptCompression } = require('@gltf-transform/extensions');
  const { MeshoptDecoder } = await import('meshoptimizer');
  await MeshoptDecoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
  log(`解码 ${path.basename(input)} → ${path.basename(output)}`);
  const document = await io.readBinary(fs.readFileSync(input));
  for (const extension of document.getRoot().listExtensionsUsed()) {
    if (extension.extensionName === EXTMeshoptCompression.EXTENSION_NAME) extension.dispose();
  }
  const glb = await io.writeBinary(document);
  fs.writeFileSync(output, glb, { flag: 'wx' });
  log(`  完成 ${(glb.length / 1048576).toFixed(2)} MiB`);
  return { bytes: glb.length };
}

async function main() {
  const files = process.argv.slice(2);
  if (!files.length) {
    console.log('用法：node decode-meshopt.js <输入.glb> [输出.glb]');
    console.log('      node decode-meshopt.js ./out/*.glb');
    process.exit(1);
  }

  // 两个参数 + 第二个像 .glb 且还不存在 → 视为 in/out 模式。
  // 第二个文件已存在时按批量模式处理（逐个解码），避免把已有的
  // 第二个输入文件当输出覆盖掉。
  if (files.length === 2 && /\.glb$/i.test(files[1]) && !fs.existsSync(files[1])) {
    return decode(files[0], files[1]);
  }

  for (const f of files) {
    if (!/\.glb$/i.test(f)) continue;
    if (/_decoded\.glb$/i.test(f)) {
      console.log(`跳过（已解码）: ${path.basename(f)}`);
      continue;
    }
    const out = f.replace(/\.glb$/i, '_decoded.glb');
    if (fs.existsSync(out)) {
      console.log(`跳过（已存在）: ${path.basename(out)}`);
      continue;
    }
    await decode(f, out);
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error('解码失败：', error.message);
    process.exitCode = 1;
  });
}

module.exports = { decode };
