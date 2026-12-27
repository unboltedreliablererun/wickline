// Alerts of the Screener's Crypto tab: tells which coin has just become overbought, jumped 35% in a
// day, and so on. crypto-screener.js hands over its rows after every refresh, also while the Screener
// is closed; this file decides what is new, shows it (a card, a sound, a system notification) and has
// the settings. They work while the app is open.

import { esc, fixed } from './util.js';
import { locale } from './i18n.js';
import { displayTicker } from './datafeed.js';
import { chime, popUp } from './alerts.js';
import { reloaded } from './sync.js';

const own = () => !!(globalThis.wicklineDesktop?.notify || globalThis.wicklineLite?.notify); // the desktop apps' own pop-up
const AGAIN_MS = 3600000; // the same coin and condition at most once an hour
const LOG = 40;
const pct = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${fixed(Math.abs(v), 1)}%`;

/**
 * value: a row's figure, null while unknown; at: the default level; up: alerts at or above it (else at
 * or below); back: how far it must return past the level before the coin can alert again; candles: known
 * only once the coin's hourly candles are read.
 */
export const CONDITIONS = [
  { id: 'overbought', label: 'Overbought', before: 'RSI', after: 'or more', at: 70, min: 50, max: 99, up: true, back: 3, candles: true, value: (r) => r.rsi, text: (v) => `RSI ${fixed(v, 0)}` },
  { id: 'oversold', label: 'Oversold', before: 'RSI', after: 'or less', at: 30, min: 1, max: 50, up: false, back: 3, candles: true, value: (r) => r.rsi, text: (v) => `RSI ${fixed(v, 0)}` },
  { id: 'rise', label: 'Up in 24 hours', before: '', after: '% or more', at: 35, min: 1, max: 1000, up: true, back: 3, value: (r) => r.c, text: (v) => pct(v) },
  { id: 'fall', label: 'Down in 24 hours', before: '', after: '% or more', at: 20, min: 1, max: 99, up: true, back: 3, value: (r) => (r.c == null ? null : -r.c), text: (v) => pct(-v) },
  { id: 'fast', label: 'Moves in 1 hour', before: '', after: '% or more, up or down', at: 5, min: 0.5, max: 500, up: true, back: 1, candles: true, value: (r) => (r.h1 == null ? null : Math.abs(r.h1)), text: (v, r) => pct(r.h1) },
  { id: 'volume', label: 'Unusual volume', before: '', after: '× the usual or more', at: 3, min: 1.2, max: 100, up: true, back: 0.5, candles: true, value: (r) => r.rv, text: (v) => `${fixed(v, 1)}×` },
  { id: 'high', label: 'New 7-day high', up: true, back: 1, candles: true, value: (r) => r.hi7, text: () => '' },
  { id: 'low', label: 'New 7-day low', up: false, back: 1, candles: true, value: (r) => r.lo7, text: () => '' },
];

/** Finds what is new between refreshes. levels: { condition id: level }, only those switched on. */
export class AlertWatch {
  constructor(now = Date.now) { this.now = now; this.fired = new Map(); this.restart(); }

  /** Starts over: what already holds counts as known, so nothing alerts for it. */
  restart() { this.state = new Map(); this.ready = new Set(); }

  /** → [{ s, id, text }]. complete: every coin's candles have been read once. */
  check(rows, levels, complete) {
    const out = [], now = this.now();
    for (const c of CONDITIONS) {
      if (!Object.hasOwn(levels, c.id)) continue;
      const at = levels[c.id], ready = this.ready.has(c.id);
      for (const r of rows) {
        const v = c.value(r), key = `${r.s}|${c.id}`;
        if (v == null || !Number.isFinite(v)) continue;
        const was = this.state.get(key), hit = c.up ? v >= at : v <= at;
        if (was) { if (c.up ? v < at - c.back : v > at + c.back) this.state.set(key, false); continue; }
        this.state.set(key, hit);
        if (!hit || (was === undefined && !ready)) continue; // true from the start: known, not new
        if (now - (this.fired.get(key) ?? -Infinity) < AGAIN_MS) continue;
        this.fired.set(key, now);
        out.push({ s: r.s, id: c.id, text: c.text(v, r) });
      }
      if (complete || !c.candles) this.ready.add(c.id);
    }
    return out;
  }

  /** Every coin past a level now, as check() gives them; they then count as told. */
  current(rows, levels) {
    const out = [], now = this.now();
    for (const c of CONDITIONS) {
      if (!Object.hasOwn(levels, c.id)) continue;
      for (const r of rows) {
        const key = `${r.s}|${c.id}`, v = c.value(r);
        if (!this.state.get(key) || v == null) continue;
        this.fired.set(key, now);
        out.push({ s: r.s, id: c.id, text: c.text(v, r) });
      }
    }
    return out;
  }

  /** How many coins are past a level now. */
  count(id) { let n = 0; for (const [k, v] of this.state) if (v && k.endsWith(`|${id}`)) n++; return n; }
}

const CSS_TEXT = `
.sca { flex: none; margin: 2px 12px 8px; padding: 10px 14px 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--panel); font-size: 12.5px; display: grid; grid-template-columns: minmax(330px, 1.3fr) minmax(220px, 1fr); gap: 4px 28px; max-height: 60%; overflow-y: auto; }
.sca h4 { margin: 0 0 6px; font-size: 13px; color: var(--text-strong); }
.sca label { display: flex; align-items: center; gap: 7px; min-height: 28px; }
.sca label b { min-width: 118px; font-weight: 600; color: var(--text); }
.sca input[type="checkbox"] { accent-color: var(--accent); margin: 0; }
.sca input[type="number"] { width: 62px; height: 24px; padding: 0 6px; border: 1px solid var(--panel-2); border-radius: var(--radius); background: var(--bg); color: var(--text-strong); font: inherit; }
.sca .muted { color: var(--muted); }
.sca .sca-main { grid-column: 1 / -1; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 16px; padding-bottom: 6px; margin-bottom: 4px; border-bottom: 1px solid var(--border); }
.sca .sca-main b { min-width: 0; font-size: 13px; color: var(--text-strong); }
.sca.off .sca-list { opacity: 0.55; }
.sca .btn-ghost { height: 26px; padding: 0 10px; }
.sca-log button { display: flex; width: 100%; gap: 8px; padding: 4px 6px; border-radius: 5px; text-align: left; }
.sca-log button:hover { background: var(--panel-2); }
.sca-log button b { color: var(--text-strong); }
.sca-log button span:last-child { margin-left: auto; color: var(--muted); }
.sca-note { margin: 6px 0 0; color: var(--muted); font-size: 12px; }
.sca-card { max-height: 50vh; overflow-y: auto; }
.sca-card span[data-sym]:hover b { text-decoration: underline; }
.sc-bell.on { color: var(--accent-text); }
@media (max-width: 760px) { .sca { grid-template-columns: minmax(0, 1fr); } }
`;

export class ScreenerAlerts {
  /** state: { on, sound, use: { id: true }, levels: { id: number }, log }, kept by save(). onPick opens a chart; onSwitch: turned on or off. */
  constructor({ state, save, onPick, onSwitch, allowed = true }) {
    Object.assign(this, { state, save, onPick, onSwitch, allowed });
    if (typeof state.on !== 'boolean') state.on = false;
    if (typeof state.sound !== 'boolean') state.sound = true;
    if (typeof state.popup !== 'boolean') state.popup = true;
    this.first = reloaded?.when !== 'live'; // after the app opened or a change here: also tell which coins are already there, once (not when a sync reloaded the page)
    if (!state.use || typeof state.use !== 'object') state.use = { overbought: true };
    if (!state.levels || typeof state.levels !== 'object') state.levels = {};
    if (!Array.isArray(state.log)) state.log = [];
    this.watch = new AlertWatch();
    this.open = false;
    this.what = '';
    const style = document.createElement('style');
    style.textContent = CSS_TEXT;
    document.head.append(style);
  }

  get on() { return this.allowed && this.state.on; }

  level(c) { const v = Number(this.state.levels[c.id]); return c.at == null ? 0 : v >= c.min && v <= c.max ? v : c.at; }

  levels() { return Object.fromEntries(CONDITIONS.filter((c) => this.state.use[c.id] === true).map((c) => [c.id, this.level(c)])); }

  restart() { this.watch.restart(); this.paintStatus(); }

  /** After a refresh. what: the exchange and filters in words, for the settings. */
  check(rows, complete, what) {
    this.what = what;
    this.watched = rows.length;
    this.complete = complete;
    if (this.on) {
      const found = this.watch.check(rows, this.levels(), complete), already = this.first && complete;
      const list = already ? this.watch.current(rows, this.levels()) : found;
      if (already) this.first = false;
      if (list.length) this.show(list, already);
    }
    this.paintStatus();
  }

  show(found, already = false) {
    const at = Date.now(), coins = new Map(); // one line for a coin, whatever number of conditions
    for (const x of found) {
      const label = CONDITIONS.find((c) => c.id === x.id).label.toLowerCase();
      coins.set(x.s, [...(coins.get(x.s) || []), x.text ? `${label} (${x.text})` : label]);
    }
    const list = [...coins].map(([s, says]) => ({ s, name: displayTicker(s), says: says.join(', ') })), one = list.length === 1;
    this.state.log = [...found.map((x) => ({ ...x, t: at })), ...this.state.log].slice(0, LOG);
    this.save();
    this.paintLog();
    if (this.state.sound) chime();
    const title = one ? `${list[0].name}: ${list[0].says}` : `${list.length} coins ${already ? 'already match your alerts' : 'match your alerts'}`;
    const card = document.createElement('div');
    card.className = 'alert-toast sca-card';
    card.innerHTML = `<b>🔔 ${esc(title)}</b>${one ? '<span>Click to open its chart</span>' : list.slice(0, 12).map((x) => `<span data-sym="${esc(x.s)}"><b>${esc(x.name)}</b> ${esc(x.says)}</span>`).join('')}${list.length > 12 ? `<span>and ${list.length - 12} more, in the Screener's alerts</span>` : ''}<button type="button" aria-label="Dismiss">×</button>`;
    card.addEventListener('click', (e) => {
      if (e.target.closest('button')) { card.remove(); return; }
      const s = e.target.closest('[data-sym]')?.dataset.sym || (one ? list[0].s : null);
      if (!s) return;
      this.onPick(s);
      if (one) card.remove();
    });
    document.querySelector('#alert-toasts')?.prepend(card);
    setTimeout(() => card.remove(), 120000);
    if (this.state.popup) popUp(title, one ? (already ? 'Already there when the alerts started' : 'From your screener alerts') : list.slice(0, 5).map((x) => `${x.name}: ${x.says}`).join('\n') + (list.length > 5 ? `\nand ${list.length - 5} more` : ''), () => this.onPick(found[0].s), `screener-${at}`);
  }

  // --- settings ---------------------------------------------------------------------------------
  /** Puts the settings into box, a part of the Screener that is made anew now and then. */
  mount(box, button) {
    Object.assign(this, { box, button });
    box.innerHTML = '';
    box.addEventListener('change', (e) => this.onChange(e));
    box.addEventListener('click', (e) => this.onClick(e));
    button.addEventListener('click', () => { this.open = !this.open; this.paint(); });
    this.paint();
  }

  paint() {
    if (!this.box) return;
    this.box.hidden = !this.open;
    this.button.setAttribute('aria-expanded', String(this.open));
    this.button.classList.toggle('on', this.on);
    this.button.textContent = this.on ? '🔔 Alerts on' : '🔔 Alerts';
    if (!this.open) return;
    const st = this.state;
    this.box.className = `sca${this.on ? '' : ' off'}`;
    this.box.innerHTML = `<div class="sca-main"><label><input type="checkbox" data-sca="on"${this.on ? ' checked' : ''}${this.allowed ? '' : ' disabled'}><b>Alert me when a coin becomes…</b></label>
        <label><input type="checkbox" data-sca="sound"${st.sound ? ' checked' : ''}>Sound</label><label><input type="checkbox" data-sca="popup"${st.popup ? ' checked' : ''}>Notification</label><button type="button" class="btn-ghost" data-sca-do="test">Try it</button></div>
      <div class="sca-list">${CONDITIONS.map((c) => `<label><input type="checkbox" data-sca-use="${c.id}"${st.use[c.id] === true ? ' checked' : ''}><b>${esc(c.label)}</b>${c.at == null ? '' : `<span class="muted">${esc(c.before)}</span><input type="number" data-sca-level="${c.id}" value="${this.level(c)}" min="${c.min}" max="${c.max}" step="any" aria-label="${esc(c.label)}: level"><span class="muted">${esc(c.after)}</span>`}</label>`).join('')}</div>
      <div><h4>Latest alerts</h4><div class="sca-log"></div></div><div style="grid-column: 1 / -1" class="sca-note" role="status"></div>`;
    this.paintLog();
    this.paintStatus();
  }

  paintLog() {
    const el = this.open && this.box?.querySelector('.sca-log');
    if (!el) return;
    const day = new Date().toDateString();
    el.innerHTML = this.state.log.slice(0, 12).map((x) => {
      const c = CONDITIONS.find((y) => y.id === x.id), d = new Date(x.t);
      return `<button type="button" data-sym="${esc(x.s)}" title="Open the chart"><b>${esc(displayTicker(x.s))}</b><span>${esc(c?.label || '')}${x.text ? `, ${esc(x.text)}` : ''}</span><span>${esc(d.toLocaleString(locale, d.toDateString() === day ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))}</span></button>`;
    }).join('') + (this.state.log.length ? '<button type="button" data-sca-do="clear"><span class="muted">Clear the list</span></button>' : '<span class="muted">None yet</span>');
  }

  paintStatus() {
    const el = this.open && this.box?.querySelector('.sca-note[role]');
    if (!el) return;
    const blocked = !own() && 'Notification' in window && Notification.permission === 'denied' ? ' System notifications are blocked, so alerts only show inside the app.' : '';
    const now = CONDITIONS.filter((c) => this.state.use[c.id] === true).map((c) => [c, this.watch.count(c.id)]).filter(([, n]) => n).map(([c, n]) => `${c.label.toLowerCase()} ${n}`);
    el.textContent = !this.allowed ? 'Alerts run in the main window.'
      : !this.on ? `Watches the exchange and filters chosen above, also while the Screener is closed. The app has to be open.${blocked}`
        : `Watching ${this.watched ?? 0} coins (${this.what}). ${this.complete ? (now.length ? `There now: ${now.join(', ')}. You're told when another coin joins.` : 'None there yet.') : 'Reading charts first, a minute or two. Then you hear which coins are already there, and after that each new one.'} Works while the app is open, also minimised.${blocked}`;
  }

  onChange(e) {
    const d = e.target.dataset;
    if (d.sca === 'on') {
      this.state.on = e.target.checked;
      this.first = true;
      if (this.state.on && !own() && 'Notification' in window && Notification.permission === 'default') Notification.requestPermission().then(() => this.paintStatus()).catch(() => {});
      this.save();
      this.watch.restart();
      this.paint();
      this.onSwitch();
      this.box.querySelector('[data-sca="on"]')?.focus({ preventScroll: true });
      return;
    }
    if (d.sca === 'sound' || d.sca === 'popup') this.state[d.sca] = e.target.checked;
    else if (d.scaUse) this.state.use = { ...this.state.use, [d.scaUse]: e.target.checked };
    else if (d.scaLevel) {
      const c = CONDITIONS.find((x) => x.id === d.scaLevel), v = Number(e.target.value);
      if (e.target.value !== '' && Number.isFinite(v)) this.state.levels = { ...this.state.levels, [c.id]: Math.min(c.max, Math.max(c.min, v)) };
      e.target.value = this.level(c);
    } else return;
    this.save();
    if (!d.sca) { this.first = true; this.watch.restart(); this.onSwitch(); }
  }

  onClick(e) {
    const s = e.target.closest('[data-sym]')?.dataset.sym;
    if (s) { this.onPick(s); return; }
    const what = e.target.closest('[data-sca-do]')?.dataset.scaDo;
    if (what === 'clear') { this.state.log = []; this.save(); this.paintLog(); } else if (what === 'test') this.test();
  }

  async test() {
    if (!own() && 'Notification' in window && Notification.permission === 'default') await Notification.requestPermission().catch(() => {});
    const heard = this.state.sound ? await chime() : null;
    const seen = this.state.popup ? popUp('This is how an alert looks', 'Click it to go to the app and the coin', null, 'screener-test') : null;
    const says = [heard === null ? 'Sound is off' : heard ? 'Sound played: if you heard nothing, check the volume of this app in Windows' : 'The sound was blocked: click anywhere in the app and try again',
      seen === null ? 'notifications are off' : seen ? 'notification sent, click it to come back here' : 'notifications are blocked by the browser'].join('; ');
    const card = document.createElement('div');
    card.className = 'alert-toast';
    card.innerHTML = `<b>🔔 This is how an alert looks</b><span>${esc(says)}</span><button type="button" aria-label="Dismiss">×</button>`;
    card.addEventListener('click', () => card.remove());
    document.querySelector('#alert-toasts')?.prepend(card);
    setTimeout(() => card.remove(), 12000);
    this.paintStatus();
  }
}
