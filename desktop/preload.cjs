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
    spot: () => ipcRenderer.invoke('binance:spot'),
  },
  // Interactive Brokers reports, read only (lib/ibkr.mjs): the page can hand over a token but never read it back.
  ibkr: {
    status: () => ipcRenderer.invoke('ibkr:status'),
    connect: (keys) => ipcRenderer.invoke('ibkr:connect', { token: String(keys?.token || ''), query: String(keys?.query || '') }),
    disconnect: () => ipcRenderer.invoke('ibkr:disconnect'),
    report: (again) => ipcRenderer.invoke('ibkr:report', again === true),
  },
  // Whether a bot runs: the app then stays in the tray when its window is closed (desktop/tray.mjs).
  running: (on) => ipcRenderer.send('running', on === true),
  // The bot on Binance's Demo Trading (lib/binance-demo.mjs has the list of what can be asked).
  demo: { ask: (name, arg) => ipcRenderer.invoke(`demo:${String(name)}`, arg) },
  // The same with real money (lib/binance-live.mjs).
  live: { ask: (name, arg) => ipcRenderer.invoke(`live:${String(name)}`, arg) },
  // An alert's pop-up (desktop/toast.mjs): answers { clicked } once it is gone.
  notify: (title, body) => ipcRenderer.invoke('notify', { title: String(title), body: String(body) }),
  onUpdateStatus: (fn) => { ipcRenderer.on('update:status', (_e, s) => fn(s)); },
});
