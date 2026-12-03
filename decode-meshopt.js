#!/usr/bin/env node
'use strict';
/**
 * decode-meshopt.js —— 解开 EXT_meshopt_compression
 *
 * Tripo 的 GLB 全部用 meshopt 压缩过。直接拖进 Blender 会报：
 *   EXT_meshopt_compression is not available
 * 用 gltf-transform 的 copy 命令可以无损解码（体积会涨约 3.5 倍，正常）。
 *
 * 用法：
 *   node decode-meshopt.js <输入.glb> [输出.glb]
 *   node decode-meshopt.js ./out/*.glb          （逐个解码，追加 _decoded 后缀）
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

/** 在 Windows 上定位 npx 可执行文件，避免 shell:true 的参数转义问题 */
function npxBin() {
  if (process.platform !== 'win32') return 'npx';
  const nodeDir = path.dirname(process.execPath);
  const candidate = path.join(nodeDir, 'npx.cmd');
  return fs.existsSync(candidate) ? candidate : 'npx.cmd';
}

function decode(input, output) {
  // npx @gltf-transform/cli copy <in> <out>
  const args = ['--yes', '@gltf-transform/cli', 'copy', input, output];
  console.log(`解码 ${path.basename(input)} → ${path.basename(output)}`);
  execFileSync(npxBin(), args, { stdio: 'inherit' });
  const mb = (fs.statSync(output).size / 1048576).toFixed(2);
  console.log(`  完成 ${mb} MB`);
}

function main() {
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
    decode(f, out);
  }
}

main();
