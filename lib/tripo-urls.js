'use strict';
/**
 * tripo-urls.js —— 从 Tripo 页面拦截模型直链
 *
 * 关键认知（踩坑踩出来的）：
 *
 * 1. 模型不一定叫 tripo_model_*.glb。同一个账号下可能有这四种（另有 convert 导出包，见下方正则）：
 *      tripo_model_<uuid>_meshopt.glb      —— 普通生成
 *      tripo_pbr_model_<uuid>_meshopt.glb  —— PBR 版
 *      tripo_rigging_<uuid>_meshopt.glb    —— 带骨骼版（点了"绑骨"才有）
 *      tripo_texture_<uuid>_meshopt.glb    —— 纯贴图包
 *    只匹配 tripo_model_ 会漏掉另外三种。
 *
 * 2. 也可能是 .fbx —— 智能网格（Smart Mesh / 重拓扑）导出的是 FBX，
 *    不是 GLB。只按 "glTF" 魔数扫磁盘缓存永远扫不到它。
 *
 * 3. auth_key 是每文件单独签名的，不能拼。必须真实拦截。
 *
 * 4. auth_key 有效期约 1-2 小时，过期返回 403。拦到就尽快下。
 */

const { connect, pickPage } = require('./cdp');

// 部分站点的预览请求仅在浏览器内有效。只复用已经成功加载的完整 GLB。
function trackPreviewGlbs(session) {
  const pending = new Map();
  const complete = new Map();
  session.on('Network.responseReceived', ({ requestId, response }) => {
    if (response.status !== 200 || !RE_MODEL_URL.test(response.url)) return;
    const url = new URL(response.url);
    if (url.protocol !== 'https:' || !/\.glb$/i.test(url.pathname)) return;
    if (!/\.tripo3d\.(ai|com)$/.test(url.hostname)) return;
    pending.set(requestId, response.url);
  });
  session.on('Network.loadingFinished', ({ requestId }) => {
    const url = pending.get(requestId);
    if (url) complete.set(url, requestId);
    pending.delete(requestId);
  });
  session.on('Network.loadingFailed', ({ requestId }) => pending.delete(requestId));
  return complete;
}

async function readPreviewGlb(session, requestId) {
  const result = await session.send('Network.getResponseBody', { requestId });
  if (!result.base64Encoded) return null;
  const data = Buffer.from(result.body, 'base64');
  if (data.length < 20 || data.toString('ascii', 0, 4) !== 'glTF' ||
      data.readUInt32LE(4) !== 2 || data.readUInt32LE(8) !== data.length) return null;
  return data;
}

const STUDIO_HOSTS = new Set(['studio.tripo3d.ai', 'studio.tripo3d.com']);

function isStudioPage(page) {
  try {
    const url = new URL(page.url);
    return url.protocol === 'https:' && STUDIO_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

// 五类前缀全覆盖：model / pbr_model / rigging / texture / convert
// convert 是用户点「导出」时服务端打包的 zip（内含 fbx + 全部贴图）
const RE_MODEL_URL =
  /(tripo_(?:pbr_)?(?:model|rigging|texture|convert)_[0-9a-f-]{36}[^\s"'<>]*\.(?:glb|gltf|fbx|obj|zip))|([^\s"'<>]*\.(?:glb|fbx))[^\s"'<>]*auth_key=[^\s"'<>]*/i;

/**
 * 挂上监听并刷新页面，收集所有模型直链。
 *
 * @param {string} urlIncludes  页面 URL 的子串（用 UUID 最稳）
 * @param {object} opts
 * @param {number} opts.waitMs  刷新后等待时长，默认 35000
 * @param {boolean} opts.hardReload 是否绕过缓存刷新，默认 true
 * @returns {Promise<string[]>} 去重后的 URL 列表
 */
async function captureModelUrls(urlIncludes, opts = {}) {
  const { waitMs = 35000, hardReload = true, port, previewGlbs } = opts;
  const page = await pickPage(urlIncludes, port, isStudioPage);
  const session = await connect(page);

  const hits = new Set();
  const completed = previewGlbs && trackPreviewGlbs(session);
  session.on('Network.requestWillBeSent', (p) => {
    const u = p.request && p.request.url;
    if (!u) return;
    if (RE_MODEL_URL.test(u)) hits.add(u);
  });

  try {
    await session.send('Network.enable', previewGlbs
      ? { maxTotalBufferSize: 260000000, maxResourceBufferSize: 200000000 }
      : {});
    await session.send('Page.enable');
    await session.send('Page.reload', { ignoreCache: hardReload });
    await new Promise((r) => setTimeout(r, waitMs));
    if (completed) {
      for (const [url, requestId] of completed) {
        if (!hits.has(url)) continue;
        try {
          const data = await readPreviewGlb(session, requestId);
          if (data) previewGlbs.set(url, data);
        } catch {
          // 浏览器已释放预览数据时，仍可按原有流程下载。
        }
      }
    }
  } finally {
    session.close();
  }

  return [...hits];
}

/** 从 URL 里抠出 UUID、文件名、扩展名 */
function parseModelUrl(url) {
  const clean = url.split('?')[0];
  const file = clean.split('/').pop() || '';
  const uuidMatch = clean.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  const extMatch = file.match(/\.(glb|gltf|fbx|obj|zip)$/i);
  const dateMatch = clean.match(/tripo-studio\/(\d{8})\//);
  let kind = 'unknown';
  if (/tripo_rigging_/i.test(file)) kind = 'rigging';
  else if (/tripo_pbr_model_/i.test(file)) kind = 'pbr';
  else if (/tripo_model_/i.test(file)) kind = 'model';
  else if (/tripo_texture_/i.test(file)) kind = 'texture';
  else if (/tripo_convert_/i.test(file)) kind = 'convert';
  return {
    url,
    file,
    uuid: uuidMatch ? uuidMatch[1] : null,
    date: dateMatch ? dateMatch[1] : null,
    ext: extMatch ? extMatch[1].toLowerCase() : null,
    kind,
  };
}

module.exports = { isStudioPage, RE_MODEL_URL, captureModelUrls, parseModelUrl, trackPreviewGlbs, readPreviewGlb };
