'use strict';
/**
 * app.js —— macOS 渲染进程：界面与 Windows 版（gui/App.cs + Main.xaml）保持一致的行为，
 * 通过 preload 暴露的 window.tripo 与主进程通信。worker 的消息协议两平台共用。
 */

const $ = (id) => document.getElementById(id);

const el = {
  dot: $('dot'),
  conn: $('conn'),
  open: $('btn-open'),
  count: $('count'),
  refresh: $('btn-refresh'),
  list: $('list'),
  empty: $('empty'),
  hint: $('hint'),
  placeholder: $('placeholder'),
  previewText: $('preview-text'),
  shot: $('shot'),
  stats: $('stats'),
  folder: $('folder'),
  browse: $('btn-browse'),
  reveal: $('btn-reveal'),
  status: $('status'),
  bar: $('bar'),
  barFill: $('bar-fill'),
  cancel: $('btn-cancel'),
  download: $('btn-download'),
  action: $('action'),
};

const state = {
  folder: '',
  browserName: '浏览器',
  items: [],
  selected: null,
  busy: false,
  signature: '',
  completed: null,
  pendingPreview: false,
  retries: 0,
};

const ACTION_TEXT = ['处理中…', '正在连接…', '正在下载…', '正在解码…', '正在保存…'];

function canDownload() {
  return !!(state.selected && state.selected.uuid.length > 0);
}

function setStatus(text, kind = 'normal') {
  el.status.textContent = text;
  el.status.title = text;
  el.status.className = kind === 'normal' ? '' : kind;
}

function setBusy(on) {
  state.busy = on;
  el.list.classList.toggle('disabled', on);
  for (const b of [el.open, el.refresh, el.browse]) b.disabled = on;
  el.download.disabled = on || !canDownload();
  el.action.textContent = on ? '正在连接…' : '下载并自动解码';
  el.cancel.hidden = !on;
  el.cancel.disabled = false;
  el.bar.hidden = !on;
  if (on) el.barFill.style.width = '0%';
}

function setBar(step) {
  const pct = Math.max(0, Math.min(4, Number(step) || 0)) * 25;
  el.barFill.style.width = pct + '%';
}

function stats(tris, verts) {
  return `${Number(tris).toLocaleString('en-US')} 个三角面     ·     ${Number(verts).toLocaleString('en-US')} 个顶点`;
}

function setFolder() {
  const f = state.folder;
  el.folder.title = f;
  const parts = f.split('/');
  const shown = f.length <= 54 ? f : `${parts.slice(0, 2).join('/')}/…/${parts.slice(-2).join('/')}`;
  el.folder.textContent = shown;
}

function itemDetail(item) {
  const id = item.uuid ? item.uuid.slice(0, 8) : '工作台';
  return `${item.host}   ·   ${id}`;
}

function renderList() {
  el.list.textContent = '';
  for (const item of state.items) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'item' + (state.selected && state.selected.key === item.key ? ' selected' : '');
    row.title = item.title;

    const text = document.createElement('div');
    text.className = 'item-text';
    const title = document.createElement('div');
    title.className = 'item-title';
    title.textContent = item.title;
    const detail = document.createElement('div');
    detail.className = 'item-detail';
    detail.textContent = itemDetail(item);
    text.append(title, detail);

    const ring = document.createElement('span');
    ring.className = 'ring';
    ring.innerHTML = '<i></i>';

    row.append(text, ring);
    row.addEventListener('click', () => selectItem(item));
    el.list.append(row);
  }
  el.count.textContent = String(state.items.length);
  el.empty.hidden = state.items.length > 0;
  el.list.hidden = state.items.length === 0;
}

function clearPreview(text) {
  state.completed = null;
  state.retries = 0;
  state.pendingPreview = false;
  el.reveal.textContent = '打开文件夹';
  el.shot.hidden = true;
  el.shot.removeAttribute('src');
  el.placeholder.hidden = false;
  el.previewText.textContent = text;
  el.stats.textContent = '下载后自动解码，贴图保存在 GLB 文件内。';
}

function selectItem(item) {
  if (state.busy) return;
  state.selected = item;
  renderList();
  if (!item) {
    clearPreview('选择模型后查看预览');
    setStatus('等待选择模型', 'normal');
    el.download.disabled = true;
    return;
  }
  clearPreview('正在读取模型预览…');
  el.download.disabled = !canDownload();
  setStatus(
    canDownload() ? '下载时会刷新所选页面，请保持该标签页打开。' : '请在工作台中打开带独立地址的模型详情页。',
    'normal',
  );
  state.retries = 3;
  requestPreview();
}

function scan() {
  if (!state.busy) window.tripo.send({ cmd: 'scan' });
}

function requestPreview() {
  if (!state.selected || state.busy) return;
  state.pendingPreview = true;
  window.tripo.send({ cmd: 'preview', key: state.selected.key });
}

