// The app's own alert pop-up in the corner of the screen. Windows leaves out the notifications of programs
// without a Start menu shortcut, which the portable app doesn't have, so this doesn't rely on them: a small
// window above the others that never takes the keyboard. notify answers { clicked } once it is gone.
import { BrowserWindow, screen } from 'electron';

const W = 372, SHOW_MS = 20000, MOST = 3, GAP = 10;
const html = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export function setupToast({ ipcMain, isAppUrl, getWindow }) {
  const open = []; // the oldest first

  function place() {
    const { workArea: a } = screen.getPrimaryDisplay();
    let y = a.y + a.height - 12;
    for (const { win, h } of [...open].reverse()) { y -= h; win.setPosition(a.x + a.width - W - 12, Math.round(y)); y -= GAP; }
  }

  function wake() {
    const w = getWindow();
    if (!w || w.isDestroyed()) return;
    if (w.isMinimized()) w.restore();
    w.show();
    w.focus();
  }

  function show(title, body) {
    return new Promise((done) => {
      const lines = body.split('\n').slice(0, 6), h = 62 + lines.length * 19 + (title.length > 40 ? 20 : 0);
      const win = new BrowserWindow({
        width: W, height: h, frame: false, resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
        skipTaskbar: true, alwaysOnTop: true, focusable: false, show: false, backgroundColor: '#1D1E22',
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false },
      });
      const item = { win, h };
      let clicked = false;
      const timer = setTimeout(() => win.close(), SHOW_MS);
      win.setAlwaysOnTop(true, 'pop-up-menu');
      win.webContents.on('will-navigate', (e, url) => { e.preventDefault(); clicked = url.startsWith('wickline:open'); if (clicked) wake(); win.close(); });
      win.once('closed', () => { clearTimeout(timer); open.splice(open.indexOf(item), 1); place(); done({ clicked }); });
      win.once('ready-to-show', () => win.showInactive());
      open.push(item);
      if (open.length > MOST) open[0].win.close();
      place();
      win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><title>Wickline alert</title><style>
        html,body{margin:0;height:100%;overflow:hidden;background:#1D1E22;color:#D9D5CD;font:13px/19px "Segoe UI",system-ui,sans-serif;user-select:none}
        a{color:inherit;text-decoration:none;cursor:pointer}.o{box-sizing:border-box;display:block;height:100%;padding:11px 42px 10px 16px;border:1px solid #3A3B41;border-left:4px solid #FF9800}
        small{color:#9C989A}b{display:block;color:#fff;font-size:14px;line-height:20px;overflow-wrap:anywhere}p{margin:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .x{position:absolute;right:8px;top:8px;width:26px;height:26px;line-height:24px;text-align:center;font-size:18px;color:#9C989A;border-radius:5px}.x:hover{background:#33343A;color:#fff}</style>
        <a class="o" href="wickline:open"><small>Wickline</small><b>${html(title)}</b>${lines.map((l) => `<p>${html(l)}</p>`).join('')}</a><a class="x" href="wickline:close">×</a>`)}`);
      const main = getWindow();
      if (main && !main.isDestroyed()) {
        if (!main.isFocused()) { main.flashFrame(true); main.once('focus', () => main.flashFrame(false)); }
        if (!main.toastsEnd) { main.toastsEnd = true; main.once('closed', () => { for (const x of [...open]) x.win.close(); }); }
      }
    });
  }

  ipcMain.handle('notify', (e, arg) => {
    if (!isAppUrl(e.senderFrame?.url || '')) return { clicked: false };
    return show(String(arg?.title || 'Wickline').slice(0, 120), String(arg?.body || '').slice(0, 600));
  });
}
