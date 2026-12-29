// The icon next to the clock (Windows): minimising puts the window there and the page goes on. While a bot runs (the
// page says so, preload.cjs `running`), the window's × does the same, and Windows doesn't put the PC to sleep by itself.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export function setupTray({ app, Tray, Menu, powerSaveBlocker, ipcMain, isAppUrl, getWindow, icon, dir, platform = process.platform }) {
  const file = path.join(dir, 'tray.json'), choices = { minimise: true, awake: true };
  try { Object.assign(choices, JSON.parse(readFileSync(file, 'utf8'))); } catch { /* the first start */ }
  let tray = null, busy = false, quitting = false, told = false, blocker = null;
  app.on('before-quit', () => { quitting = true; });
  const show = () => { const w = getWindow(); if (!w || w.isDestroyed()) return; if (w.isMinimized()) w.restore(); w.show(); w.focus(); };
  if (platform !== 'win32') return { show, watch() {} };

  const awake = () => {
    if (busy && choices.awake) blocker ??= powerSaveBlocker.start('prevent-app-suspension');
    else if (blocker != null) { powerSaveBlocker.stop(blocker); blocker = null; }
  };
  const choice = (label, key) => ({ label, type: 'checkbox', checked: choices[key], click: (item) => { choices[key] = item.checked; awake(); try { writeFileSync(file, JSON.stringify(choices)); } catch { /* until the app closes */ } } });
  tray = new Tray(icon);
  tray.setToolTip('Wickline');
  tray.on('click', show);
  tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Open Wickline', click: show }, { type: 'separator' }, choice('Minimise to the tray', 'minimise'), choice('Keep the PC awake while a bot runs', 'awake'), { type: 'separator' }, { label: 'Quit', click: () => app.quit() }]));
  ipcMain.on('running', (e, on) => {
    const w = getWindow();
    if (!isAppUrl(e.senderFrame?.url || '') || !w || w.isDestroyed() || e.sender !== w.webContents) return;
    busy = on === true;
    tray.setToolTip(busy ? 'Wickline: bot running' : 'Wickline');
    awake();
  });
  return {
    show,
    watch(win) {
      win.on('minimize', () => { if (choices.minimise) win.hide(); });
      win.on('close', (e) => {
        if (quitting || !busy) return;
        e.preventDefault();
        win.hide();
        if (!told) tray.displayBalloon({ title: 'The bot is still running', content: 'Wickline is here, next to the clock. To stop it, right-click the icon and choose Quit.', icon });
        told = true;
      });
    },
  };
}
