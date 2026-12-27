// The same setups on several PCs, through a file in the user's own private GitHub repository. The Lite app's own
// process talks to GitHub and holds the token (lib/sync.mjs); this file decides what goes in and out.
//
// Synced: what a setups file carries (setups.js), the MP2 savings and the screener's filters and alerts. Never
// keys, tokens or account history. Each saved key goes by itself: changed here → saved to GitHub, changed there →
// taken over, changed on both → the newer one wins. `base` is each key as of the last sync.

import { cleanSetup, collectSetups, isSetupKey, setupsFile, unreadableSetups } from './setups.js';
import { cleanMp2 } from './wallet-mp2.js';
import { writeBlocked } from './storage-lock.js';
import { askConfirm } from './confirm-dialog.js';
import { $, esc, store } from './util.js';
import { locale } from './i18n.js';

const api = globalThis.wicklineLite?.sync || null;
const EVERY = [[5, '5 minutes'], [10, '10 minutes'], [15, '15 minutes'], [30, '30 minutes'], [60, 'hour'], [120, '2 hours'], [240, '4 hours']];
const SCAN_MS = 15000, IDLE_MS = 3 * 60000, RETRY_MS = 3 * 60000;
const MP2 = 'wickline.mp2', SCREENER = 'wickline.screener', WORKSPACE = 'wickline.workspace';
const FLAG = 'wickline.synced'; // sessionStorage: the notice after a reload
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export const isSyncKey = (key) => isSetupKey(key) || key === MP2 || key === SCREENER;

/** What the page was reloaded for: { when: 'start' or 'live', from }, or null. */
export const reloaded = (() => {
  try { const v = JSON.parse(sessionStorage.getItem(FLAG)); sessionStorage.removeItem(FLAG); return isObj(v) ? v : null; } catch { return null; }
})();

/** A short print of a value, to see whether it changed. */
export function printOf(v) {
  const s = JSON.stringify(v);
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return `${s.length.toString(36)}.${(4294967296 * (2097151 & b) + (a >>> 0)).toString(36)}`;
}

/** The list of past alerts stays on its PC: it would make every sync a change. */
const withoutLog = (v) => (isObj(v?.futures?.alerts) ? { ...v, futures: { ...v.futures, alerts: { ...v.futures.alerts, log: [] } } } : v);
const parse = (s) => { try { return s == null ? undefined : JSON.parse(s); } catch { return undefined; } };

/** Everything to sync in `storage`: { data: { key: value }, unreadable: Set of keys to leave alone }. */
export function collect(storage = globalThis.localStorage) {
  const data = collectSetups(storage), unreadable = new Set(unreadableSetups(storage, data));
  const mp2 = parse(storage.getItem(MP2)), sc = parse(storage.getItem(SCREENER));
  if (isObj(mp2)) data[MP2] = mp2; else if (storage.getItem(MP2) != null) unreadable.add(MP2);
  if (isObj(sc)) data[SCREENER] = withoutLog(sc); else if (storage.getItem(SCREENER) != null) unreadable.add(SCREENER);
  return { data, unreadable };
}

/** A value from GitHub made safe, or undefined when it can't be used. */
function cleaned(key, v) {
  if (key === MP2) return cleanMp2(v) || undefined;
  if (key === SCREENER) return isObj(v) ? withoutLog(v) : undefined;
  return cleanSetup(key, v);
}

/** The file's text as { key: { t, v } or { t, gone: true } }; throws when it isn't one. */
export function readFile(text) {
  if (text == null) return null;
  let raw;
  try { raw = JSON.parse(text, (k, v) => { if (k === '__proto__' || k === 'constructor' || k === 'prototype') throw new Error('bad'); return v; }); } catch { raw = null; }
  if (raw?.app !== 'wickline' || raw.kind !== 'sync' || !isObj(raw.keys)) throw new Error('The file in the repository isn\'t a Wickline sync file');
  if (raw.version !== 1) throw new Error('The file comes from a newer Wickline: update this PC\'s app');
  const keys = {};
  for (const [k, e] of Object.entries(raw.keys)) if (isSyncKey(k) && isObj(e) && Number.isFinite(e.t) && (e.gone === true || e.v !== undefined)) keys[k] = e;
  return { keys, by: typeof raw.by === 'string' ? raw.by.slice(0, 40) : '' };
}

