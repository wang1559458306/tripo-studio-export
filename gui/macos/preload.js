'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tripo', {
  init: () => ipcRenderer.invoke('init'),
  send: (msg) => ipcRenderer.send('worker-send', msg),
  onMessage: (fn) => ipcRenderer.on('worker-message', (_e, msg) => fn(msg)),
  onWorkerExit: (fn) => ipcRenderer.on('worker-exit', () => fn()),
  chooseFolder: () => ipcRenderer.invoke('choose-folder'),
  openFolder: () => ipcRenderer.invoke('open-folder'),
  reveal: (file) => ipcRenderer.invoke('reveal', file),
  openTripo: () => ipcRenderer.invoke('open-tripo'),
});
