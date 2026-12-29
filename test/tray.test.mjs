// The tray icon of the Windows app (desktop/tray.mjs), with stand-ins for Electron's parts.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setupTray } from '../desktop/tray.mjs';

const dir = mkdtempSync(path.join(tmpdir(), 'tray-'));
class Win extends EventEmitter {
  webContents = {}; hidden = false; min = false; closed = false;
  isDestroyed() { return this.closed; } isMinimized() { return this.min; } restore() { this.min = false; } show() { this.hidden = false; } focus() {} hide() { this.hidden = true; }
  close() { let stop = false; this.emit('close', { preventDefault: () => { stop = true; } }); if (!stop) this.closed = true; }
}
class Tray extends EventEmitter { setToolTip(t) { this.tip = t; } setContextMenu(m) { this.menu = m; } displayBalloon() { this.told = (this.told || 0) + 1; } }
function make(platform = 'win32') {
  const app = new EventEmitter(), ipcMain = new EventEmitter(), win = new Win(), blocks = new Set();
  let icon;
  app.quit = () => { app.emit('before-quit'); win.close(); };
  const tray = setupTray({ app, ipcMain, dir, platform, icon: 'i', isAppUrl: (u) => u === 'app', getWindow: () => win, Menu: { buildFromTemplate: (t) => t }, Tray: class extends Tray { constructor() { super(); icon = this; } }, powerSaveBlocker: { start: () => { blocks.add(7); return 7; }, stop: (id) => blocks.delete(id) } });
  tray.watch(win);
  return { app, win, blocks, tray, icon, bot: (on, url = 'app', sender = win.webContents) => ipcMain.emit('running', { senderFrame: { url }, sender }, on), item: (label) => icon.menu.find((x) => x.label === label) };
}
{
  const t = make();
  t.win.min = true; t.win.emit('minimize');
  assert.ok(t.win.hidden, 'minimised into the tray');
  t.icon.emit('click');
  assert.ok(!t.win.hidden && !t.win.min);
  t.bot(true, 'https://elsewhere.example'); t.bot(true, 'app', {});
  assert.equal(t.blocks.size, 0, 'only the main page may say so');
  t.bot(true);
  assert.equal(t.blocks.size, 1);
  t.win.close(); t.tray.show(); t.win.close();
  assert.ok(t.win.hidden && !t.win.closed && t.icon.told === 1);
  const awake = t.item('Keep the PC awake while a bot runs');
  awake.click({ checked: false });
  assert.equal(t.blocks.size, 0);
  assert.equal(JSON.parse(readFileSync(path.join(dir, 'tray.json'))).awake, false);
  t.item('Quit').click();
  assert.ok(t.win.closed);
}
{
  const t = make();
  assert.equal(t.item('Keep the PC awake while a bot runs').checked, false, 'remembered');
  t.bot(true); t.bot(false); t.win.close();
  assert.ok(t.win.closed, 'without a bot the window closes as always');
}
assert.doesNotThrow(() => make('linux').win.emit('minimize'));
rmSync(dir, { recursive: true, force: true });
console.log('ok: the tray');