/** One key per line, so that GitHub's history shows what changed. */
export const fileText = (keys, by, now) => `{"app":"wickline","kind":"sync","version":1,"by":${JSON.stringify(by)},"saved":${JSON.stringify(new Date(now).toISOString())},"keys":{\n${Object.keys(keys).sort().map((k) => `${JSON.stringify(k)}:${JSON.stringify(keys[k])}`).join(',\n')}\n}}\n`;

/**
 * What a sync does. local: { key: value }; base: { key: print }; times: { key: when it changed here };
 * remote: { key: entry }; prefer: 'theirs' or 'mine' for the first sync, where nothing says which is newer.
 * → { keys: the new file's entries, push: [keys], pull: { key: value or undefined (removed) }, same: [keys] }
 */
export function plan({ local, unreadable = new Set(), base, times, remote, now, prefer = null }) {
  const out = { keys: { ...remote }, push: [], pull: {}, same: [] };
  for (const key of new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)])) {
    if (unreadable.has(key)) continue;
    const r = remote[key], here = key in local ? printOf(local[key]) : '', was = base[key] ?? '';
    const value = r && !r.gone ? cleaned(key, r.v) : undefined;
    if (r && !r.gone && value === undefined) continue; // not usable here: left as it is
    const there = !r ? was : r.gone ? '' : printOf(value); // a key the file lacks says nothing
    if (here === there && r) { out.same.push(key); continue; }
    const mine = here !== was, theirs = there !== was;
    const push = !r || (mine && theirs ? (prefer ? prefer === 'mine' : (times[key] ?? 0) >= r.t) : mine);
    if (!push) { out.pull[key] = value; continue; }
    if (!r && !(key in local)) { out.same.push(key); continue; }
    out.keys[key] = key in local ? { t: Math.min(times[key] ?? now, now), v: local[key] } : { t: Math.min(times[key] ?? now, now), gone: true };
    out.push.push(key);
  }
  return out;
}

const boot = api ? collect() : null; // as the app was closed: before it opens its charts and saves them again

const CSS_TEXT = `
.sy-bar { position: fixed; z-index: 44; left: 50%; bottom: 44px; transform: translateX(-50%); display: flex; align-items: center; gap: 10px; max-width: calc(100vw - 32px); padding: 10px 12px 10px 16px; border: 1px solid var(--border); border-radius: 10px; background: var(--panel); color: var(--text-strong); box-shadow: var(--shadow); font-size: 13px; }
.sy-bar[hidden] { display: none; }
#set-sync select.field { width: auto; }
`;

export class Sync {
  /** flush: saves what is still waiting to be saved; busy: something open that a reload would lose; apply(reload): takes other windows along. */
  constructor({ flush, busy, beforeApply, reload, toast }) {
    Object.assign(this, { flush, busy, beforeApply, reload, toast });
    this.on = !!api;
    if (!this.on) return;
    const s = store.get('sync', null);
    this.state = { every: 30, base: null, times: {}, seen: 0, last: 0, ...(isObj(s) ? s : {}) };
    if (!isObj(this.state.times)) this.state.times = {};
    if (!EVERY.some(([m]) => m === this.state.every)) this.state.every = 30;
    this.connected = false;
    this.busyNow = null;
    this.from = Date.now();
    this.touched = 0;
    this.triedAt = 0;
    this.failed = false;
    for (const type of ['pointerdown', 'keydown', 'wheel']) document.addEventListener(type, () => { this.touched = Date.now(); }, { capture: true, passive: true });
    this.build();
    window.wicklineClosing = () => this.closing();
    document.addEventListener('visibilitychange', () => { if (document.hidden && this.connected && Date.now() - this.triedAt > 120000 && this.changes()) this.run(); });
    this.start();
  }

  async ask(p) { const r = await p; if (r && 'ok' in r) return r.ok; throw Object.assign(new Error(r?.error || 'The app didn\'t answer'), { code: r?.code }); }

  save() { store.set('sync', this.state); }

  async start() {
    try { this.setStatus(await this.ask(api.status())); } catch { return; }
    if (this.lost) this.say('The saved token can\'t be read on this computer: connect again', 'down');
    if (this.connected && this.state.base) { this.scan(boot, this.state.seen || this.from); this.run({ start: true }); }
    setInterval(() => this.tick(), SCAN_MS);
    if (reloaded) this.toast(`Synced${reloaded.from ? `: changes from ${reloaded.from}` : ''}`, 3500);
  }

