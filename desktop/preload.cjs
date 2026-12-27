// What the desktop app's pages may ask the app itself (everything else goes through the built-in
// server): the network proxy setting, read and changed from Data sources (desktop/proxy.mjs),
// updates that install themselves (desktop/updater.mjs), and the user's Binance account, read only
// (desktop/binance.mjs; the page can hand over a key but never read it back).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('wicklineDesktop', {
  getProxy: () => ipcRenderer.invoke('proxy:get'),
  setProxy: (settings) => ipcRenderer.invoke('proxy:set', { mode: settings?.mode, server: settings?.server }),
  canSelfUpdate: () => ipcRenderer.invoke('update:supported'),
  downloadUpdate: () => ipcRenderer.invoke('update:download'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  cancelUpdate: () => ipcRenderer.invoke('update:cancel'),
  binance: {
    status: () => ipcRenderer.invoke('binance:status'),
    connect: (keys) => ipcRenderer.invoke('binance:connect', { key: String(keys?.key || ''), secret: String(keys?.secret || '') }),
    disconnect: () => ipcRenderer.invoke('binance:disconnect'),
    overview: () => ipcRenderer.invoke('binance:overview'),
    trades: (symbol) => ipcRenderer.invoke('binance:trades', String(symbol)),
    wallet: () => ipcRenderer.invoke('binance:wallet'),
    performance: () => ipcRenderer.invoke('binance:performance'),
  },
  onUpdateStatus: (fn) => { ipcRenderer.on('update:status', (_e, s) => fn(s)); },
});