function onTabs(msg) {
  if (state.busy) return;
  const online = !!msg.online;
  el.conn.textContent = online ? `${state.browserName} 已连接` : `${state.browserName} 未连接`;
  el.dot.classList.toggle('online', online);
  el.hint.textContent = online
    ? '在专用浏览器中打开模型详情页，列表会自动更新。'
    : '点击右上角「打开 Tripo」，在专用浏览器窗口中打开模型详情页。';

  const items = Array.isArray(msg.items) ? msg.items : [];
  const signature = items
    .map((x) => `${x.key}:${x.title}`)
    .sort()
    .join(';');
  if (signature === state.signature) return;
  state.signature = signature;

  const currentKey = state.selected ? state.selected.key : '';
  const previousCompleted = state.completed;
  const previousStatus = el.status.textContent;

  state.items = items;
  const keep =
    items.find((x) => x.key === currentKey && x.uuid.length > 0) ||
    items.find((x) => x.uuid.length > 0) ||
    items[0] ||
    null;

  // 先按新列表渲染；选中项若不变则保持预览，不重新发 preview
  state.selected = keep;
  renderList();
  if (keep && keep.key === currentKey) {
    // 同一个模型，仅刷新列表
  } else if (keep) {
    selectItem(keep);
  } else {
    clearPreview('选择模型后查看预览');
    setStatus('等待选择模型', 'normal');
    el.download.disabled = true;
  }

  if (previousCompleted && (state.selected === null || state.selected.key === currentKey)) {
    state.completed = previousCompleted;
    el.reveal.textContent = '定位文件';
    setStatus(previousStatus, el.status.className);
  }
}

function onPreview(msg) {
  if (!state.selected || msg.key !== state.selected.key) return;
  state.pendingPreview = false;
  if (msg.image) {
    el.shot.src = 'data:image/jpeg;base64,' + msg.image;
    el.shot.hidden = false;
    el.placeholder.hidden = true;
    if (msg.tris > 0) state.retries = 0;
  } else {
    el.placeholder.hidden = false;
    el.shot.hidden = true;
    el.previewText.textContent = msg.challenge ? '请先在浏览器完成验证' : '请在浏览器中查看模型';
  }
  if (msg.tris > 0 || msg.verts > 0) el.stats.textContent = stats(msg.tris, msg.verts);
  if (msg.challenge && !state.busy) {
    setStatus('请先在专用浏览器中完成网站验证，再刷新列表。', 'error');
  }
}

function onStage(msg) {
  setStatus(msg.text, 'normal');
  setBar(msg.step);
  el.action.textContent = ACTION_TEXT[msg.step] || '处理中…';
}

function onResult(msg) {
  setBusy(false);
  if (msg.type === 'error') {
    setStatus(msg.text, msg.text === '已取消下载。' ? 'normal' : 'error');
  } else {
    state.completed = msg.file;
    el.reveal.textContent = '定位文件';
    el.stats.textContent = `${stats(msg.tris, msg.verts)}     ·     ${(msg.bytes / 1048576).toFixed(1)} MiB`;
    const name = String(msg.file).split('/').pop();
    setStatus((msg.decoded ? '已下载并解码  ' : '已保存标准 GLB  ') + name, 'ok');
  }
  scan();
}

function receive(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'tabs') onTabs(msg);
  else if (msg.type === 'preview') onPreview(msg);
  else if (msg.type === 'stage') onStage(msg);
  else if (msg.type === 'done' || msg.type === 'error') onResult(msg);
}

function download() {
  if (!canDownload() || state.busy) return;
  state.completed = null;
  el.reveal.textContent = '打开文件夹';
  setBusy(true);
  window.tripo.send({ cmd: 'get', key: state.selected.key, dir: state.folder });
}

function cancel() {
  el.cancel.disabled = true;
  window.tripo.send({ cmd: 'cancel' });
  setStatus('正在取消…', 'normal');
}

async function openTripo() {
  const res = await window.tripo.openTripo();
  if (res && res.ok) setStatus('请在专用浏览器中打开模型详情页。', 'normal');
  else setStatus((res && res.error) || '浏览器启动失败，请重试。', 'error');
}

async function browse() {
  const picked = await window.tripo.chooseFolder();
  if (!picked) return;
  state.folder = picked;
  setFolder();
  state.completed = null;
  el.reveal.textContent = '打开文件夹';
  setStatus('已更新保存位置。', 'normal');
}

async function reveal() {
  const ok = await window.tripo.reveal(state.completed);
  if (!ok) setStatus('无法打开保存目录。', 'error');
}

async function boot() {
  const info = await window.tripo.init();
  state.folder = info.folder;
  state.browserName = info.browser || '浏览器';
  setFolder();

  el.open.addEventListener('click', openTripo);
  el.refresh.addEventListener('click', () => {
    scan();
    requestPreview();
  });
  el.browse.addEventListener('click', browse);
  el.reveal.addEventListener('click', reveal);
  el.download.addEventListener('click', download);
  el.cancel.addEventListener('click', cancel);

  window.tripo.onMessage(receive);
  window.tripo.onWorkerExit(() => {
    setBusy(false);
    el.download.disabled = true;
    setStatus('后台服务已停止，请重新打开下载器。', 'error');
  });

  if (!info.root) {
    setStatus('未找到仓库目录：请把本应用放在仓库根目录（保留 gui 文件夹）后重新打开。', 'error');
    return;
  }
  scan();
  setInterval(() => {
    scan();
    if (!state.busy && state.retries > 0 && !state.pendingPreview) {
      state.retries--;
      requestPreview();
    }
  }, 4000);
}

boot();
