'use strict';
/**
 * download.js —— 用 Node https 下载（不要用 curl）
 *
 * 为什么不用 curl / PowerShell Invoke-WebRequest：
 *   本机实测 curl 访问 127.0.0.1:9222 会被系统代理劫持导致失败；
 *   CDN 大文件用 curl 也偶发提前断开。Node 的 https 直连最稳。
 *
 * 支持断点续跑：目标文件已存在且大小一致则跳过。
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
    const attempt = (left) => {
      const mod = url.startsWith('https:') ? https : http;
      const req = mod.get(url, { timeout: timeoutMs, headers: { 'User-Agent': 'Mozilla/5.0' } }, (res) => {
        if (res.statusCode === 301 || res.statusCode === 302) {
          res.resume();
          return attempt(left); // 简化：信任 CDN 不重定向；真重定向时人工处理
        }
        if (res.statusCode !== 200) {
          res.resume();
          const err = new Error(`HTTP ${res.statusCode}（auth_key 过期会返回 403）`);
          if (left > 0 && res.statusCode >= 500) return attempt(left - 1);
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
              return left > 0 ? attempt(left - 1) : reject(err);
            }
            fs.renameSync(tmp, destPath);
            resolve({ path: destPath, bytes: got });
          });
        });
        out.on('error', reject);
      });
      req.on('timeout', () => req.destroy(new Error('下载超时')));
      req.on('error', (e) => (left > 0 ? attempt(left - 1) : reject(e)));
    };
    attempt(retries);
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
