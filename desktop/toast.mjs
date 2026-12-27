// Alerts outside the window. On Windows an ordinary notification, by way of an icon in the notification area:
// that works without a Start menu shortcut, which the portable app doesn't have. Where none is shown, and on
// Linux, the app's own pop-up: a small window above the others that never takes the keyboard.
// notify answers { clicked }; a click brings the app to the front.
import { BrowserWindow, nativeImage, screen, Tray } from 'electron';

const W = 372, SHOW_MS = 20000, MOST = 3, GAP = 10;
const html = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export function setupToast({ ipcMain, isAppUrl, getWindow, icon, windows = process.platform === 'win32' }) {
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
    w.setAlwaysOnTop(true); // above the others even where Windows doesn't let a program take the front
    w.focus();
    w.setAlwaysOnTop(false);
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
        if (!main.toastsEnd) { main.toastsEnd = true; main.once('closed', () => { for (const x of [...open]) x.win.close(); }); }
      }
    });
  }

  let tray = null, waiting = null, shown = false; // waiting: the page's answer for the last notification, also when it's clicked late
  const end = (clicked) => { const done = waiting; waiting = null; done?.({ clicked }); };

  function notify(title, body) {
    if (!tray) {
      tray = new Tray(nativeImage.createFromPath(icon).resize({ width: 32, height: 32 }));
      tray.setToolTip('Wickline');
      tray.on('click', wake);
      tray.on('balloon-show', () => { shown = true; });
      tray.on('balloon-click', () => { shown = true; wake(); end(true); });
      getWindow()?.once('closed', () => { tray.destroy(); });
    }
    end(false); // the one before
    return new Promise((done) => {
      waiting = done;
      shown = false;
      tray.displayBalloon({ title: title.length > 63 ? `${title.slice(0, 62)}…` : title, content: (body.length > 250 ? `${body.slice(0, 249)}…` : body) || ' ', iconType: 'custom', icon: nativeImage.createFromPath(icon).resize({ width: 64, height: 64 }), largeIcon: false });
      setTimeout(() => { if (!shown && waiting === done) { waiting = null; show(title, body).then(done); } }, 3000);
    });
  }

  ipcMain.handle('notify', (e, arg) => {
    if (!isAppUrl(e.senderFrame?.url || '')) return { clicked: false };
    const title = String(arg?.title || 'Wickline').slice(0, 120), body = String(arg?.body || '').slice(0, 600), w = getWindow();
    if (w && !w.isDestroyed() && !w.isFocused()) { w.flashFrame(true); w.once('focus', () => w.flashFrame(false)); }
    if (windows) { try { return notify(title, body); } catch (err) { console.error('Notification:', err.message); } }
    return show(title, body);
  });
}
