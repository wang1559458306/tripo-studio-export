'use strict';
/**
 * download.js —— 用 Node https 下载（不要用 curl）
 *
 * 为什么不用 curl / PowerShell Invoke-WebRequest：
 *   本机实测 curl 访问 127.0.0.1:9222 会被系统代理劫持导致失败；
 *   CDN 大文件用 curl 也偶发提前断开。Node 的 https 直连最稳。
 *
 * 行为：
 *   - 先下到 <目标>.part，字节数与 Content-Length / Content-Range 一致才改名落盘，
 *     半成品不会冒充成品；
 *   - <目标>.part 已存在时带 Range 续传（服务器不支持 Range 就自动从头下，不会拼接脏数据）；
 *   - 下载中断（网络错误 / 超时 / 字节数不足）保留 .part，下次调用继续续传；
 *   - 5xx / 429 / 网络错误自动重试（默认 2 次，间隔递增）；4xx 不重试
 *     （403 通常是 auth_key 过期，重试没意义）；
 *   - 跟随 301/302/307/308 重定向（最多 5 跳）；
 *   - 支持 AbortSignal 取消。
 */

const https = require('https');
const http = require('http');
const fs = require('fs');

const REDIRECTS = new Set([301, 302, 307, 308]);
const MAX_REDIRECTS = 5;

function abortError() {
  const e = new Error('下载已取消');
  e.name = 'AbortError';
  return e;
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(abortError());
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function fatal(message) {
  const e = new Error(message);
  e.fatal = true;
  return e;
}

/** 把一次请求绑定到 AbortSignal 上，返回解绑函数 */
function bindAbort(req, signal) {
  if (!signal) return () => {};
  if (signal.aborted) {
    req.destroy(abortError());
    return () => {};
  }
  const onAbort = () => req.destroy(abortError());
  signal.addEventListener('abort', onAbort, { once: true });
  return () => signal.removeEventListener('abort', onAbort);
}

/**
 * 发起 GET 并手动跟随重定向，返回最终的响应对象。
 * 注意：resolve 出来时响应体还没读；上层必须自行消费或 res.resume()。
 */
function openStream(urlNow, headers, timeoutMs, signal, redirectsLeft) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(abortError());
    const mod = urlNow.startsWith('https:') ? https : http;
    let unbind = () => {};
    const req = mod.get(urlNow, { timeout: timeoutMs, headers }, (res) => {
      if (REDIRECTS.has(res.statusCode)) {
        res.resume();
        const loc = res.headers.location;
        if (!loc) return reject(fatal(`HTTP ${res.statusCode} 但无 Location 头`));
        if (redirectsLeft <= 0) return reject(fatal('重定向次数过多'));
        let next;
        try {
          next = new URL(loc, urlNow).toString();
        } catch {
          return reject(fatal(`重定向地址无法解析：${loc}`));
        }
        return resolve(openStream(next, headers, timeoutMs, signal, redirectsLeft - 1));
      }
      resolve(res);
    });
    unbind = bindAbort(req, signal);
    // 响应体还没读完之前连接都可能被取消，所以监听要挂到请求彻底关闭为止
    req.on('close', unbind);
    req.on('timeout', () => req.destroy(new Error('下载超时')));
    req.on('error', (e) => {
      unbind();
      reject(e);
    });
  });
}

/** 把响应体写进 .part（append=true 时追加），返回本次写入的字节数 */
function receive(res, part, append) {
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(part, { flags: append ? 'a' : 'w' });
    let got = 0;
    let failure = null;
    let settled = false;

    const abort = (e) => {
      if (failure || settled) return;
      failure = e;
      res.unpipe(out);
      // 先把已经收到的数据刷进磁盘再报错：.part 完整保留，下次可续传
      if (out.destroyed) return settle(failure);
      if (!out.writableEnded) out.end();
    };
    const settle = (err) => {
      if (settled) return;
      settled = true;
      err ? reject(err) : resolve(got);
    };

    res.on('data', (c) => { got += c.length; });
    res.on('error', (e) => abort(e));
    res.on('aborted', () => abort(new Error('连接中断')));
    res.on('close', () => { if (!res.complete) abort(new Error('连接中断')); });
    out.on('error', (e) => {
      if (!failure) failure = e;
      settle(failure);
    });
    out.on('finish', () => {
      if (settled) return;
      settled = true;
      out.close(() => (failure ? reject(failure) : resolve(got)));
    });
    res.pipe(out);
  });
}

