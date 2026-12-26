'use strict';
/**
 * cdp.js —— 极简 Chrome DevTools Protocol 客户端
 *
 * 故意不依赖 ws 包：Node >= 22 自带全局 WebSocket，少一个 npm 安装步骤，
 * 也避免某些环境里 node_modules 权限/镜像问题。
 *
 * 只封装本项目要用的几个 CDP 域：
 *   Network.enable / Network.requestWillBeSent（拦 URL）
 *   Page.enable / Page.reload / Page.navigate
 *   Runtime.evaluate（读 DOM）
 *   Input.dispatchMouseEvent（真实鼠标点击）
 */

const http = require('http');

const DEFAULT_PORT = 9222;

/** GET http://127.0.0.1:<port><path> */
function httpGet(path, port = DEFAULT_PORT) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path, timeout: 5000 }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve(data));
    });
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.on('error', reject);
  });
}

/** 调试端口是否就绪 */
async function isReady(port = DEFAULT_PORT) {
  try {
    const txt = await httpGet('/json/version', port);
    return !!JSON.parse(txt).Browser;
  } catch {
    return false;
  }
}

/** 列出所有 page 类型目标 */
async function listPages(port = DEFAULT_PORT) {
  const raw = await httpGet('/json/list', port);
  return JSON.parse(raw).filter((t) => t.type === 'page');
}

/** 按 URL 子串挑选页面；不传则返回第一个 page */
async function pickPage(urlIncludes, port = DEFAULT_PORT, filter = () => true) {
  const pages = (await listPages(port)).filter(filter);
  if (!pages.length) throw new Error('没有可用页面，请先在专用浏览器中打开目标网站。');
  if (!urlIncludes) return pages[0];
  const matches = pages.filter((p) => p.url.includes(urlIncludes));
  if (new Set(matches.map(p => new URL(p.url).hostname)).size > 1) {
    throw new Error('多个站点的页面匹配此关键词，请使用含域名的完整页面地址。');
  }
  const hit = matches[0];
  if (!hit) {
    throw new Error(
      `找不到 URL 含 "${urlIncludes}" 的页面。当前页面：\n` +
        pages.map((p) => '  - ' + p.url.slice(0, 120)).join('\n')
    );
  }
  return hit;
}

/**
 * 打开一条 CDP 会话。
 * 用法：
 *   const s = await connect(page);
 *   await s.send('Network.enable');
 *   s.on('Network.requestWillBeSent', p => ...);
 *   s.close();
 */
async function connect(page) {
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  const pending = new Map();
  const listeners = new Map();
  let seq = 0;

  ws.onmessage = (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
      return;
    }
    if (msg.method) {
      const fns = listeners.get(msg.method);
      if (fns) for (const fn of fns) { try { fn(msg.params); } catch {} }
    }
  };

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error('CDP WebSocket 连接超时'));
    }, 10000);
    ws.onopen = () => { clearTimeout(timer); resolve(); };
    ws.onerror = () => { clearTimeout(timer); reject(new Error('CDP WebSocket 连接失败')); };
  });
  ws.onclose = () => {
    for (const p of pending.values()) p.reject(new Error('浏览器标签页已断开连接'));
    pending.clear();
  };

  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      if (ws.readyState !== WebSocket.OPEN) return reject(new Error('浏览器连接已关闭'));
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('浏览器响应超时，请重试'));
      }, 45000);
      pending.set(id, {
        resolve: value => { clearTimeout(timer); resolve(value); },
        reject: error => { clearTimeout(timer); reject(error); }
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  function on(method, fn) {
    if (!listeners.has(method)) listeners.set(method, []);
    listeners.get(method).push(fn);
  }

  return { send, on, close: () => ws.close(), ws };
}

/** 在页面里执行表达式，返回 by value */
async function evaluate(session, expression) {
  const r = await session.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (r.exceptionDetails) {
    throw new Error('页面内执行出错：' + (r.exceptionDetails.text || ''));
  }
  return r.result.value;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = { DEFAULT_PORT, httpGet, isReady, listPages, pickPage, connect, evaluate, sleep };