  setStatus(s) {
    this.connected = s.connected;
    this.pc = s.pc;
    this.repo = s.repo;
    this.lost = s.lost;
    api.watch(this.connected); // whether the window waits for a last sync when it is closed (desktop/lite.cs)
    for (const el of this.box.querySelectorAll('[data-sy-off]')) el.hidden = s.connected;
    for (const el of this.box.querySelectorAll('[data-sy-on]')) el.hidden = !s.connected;
    this.paint();
    if (s.connected && !s.kept) this.say('Connected until the app closes: this computer has no safe place to keep the token');
  }

  // --- what changed here --------------------------------------------------------------------------
  /** Notes when each key changed. at: the time for changes found now. */
  scan(now = collect(), at = Date.now()) {
    const base = this.state.base || {}, times = this.state.times, out = {};
    for (const key of new Set([...Object.keys(base), ...Object.keys(now.data)])) {
      if (now.unreadable.has(key)) continue;
      const h = key in now.data ? printOf(now.data[key]) : '';
      if (h === (base[key] ?? '')) continue;
      out[key] = times[key]?.h === h ? times[key] : { h, t: at };
    }
    this.state.times = out;
    this.state.seen = Date.now();
    this.save();
    return now;
  }

  changes() { this.flush(); this.scan(); return Object.keys(this.state.times).length; }

  tick() {
    if (!this.connected || !this.state.base || writeBlocked(WORKSPACE)) return;
    this.scan();
    const now = Date.now();
    if (now - this.triedAt >= (this.failed ? Math.min(RETRY_MS, this.state.every * 60000) : this.state.every * 60000)) this.run();
    else if (this.waiting && this.free() && now - this.triedAt > 60000) this.run();
    this.paint();
  }

  /** Whether the page may be reloaded now without getting in the way. */
  free() { return !this.busy() && (document.hidden || Date.now() - Math.max(this.touched, this.from) > IDLE_MS); }

  // --- a sync ---------------------------------------------------------------------------------------
  /** start: right after opening; now: asked for by the user; prefer: the first sync; closing: only saves. */
  run(options = {}) {
    if (this.busyNow) return options.now || options.closing ? this.busyNow.then(() => this.run(options)) : this.busyNow;
    this.busyNow = this.sync(options).then(() => { this.failed = false; return true; }, (e) => { this.failed = true; this.say(e.message, 'down'); return false; })
      .finally(() => { this.busyNow = null; this.paint(); });
    this.paint();
    return this.busyNow;
  }

  async sync({ start = false, now = false, prefer = null, closing = false }) {
    this.triedAt = Date.now();
    let done = null;
    for (let turn = 0; !done; turn++) {
      if (turn > 4) throw new Error('Another PC is saving at the same moment: this is tried again shortly');
      const got = await this.ask(api.read()), file = readFile(got.text);
      this.flush();
      // At the start: as the app was closed, unless the user already did something.
      const have = start && !this.touched ? boot : this.scan();
      const times = Object.fromEntries(Object.entries(this.state.times).map(([k, x]) => [k, x.t]));
      const p = plan({ local: have.data, unreadable: have.unreadable, base: this.state.base || {}, times, remote: file?.keys || {}, now: Date.now(), prefer });
      if (prefer === 'theirs' && Object.keys(p.pull).length && !this.saved) {
        const mine = { ...setupsFile({ data: collectSetups() }), mp2: have.data[MP2] || null };
        await this.ask(api.write({ text: JSON.stringify(mine, null, 1), backup: true, message: 'setups before the first sync' }));
        this.saved = true;
      }
      if (p.push.length) {
        const n = p.push.length, r = await this.ask(api.write({ text: fileText(p.keys, this.pc, Date.now()), sha: got.sha, message: `${n} change${n === 1 ? '' : 's'}` }));
        if (r.conflict) continue;
      }
      done = { ...p, by: file?.by || '', have };
    }
    const base = { ...(this.state.base || {}) }, keep = (k, v) => { if (v === undefined) delete base[k]; else base[k] = printOf(v); };
    for (const k of [...done.push, ...done.same]) keep(k, done.have.data[k]);
    this.state.base = base;
    this.state.last = Date.now();
    this.scan(done.have);
    this.waiting = null;
    this.say('');
    if (closing) return;
    // Another chart opened on the other PC is no reason to change this one's while it is in use.
    const pull = Object.keys(done.pull).filter((k) => start || now || prefer || k !== WORKSPACE);
    if (!pull.length) { this.bar.hidden = true; return; }
    const live = !(start && !this.touched);
    if (!prefer && !now && live && !this.free()) {
      this.waiting = { n: pull.length, by: done.by };
      if (!this.later) this.showBar();
      return;
    }
    if (now && this.busy() === 'unsaved' && !await askConfirm('Your script has unsaved changes. Load the other PC\'s changes and lose them?', { ok: 'Load' })) { this.waiting = { n: pull.length, by: done.by }; return; }
    this.take(Object.fromEntries(pull.map((k) => [k, done.pull[k]])), { when: live && !prefer ? 'live' : 'start', from: done.by === this.pc ? '' : done.by });
  }