/**
 * 单次尝试：可能续传、可能从头下、可能直接发现已经下全了。
 * 失败时抛出的错误：e.fatal=true 表示不值得重试；其余由外层重试。
 */
async function fetchOnce(url, destPath, part, timeoutMs, signal) {
  let have = 0;
  try { have = fs.statSync(part).size; } catch {}

  const headers = { 'User-Agent': 'Mozilla/5.0' };
  if (have > 0) headers.Range = `bytes=${have}-`;

  const res = await openStream(url, headers, timeoutMs, signal, MAX_REDIRECTS);
  const status = res.statusCode;

  if (status === 416) {
    // 请求的起点超过文件总长：要么上次其实已经下全，要么 .part 是坏的
    res.resume();
    const m = String(res.headers['content-range'] || '').match(/^bytes \*\/(\d+)$/);
    if (m && have > 0 && Number(m[1]) === have) {
      fs.renameSync(part, destPath);
      return { path: destPath, bytes: have, resumed: true };
    }
    try { fs.unlinkSync(part); } catch {}
    throw new Error('HTTP 416（续传区间无效），已删除残留的 .part 并重下');
  }

  if (status !== 200 && status !== 206) {
    res.resume();
    const suffix = status === 403 ? '（auth_key 过期会返回 403）' : '';
    const e = new Error(`HTTP ${status}${suffix}`);
    // 5xx / 429 值得重试，其余 4xx 直接失败
    if (status >= 500 || status === 429) return Promise.reject(e);
    e.fatal = true;
    return Promise.reject(e);
  }

  let append;
  let total = 0;
  if (status === 206) {
    const m = String(res.headers['content-range'] || '').match(/^bytes (\d+)-(\d+)\/(\d+|\*)$/);
    if (!m) {
      res.resume();
      throw new Error('HTTP 206 但 Content-Range 头无法解析');
    }
    if (Number(m[1]) !== have) {
      // 服务器给的区间和我们手里的 .part 对不上：别拼接，留给人处理
      res.resume();
      throw new Error(`续传区间不匹配（.part 有 ${have} 字节，服务器从 ${m[1]} 开始）`);
    }
    append = true;
    total = m[3] === '*' ? 0 : Number(m[3]);
  } else {
    // 200：要么是新下载，要么服务器忽略了 Range —— 一律从头写，覆盖旧 .part
    append = false;
    total = Number(res.headers['content-length'] || 0);
  }

  const got = await receive(res, part, append);
  const bytes = (append ? have : 0) + got;
  if (total && bytes !== total) {
    // 保留 .part：下次（或下次运行）带 Range 接着下
    throw new Error(`下载不完整 ${bytes}/${total}`);
  }
  fs.renameSync(part, destPath);
  return { path: destPath, bytes, resumed: append && have > 0 };
}

/**
 * @param {string} url
 * @param {string} destPath
 * @param {object} opts { timeoutMs, retries, signal }
 * @returns {Promise<{path:string, bytes:number, resumed:boolean}>}
 */
async function download(url, destPath, opts = {}) {
  const { timeoutMs = 180000, retries = 2, signal } = opts;
  if (signal && signal.aborted) throw abortError();
  const part = destPath + '.part';

  let lastErr;
  for (let tries = 0; tries <= Math.max(0, retries); tries++) {
    if (signal && signal.aborted) throw abortError();
    try {
      return await fetchOnce(url, destPath, part, timeoutMs, signal);
    } catch (e) {
      if (signal && signal.aborted) throw abortError();
      if (e.name === 'AbortError' || e.fatal) throw e;
      lastErr = e;
      if (tries < retries) await sleep(300 * (tries + 1), signal);
    }
  }
  throw lastErr;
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
