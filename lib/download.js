'use strict';
/**
 * download.js —— 用 Node https 下载（不要用 curl）
 *
 * 为什么不用 curl / PowerShell Invoke-WebRequest：
 *   本机实测 curl 访问 127.0.0.1:9222 会被系统代理劫持导致失败；
 *   CDN 大文件用 curl 也偶发提前断开。Node 的 https 直连最稳。
 *
 * 行为：
 *   - 先下到 <目标>.part，校验字节数与 Content-Length 一致后改名落盘，
 *     半成品不会冒充成品；
 *   - 5xx / 网络错误自动重试（默认 2 次）；
 *   - 跟随 301/302/307/308 重定向（最多 5 跳）；
 *   - 目标文件已存在时由调用方（grab.js）决定跳过，这里不做断点续传。
 */

const https = require('https');
const http = require('http');
const fs = require('fs');
const path = require('path');

/**
 * @param {string} url
 * @param {string} destPath
 * @param {object} opts { timeoutMs, retries }
 * @returns {Promise<{path:string, bytes:number, skipped?:boolean}>}
 */
function download(url, destPath, opts = {}) {
  const { timeoutMs = 180000, retries = 2 } = opts;

  return new Promise((resolve, reject) => {
    const attempt = (left, urlNow, redirectsLeft) => {
      const mod = urlNow.startsWith('https:') ? https : http;
      const req = mod.get(urlNow, { timeout: timeoutMs, headers: { 'User-Agent': 'Mozilla/5.0' } }, (res) => {
        if ([301, 302, 307, 308].includes(res.statusCode)) {
          res.resume();
          const loc = res.headers.location;
          if (!loc) return reject(new Error(`HTTP ${res.statusCode} 但无 Location 头`));
          if (redirectsLeft <= 0) return reject(new Error('重定向次数过多'));
          // 相对 Location 要按当前 URL 解析
          return attempt(left, new URL(loc, urlNow).toString(), redirectsLeft - 1);
        }
        if (res.statusCode !== 200) {
          res.resume();
          const err = new Error(`HTTP ${res.statusCode}（auth_key 过期会返回 403）`);
          if (left > 0 && res.statusCode >= 500) return attempt(left - 1, urlNow, redirectsLeft);
          return reject(err);
        }
        const total = Number(res.headers['content-length'] || 0);
        const tmp = destPath + '.part';
        const out = fs.createWriteStream(tmp);
        let got = 0;
        res.on('data', (c) => { got += c.length; });
        res.pipe(out);
        out.on('finish', () => {
          out.close(() => {
            if (total && got !== total) {
              fs.unlinkSync(tmp);
              const err = new Error(`下载不完整 ${got}/${total}`);
              return left > 0 ? attempt(left - 1, urlNow, redirectsLeft) : reject(err);
            }
            fs.renameSync(tmp, destPath);
            resolve({ path: destPath, bytes: got });
          });
        });
        out.on('error', reject);
      });
      req.on('timeout', () => req.destroy(new Error('下载超时')));
      req.on('error', (e) => (left > 0 ? attempt(left - 1, urlNow, redirectsLeft) : reject(e)));
    };
    attempt(retries, url, 5);
  });
}

/** 从文件名猜个安全的落盘名 */
function safeName(url, fallback) {
  try {
    const base = decodeURIComponent(url.split('?')[0].split('/').pop() || '');
    return base.replace(/[\\/:*?"<>|]/g, '_') || fallback;
  } catch {
    return fallback;
  }
}

module.exports = { download, safeName };