  /** Puts another PC's values into this one and reloads the page with them. All or nothing. */
  take(pull, note) {
    this.beforeApply(); // other windows, and this one, stop saving their old state
    const before = new Map(Object.keys(pull).map((k) => [k, localStorage.getItem(k)]));
    const put = (k, s) => { if (s == null) store.drop(k); else store.put(k, s); };
    try {
      for (const [k, v] of Object.entries(pull)) {
        const own = k === SCREENER && v ? parse(before.get(k))?.futures?.alerts?.log : null;
        put(k, v === undefined ? null : JSON.stringify(own && v.futures?.alerts ? { ...v, futures: { ...v.futures, alerts: { ...v.futures.alerts, log: own } } } : v));
      }
      const base = this.state.base;
      for (const [k, v] of Object.entries(pull)) { if (v === undefined) delete base[k]; else base[k] = printOf(v); delete this.state.times[k]; }
      this.save();
    } catch {
      for (const [k, s] of before) { try { put(k, s); } catch { /* full */ } }
      note = { when: 'live', from: '' };
    }
    try { sessionStorage.setItem(FLAG, JSON.stringify(note)); } catch { /* no notice then */ }
    this.reload();
  }

  /** The window is being closed: a last sync if anything changed, then it may go. */
  async closing() {
    try { if (this.connected && this.state.base && !writeBlocked(WORKSPACE) && this.changes()) await this.run({ closing: true }); } catch { /* next time */ }
    api.closed();
  }

  // --- settings --------------------------------------------------------------------------------------
  build() {
    const style = document.createElement('style');
    style.textContent = CSS_TEXT;
    document.head.append(style);
    this.box = document.createElement('div');
    this.box.id = 'set-sync';
    this.box.className = 'set-history';
    this.box.innerHTML = `
      <div class="set-sec">Sync between PCs</div>
      <p class="form-note">Keeps layouts, watchlists, drawings, indicators, scripts, alerts, shortcuts, screener settings and MP2 savings the same on your PCs, in a private GitHub repository of yours. Your Binance key and IBKR token are never synced.</p>
      <div data-sy-off>
        <p class="form-note">1. <a href="https://github.com/new" target="_blank" rel="noopener">Create a repository</a> and set it to <b>Private</b>.<br>
          2. <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">Create a fine-grained token</a>: choose <b>Only select repositories</b> and that one, then under Permissions add <b>Contents: Read and write</b>.</p>
        <label><span>Repository</span><input id="set-sy-repo" class="field" autocomplete="off" spellcheck="false" placeholder="your-name/wickline-sync"></label>
        <label><span>Token</span><input id="set-sy-token" class="field" type="password" autocomplete="off" spellcheck="false" placeholder="github_pat_…"></label>
      </div>
      <label data-sy-on hidden><span>Sync every</span><select id="set-sy-every" class="field">${EVERY.map(([m, l]) => `<option value="${m}">${l}</option>`).join('')}</select></label>
      <p class="form-note set-alpaca-row"><span id="set-sy-status" role="status"></span><span class="spacer"></span>
        <button type="button" id="set-sy-remove" class="btn-ghost" data-sy-on hidden>Disconnect</button><button type="button" id="set-sy-now" class="btn-ghost" data-sy-on hidden>Sync now</button><button type="button" id="set-sy-connect" class="btn-ghost" data-sy-off>Connect</button></p>`;
    ($('#set-binance') || $('#set-history')).after(this.box);
    const every = $('#set-sy-every');
    every.value = String(this.state.every);
    every.addEventListener('change', () => { this.state.every = Number(every.value); this.save(); this.paint(); });
    $('#set-sy-connect').addEventListener('click', () => this.connect());
    $('#set-sy-now').addEventListener('click', () => (this.state.base ? this.run({ now: true }) : this.first()));
    $('#set-sy-remove').addEventListener('click', () => this.disconnect());
    for (const id of ['#set-sy-repo', '#set-sy-token']) $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); this.connect(); } });
    this.bar = document.createElement('div');
    this.bar.className = 'sy-bar';
    this.bar.hidden = true;
    this.bar.setAttribute('role', 'status');
    document.body.append(this.bar);
    this.bar.addEventListener('click', (e) => {
      const what = e.target.closest('[data-sy]')?.dataset.sy;
      if (!what) return;
      this.bar.hidden = true;
      if (what === 'load') this.run({ now: true }); else this.later = true; // taken over once the app isn't in use
    });
  }

  showBar() {
    this.bar.innerHTML = `<span>${esc(`New changes from ${this.waiting.by && this.waiting.by !== this.pc ? this.waiting.by : 'another PC'}`)}</span><button type="button" class="btn-primary" data-sy="load">Load now</button><button type="button" class="btn-ghost" data-sy="later">Later</button>`;
    this.bar.hidden = false;
  }

  say(text, tone = '') { this.text = text; this.tone = tone; this.paint(); }

  paint() {
    const el = $('#set-sy-status'), time = (t) => new Date(t).toLocaleString(locale, { ...(Date.now() - t > 20 * 3600000 ? { day: 'numeric', month: 'short' } : {}), hour: '2-digit', minute: '2-digit' });
    const says = this.busyNow || this.working ? 'Syncing…' : this.text || (this.connected ? `${this.repo}: ${this.state.last ? `synced ${time(this.state.last)}` : 'not synced yet'}${this.waiting ? ', changes from another PC are waiting' : ''}` : '');
    if (el.textContent !== says) el.textContent = says;
    el.style.color = !this.busyNow && this.text && this.tone ? `var(--${this.tone})` : '';
    for (const b of this.box.querySelectorAll('button')) b.disabled = !!(this.busyNow || this.working);
  }

  async connect() {
    if (this.working) return;
    this.working = true;
    this.paint();
    try {
      const s = await this.ask(api.connect({ repo: $('#set-sy-repo').value, token: $('#set-sy-token').value }));
      $('#set-sy-token').value = '';
      Object.assign(this.state, { base: null, times: {}, last: 0 });
      this.save();
      this.text = '';
      this.setStatus(s);
      this.working = false;
      await this.first();
    } catch (e) { this.say(e.message, 'down'); } finally { this.working = false; this.paint(); }
  }

  /** The token came from a key file (key-file.js). A PC that already syncs with that repository goes on as it was. */
  async adopt() {
    const repo = this.repo, had = this.connected && this.state.base;
    try { this.setStatus(await this.ask(api.status())); } catch (e) { this.say(e.message, 'down'); return; }
    if (!this.connected || (had && repo === this.repo)) return;
    Object.assign(this.state, { base: null, times: {}, last: 0 });
    this.save();
    this.text = '';
    await this.first();
  }

  /** The first sync of this PC: with setups already in the repository the user says whose count. */
  async first() {
    this.saved = false;
    let prefer = 'mine';
    try {
      const file = readFile((await this.ask(api.read())).text);
      if (file && Object.keys(file.keys).length) {
        const theirs = await askConfirm(`The repository already has setups${file.by ? ` from ${file.by}` : ''}. Load them on this PC? This PC's own setups are first saved in the repository's "backups" folder.`, { ok: 'Load them' });
        if (!theirs) {
          if (!await askConfirm('Then use this PC\'s setups on your other PCs instead? Where both have the same thing, such as a watchlist, this PC\'s wins.', { ok: 'Use this PC\'s' })) { this.say('Connected, but not synced yet: press Sync now to choose'); return; }
        } else prefer = 'theirs';
      }
    } catch (e) { this.say(e.message, 'down'); return; }
    await this.run({ prefer });
  }

  async disconnect() {
    if (!await askConfirm('Stop syncing on this PC? Your setups stay here and in the repository. To switch the token off completely, also delete it in GitHub.', { ok: 'Disconnect' })) return;
    try {
      const s = await this.ask(api.disconnect());
      Object.assign(this.state, { base: null, times: {}, last: 0 });
      this.save();
      this.waiting = null;
      this.bar.hidden = true;
      this.text = '';
      this.setStatus(s);
    } catch (e) { this.say(e.message, 'down'); }
  }
}
