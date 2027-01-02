// The Wallet page of the desktop apps, for the Binance account connected in the settings and the
// Interactive Brokers reports connected here (wallet-ibkr.js), both read only, and for Pag-IBIG MP2
// savings typed in by hand (wallet-mp2.js); wallet-all.js has them together. For Binance: a calendar of each day's futures profit, and everything held in Spot, Earn, Futures and the other
// wallets. desktop/binance.mjs reads the account; binance-account.js opens this page's connection to it.

import { $, esc, store, fixed, formatNumber, smartDecimals } from './util.js';
import { locale } from './i18n.js';
import { IbkrView } from './wallet-ibkr.js';
import { Mp2View } from './wallet-mp2.js';
import { AllView } from './wallet-all.js';

const REFRESH_MS = 60000;
const DUST = 1; // dollars: smaller holdings are folded away

const pad = (n) => String(n).padStart(2, '0');
export const keyOf = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`;
export const dateOf = (key) => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d); };
export const netOf = (c) => c.pnl + c.funding + c.fees;

/** One day's coins added up: { pnl, funding, fees, net }, or null for a day without any. */
export function dayTotal(coins) {
  const list = Object.values(coins || {});
  if (!list.length) return null;
  const out = { pnl: 0, funding: 0, fees: 0 };
  for (const c of list) for (const k of ['pnl', 'funding', 'fees']) out[k] += c[k] || 0;
  return { ...out, net: netOf(out) };
}

/** A span of days summed up: totals, winning and losing days, the best and worst, and each coin's part (largest first). */
export function summaryOf(days, keep = () => true) {
  const out = { net: 0, pnl: 0, funding: 0, fees: 0, up: 0, down: 0, upSum: 0, downSum: 0, best: null, worst: null, coins: [] };
  const coins = new Map();
  for (const day of Object.keys(days || {}).sort()) {
    if (!keep(day)) continue;
    const d = dayTotal(days[day]);
    if (!d) continue;
    for (const k of ['net', 'pnl', 'funding', 'fees']) out[k] += d[k];
    if (d.net > 0) { out.up++; out.upSum += d.net; } else if (d.net < 0) { out.down++; out.downSum += d.net; }
    if (!out.best || d.net > out.best.net) out.best = { day, net: d.net };
    if (!out.worst || d.net < out.worst.net) out.worst = { day, net: d.net };
    for (const [s, c] of Object.entries(days[day])) {
      const x = coins.get(s) || { symbol: s, pnl: 0, funding: 0, fees: 0, days: 0 };
      for (const k of ['pnl', 'funding', 'fees']) x[k] += c[k] || 0;
      x.days++;
      coins.set(s, x);
    }
  }
  out.coins = [...coins.values()].map((c) => ({ ...c, net: netOf(c) })).sort((a, b) => Math.abs(b.net) - Math.abs(a.net));
  return out;
}

/** The weeks of a month as rows of 7 day numbers (null outside the month). first: 0 Sunday … 6 Saturday. */
export function weeksOf(y, m, first = 0) {
  const lead = (new Date(y, m, 1).getDay() - first + 7) % 7, n = new Date(y, m + 1, 0).getDate();
  const cells = [...Array(lead).fill(null), ...Array.from({ length: n }, (_, i) => i + 1)];
  while (cells.length % 7) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));
}

/**
 * The month or year chooser that opens from a calendar's title. mode: 'month' or 'year'; y, m: what is shown;
 * from, to: the first and last "YYYY-MM" there is anything of; note(key): a small line under a month or year.
 */
export function pickerHtml({ mode, y, m, from, to, note = () => '' }) {
  const [y0, y1] = [Number(from.slice(0, 4)), Number(to.slice(0, 4))], cell = (key, label, on, off) => `<button type="button" data-pick="${key}" class="${on ? 'on' : ''}"${on ? ' aria-current="true"' : ''}${off ? ' disabled' : ''}><b>${esc(label)}</b><small>${off ? '' : note(key)}</small></button>`;
  if (mode === 'year') {
    const last = Math.max(y1, y0 + 11);
    return `<div class="wa-pick" role="group" aria-label="Choose a year"><div class="wa-pick-top"><b>Choose a year</b></div><div class="wa-pick-grid">${Array.from({ length: Math.max(12, last - y0 + 1) }, (_, i) => last - Math.max(12, last - y0 + 1) + 1 + i).map((v) => cell(String(v), String(v), v === y, v < y0 || v > y1)).join('')}</div></div>`;
  }
  const names = Array.from({ length: 12 }, (_, i) => new Date(2023, i, 1).toLocaleDateString(locale, { month: 'short' }));
  return `<div class="wa-pick" role="group" aria-label="Choose a month"><div class="wa-pick-top"><button type="button" class="tb-btn icon" data-pick-year="${y - 1}" aria-label="Earlier year"${y <= y0 ? ' disabled' : ''}>‹</button><button type="button" class="wa-pick-y" data-do="pick-year" title="Choose a year">${y} ▾</button><button type="button" class="tb-btn icon" data-pick-year="${y + 1}" aria-label="Later year"${y >= y1 ? ' disabled' : ''}>›</button></div>
    <div class="wa-pick-grid">${names.map((n, i) => { const k = `${y}-${pad(i + 1)}`; return cell(k, n, i === m, k < from || k > to); }).join('')}</div>
    <button type="button" class="btn-ghost" data-pick="${to}">Go to the latest month</button></div>`;
}

const CSS_TEXT = `
.wa-card { width: min(1060px, 100%); max-height: 88vh; }
#wallet-modal { padding-top: 5vh; }
.wa-head { display: flex; align-items: center; gap: 8px; }
.wa-head .st-tabs { margin: 0 0 0 10px; }
.wa-head .st-tabs button { font-size: 13px; }
.wa-seg { display: flex; margin-left: 8px; padding: 2px; border-radius: 8px; background: var(--panel-2); font-size: 13px; }
.wa-seg button { padding: 4px 11px; border-radius: 6px; color: var(--muted); font-weight: 600; }
.wa-seg button.on { background: var(--panel); color: var(--text-strong); }
.wa-body { overflow-y: auto; padding: 4px 18px 18px; font-variant-numeric: tabular-nums; min-height: 320px; }
.wa-hero { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; margin: 4px 0 14px; }
.wa-hero b { font-size: 30px; font-weight: 650; color: var(--text-strong); }
.wa-hero span { color: var(--muted); }
.wa-tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 8px; margin-bottom: 14px; }
.wa-tile { background: var(--panel-2); border-radius: 8px; padding: 9px 12px; min-width: 0; }
.wa-tile span, .wa-tile small { display: block; color: var(--muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wa-tile b { display: block; font-size: 17px; color: var(--text-strong); }
.wa-gain, .wa-tile b.wa-gain { color: var(--up); } .wa-loss, .wa-tile b.wa-loss { color: var(--down); }
.wa-month { display: flex; align-items: center; gap: 6px; margin-bottom: 8px; }
.wa-month { position: relative; }
.wa-title { min-width: 150px; padding: 5px 10px; border-radius: 6px; font-size: 15px; font-weight: 700; color: var(--text-strong); text-align: center; }
.wa-title:hover, .wa-title[aria-expanded="true"] { background: var(--panel-2); } .wa-title::after { content: " ▾"; color: var(--muted); font-size: 12px; }
.wa-pick { position: absolute; z-index: 5; top: calc(100% + 4px); left: 0; width: min(300px, 100%); padding: 10px; border: 1px solid var(--border); border-radius: 10px; background: var(--panel); box-shadow: var(--shadow); }
.wa-pick-top { display: flex; align-items: center; justify-content: space-between; min-height: 32px; margin-bottom: 6px; } .wa-pick-top > b { padding-left: 6px; }
.wa-pick-y { padding: 5px 14px; border-radius: 6px; font-size: 15px; font-weight: 700; color: var(--text-strong); } .wa-pick-y:hover { background: var(--panel-2); }
.wa-pick-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
.wa-pick-grid button { min-height: 48px; border-radius: 7px; background: var(--panel-2); } .wa-pick-grid button:hover:not(:disabled) { box-shadow: inset 0 0 0 2px var(--text); }
.wa-pick-grid button b { display: block; min-width: 0; font-size: 13.5px; } .wa-pick-grid button small { display: block; font-size: 11px; color: var(--muted); }
.wa-pick-grid button.on { box-shadow: inset 0 0 0 2px var(--accent); } .wa-pick-grid button:disabled { background: none; opacity: 0.4; }
.wa-pick > .btn-ghost { width: 100%; margin-top: 8px; }
.wa-month b { font-size: 15px; color: var(--text-strong); min-width: 150px; text-align: center; }
.wa-cols { display: grid; grid-template-columns: minmax(0, 1.75fr) minmax(230px, 1fr); gap: 18px; align-items: start; }
.wa-cal { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 4px; }
.wa-dow { color: var(--muted); font-size: 11px; text-align: center; padding-bottom: 2px; }
.wa-day { position: relative; aspect-ratio: 1.3; min-height: 46px; border-radius: 6px; background: var(--panel-2); padding: 5px 7px; text-align: left; display: flex; flex-direction: column; justify-content: space-between; overflow: hidden; }
.wa-day i { font-style: normal; font-size: 11px; color: var(--muted); }
.wa-day b { font-size: 12.5px; font-weight: 650; color: var(--text-strong); white-space: nowrap; }
.wa-day.none { background: none; box-shadow: inset 0 0 0 1px var(--border); cursor: default; }
.wa-day.today i { color: var(--accent-text); font-weight: 700; }
button.wa-day:hover, .wa-day.on { box-shadow: inset 0 0 0 2px var(--text); }
.wa-side h4, .wa-body h4 { margin: 0 0 6px; font-size: 13px; color: var(--text-strong); }
.wa-table { width: 100%; border-collapse: collapse; }
.wa-table th { color: var(--muted); font-weight: 500; font-size: 12px; text-align: right; padding: 4px 6px; border-bottom: 1px solid var(--border); white-space: nowrap; }
.wa-table td { text-align: right; padding: 6px; border-bottom: 1px solid var(--border); white-space: nowrap; }
.wa-table th:first-child, .wa-table td:first-child { text-align: left; padding-left: 0; }
.wa-table small { color: var(--muted); }
.wa-table button { font-weight: 650; color: var(--text-strong); padding: 0; }
.wa-table button:hover { text-decoration: underline; }
.wa-note { color: var(--muted); font-size: 12px; margin: 10px 0 0; }
.wa-line { margin: 18px 0 0; position: relative; }
.wa-line svg { display: block; width: 100%; height: 170px; touch-action: none; }
.wa-tip { position: absolute; top: 18px; pointer-events: none; background: var(--panel); border: 1px solid var(--border); box-shadow: var(--shadow); border-radius: 6px; padding: 5px 8px; font-size: 12px; white-space: nowrap; }
.wa-tip b { color: var(--text-strong); }
.wa-share { height: 6px; border-radius: 3px; background: var(--panel-2); min-width: 60px; } .wa-share i { display: block; height: 100%; border-radius: 3px; background: var(--muted); }
.wa-form { max-width: 660px; margin: 6px auto 10px; }
.wa-form ol { margin: 0 0 16px; padding-left: 20px; } .wa-form li { margin: 0 0 9px; line-height: 1.5; } .wa-form li ul { margin: 5px 0 0; padding-left: 18px; } .wa-form li li { margin: 0 0 2px; }
.wa-form h4 { font-size: 15px; margin: 0 0 8px; }
.wa-form label { display: grid; grid-template-columns: 120px minmax(0, 1fr); align-items: center; gap: 10px; margin-bottom: 8px; }
.wa-form .wa-go { display: flex; align-items: center; gap: 12px; justify-content: flex-end; } .wa-form .wa-go span { flex: 1; color: var(--muted); }
.mp-accounts, .mp-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; } .mp-accounts { margin: 2px 0 12px; }
.mp-row { margin-top: 10px; gap: 8px 12px; } .mp-row label { display: flex; align-items: center; gap: 8px; } .mp-row .field { width: 96px; } .mp-row .muted { color: var(--muted); }
.mp-edit { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 10px 14px; margin: 0 0 14px; padding: 12px 14px; border: 1px solid var(--border); border-radius: 8px; }
.mp-edit label { display: grid; gap: 4px; } .mp-edit label > span { color: var(--muted); font-size: 12px; } .mp-edit .select { background-color: var(--panel-2); border-radius: var(--radius); }
.mp-months { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px 10px; } .mp-months label { display: grid; gap: 3px; } .mp-months span { color: var(--muted); font-size: 12px; } .mp-months .field { width: 100%; text-align: right; font-variant-numeric: tabular-nums; } .mp-months .field:disabled { opacity: 0.4; }
.wa-foot { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 12px; } .wa-foot .wa-note { margin: 0; flex: 1; min-width: 220px; }
.wa-empty { text-align: center; color: var(--muted); padding: 60px 20px; } .wa-empty p { margin: 0 0 14px; }
@media (max-width: 760px) { .wa-cols { grid-template-columns: minmax(0, 1fr); } .wa-day { padding: 3px 4px; } .wa-day b { font-size: 10.5px; } }
`;

const ICON = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" d="M4 7.5h14.5a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18zm0 0a2 2 0 0 1 2-2h11v2M20 11.5h-4a2 2 0 0 0 0 4h4"/></svg>';
const EYE = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.7" d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8" fill="none" stroke="currentColor" stroke-width="1.7"/></svg>';

export class WalletPage {
  /** api: the account's calls; ask: unwraps their answers; connected(): whether there is a key; onPick(symbol): opens a chart; tell(title, text, onClick): shows a reminder, or null. */
  constructor({ api, ask, connected, onPick, tell = null }) {
    Object.assign(this, { api, ask, connected, onPick, tell });
    this.tab = 'profit';
    const now = new Date();
    this.y = now.getFullYear();
    this.m = now.getMonth();
    this.day = null;
    this.pick = null; // the chooser of the calendar's title: 'month' or 'year'
    this.allCoins = false;
    this.run = 0;
    this.unit = '$';
    this.ibkr = new IbkrView(this);
    const last = store.get('binanceView', {}).walletAccount;
    this.account = ['mp2', 'binance'].includes(last) || (last === 'ibkr' && this.ibkr.on) ? last : 'all';
    this.part = ['futures', 'spot'].includes(store.get('binanceView', {}).walletPart) ? store.get('binanceView', {}).walletPart : 'all';
    const style = document.createElement('style');
    style.textContent = CSS_TEXT;
    document.head.append(style);
    const btn = document.createElement('button');
    btn.id = 'wallet-btn';
    btn.className = 'tb-btn icon';
    btn.title = 'Wallet: your Binance, IBKR and MP2 savings';
    btn.setAttribute('aria-label', 'Wallet');
    btn.innerHTML = ICON;
    $('#settings-btn').before(btn);
    btn.addEventListener('click', () => this.open());
    const el = this.el = document.createElement('div');
    el.id = 'wallet-modal';
    el.className = 'modal';
    el.hidden = true;
    el.innerHTML = `<div class="modal-card wa-card" role="dialog" aria-modal="true" aria-label="Wallet" tabindex="-1">
      <div class="modal-head wa-head"><span>Wallet</span>
        <div class="wa-seg" role="group" aria-label="Account"><button type="button" data-account="all">All</button><button type="button" data-account="binance">Binance</button><button type="button" data-account="ibkr">IBKR</button><button type="button" data-account="mp2">MP2</button></div>
        <div class="st-tabs" role="group"><button type="button" data-tab="profit">Profit calendar</button><button type="button" data-tab="coins"></button></div>
        <span style="flex:1"></span>
        <button type="button" class="tb-btn icon" data-do="hide" aria-label="Hide amounts">${EYE}</button>
        <button type="button" class="close" aria-label="Close">×</button></div>
      <div class="wa-body"></div></div>`;
    document.body.append(el);
    this.body = $('.wa-body', el);
    $('[data-account="ibkr"]', el).hidden = !this.ibkr.on;
    this.mp2 = new Mp2View(this);
    this.all = new AllView(this);
    el.addEventListener('mousedown', (e) => { if (e.target === el) this.close(); });
    el.addEventListener('click', (e) => this.onClick(e));
    // The app's own keys must not act behind the page.
    document.addEventListener('keydown', (e) => {
      if (el.hidden) return;
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); if (this.pick) { this.pick = null; this.paint(); this.el.querySelector('[data-do="pick"]')?.focus({ preventScroll: true }); } else this.close(); return; }
      if (e.key === 'Enter' && e.target.closest?.('.wa-form input')) { e.preventDefault(); this.body.querySelector('[data-do="ib-connect"]')?.click(); return; }
      if (e.key !== 'Tab') return;
      const all = [...el.querySelectorAll('button:not(:disabled), input, select, a[href]')].filter((x) => x.offsetParent), at = all.indexOf(document.activeElement);
      if (e.shiftKey ? at <= 0 : at === all.length - 1) { e.preventDefault(); all.at(e.shiftKey ? -1 : 0).focus(); }
    }, true);
    setInterval(() => { if (!el.hidden && !document.hidden) this.load(); }, REFRESH_MS + 1000);
  }

  get hidden() { return !!store.get('binanceView', {}).hideAmounts; }

  open() {
    this.el.hidden = false;
    this.before = document.activeElement;
    $('.wa-card', this.el).focus({ preventScroll: true });
    this.paint();
    this.load();
  }

  openAt(account) { this.account = account; this.pick = this.day = null; if (this.el.hidden) this.open(); else { this.paint(); this.load(); } }

  close() { this.el.hidden = true; this.before?.focus?.({ preventScroll: true }); }

  /** The key was connected, replaced or removed: nothing of the earlier account stays. */
  reset() {
    this.run++;
    this.held = this.earned = this.spot = this.heldError = this.earnedError = this.spotError = null;
    if (this.account !== 'binance' && this.account !== 'all') return;
    this.day = null;
    if (!this.el.hidden) { this.paint(); this.load(); }
  }

  async load() {
    if (this.account === 'mp2') { this.mp2.load(); return; }
    if (this.account === 'all') this.ibkr.load().then(() => this.all.load());
    if (this.account === 'ibkr') { this.ibkr.load(); return; }
    if (!this.connected()) return;
    const run = this.run, mine = () => run === this.run && !this.el.hidden && (this.account === 'binance' || this.account === 'all');
    const read = async (name, call) => {
      try { const r = await this.ask(call()); if (run === this.run) { this[name] = r; this[`${name}Error`] = null; } } catch (e) { if (run === this.run) this[`${name}Error`] = e.message; }
      if (mine()) this.paint();
    };
    await Promise.all([read('held', () => this.api.wallet()), read('earned', () => this.api.performance()), this.api.spot && read('spot', () => this.api.spot())]);
  }

  onClick(e) {
    const b = e.target.closest('button');
    if (this.pick && !e.target.closest('.wa-pick, [data-do="pick"]')) { this.pick = null; this.el.querySelector('.wa-pick')?.remove(); this.el.querySelector('[data-do="pick"]')?.setAttribute('aria-expanded', 'false'); }
    if (!b) return;
    if (b.dataset.do === 'pick' || b.dataset.do === 'pick-year' || b.dataset.pick || b.dataset.pickYear) { this.choose(b.dataset); return; }
    if (b.classList.contains('close')) { this.close(); return; }
    const d = b.dataset;
    if (d.do?.startsWith('ib-')) { this.ibkr.act(d.do); return; }
    if (d.do?.startsWith('mp-')) { this.mp2.act(d.do, b); return; }
    if (d.do?.startsWith('al-')) { this.all.act(d.do); this.el.querySelector(`[data-do="${d.do}"]`)?.focus({ preventScroll: true }); return; }
    if (d.account) {
      if (d.account === this.account) return;
      this.account = d.account;
      this.pick = null;
      this.day = null;
      store.set('binanceView', { ...store.get('binanceView', {}), walletAccount: d.account });
      this.paint();
      this.load();
    } else if (d.tab) this.tab = d.tab;
    else if (d.part) { this.part = d.part; this.day = null; store.set('binanceView', { ...store.get('binanceView', {}), walletPart: d.part }); }
    else if (d.day) this.day = this.day === d.day ? null : d.day;
    else if (d.sym) { this.close(); this.onPick(d.sym); return; } else if (d.do === 'hide') store.set('binanceView', { ...store.get('binanceView', {}), hideAmounts: !this.hidden });
    else if (d.do === 'dust') this.allCoins = !this.allCoins;
    else if (d.do === 'connect') { this.close(); $('#settings-btn').click(); setTimeout(() => $('#set-binance')?.scrollIntoView({ block: 'center' }), 60); return; } else if (d.do === 'prev' || d.do === 'next') {
      const x = new Date(this.y, this.m + (d.do === 'next' ? 1 : -1), 1);
      this.y = x.getFullYear(); this.m = x.getMonth(); this.day = null;
    }
    this.paint();
    const again = d.day ? `[data-day="${d.day}"]` : d.do ? `[data-do="${d.do}"]` : d.tab ? `[data-tab="${d.tab}"]` : d.part ? `[data-part="${d.part}"]` : d.account ? `[data-account="${d.account}"]` : null;
    if (again) this.el.querySelector(again)?.focus({ preventScroll: true });
  }

  // --- figures ----------------------------------------------------------------------------------
  usd(v, sign = false, d = 2) {
    if (v == null) return '—';
    if (this.hidden) return '••••';
    const r = Math.abs(v) < 0.005 ? 0 : v;
    return `${r < 0 ? '−' : sign && r > 0 ? '+' : ''}${this.unit}${formatNumber(Math.abs(r), d)}`;
  }

  short(v) {
    if (this.hidden) return v > 0 ? '+' : v < 0 ? '−' : '0';
    const a = Math.abs(v), s = v < 0 ? '−' : '+';
    return a < 0.005 ? '0' : `${s}${a >= 1e6 ? `${fixed(a / 1e6, 1)}M` : a >= 1e4 ? `${fixed(a / 1e3, 1)}K` : a >= 100 ? formatNumber(a, 0) : fixed(a, 2)}`;
  }

  tone(v) { return v > 0.005 ? 'wa-gain' : v < -0.005 ? 'wa-loss' : ''; }

  // --- painting ---------------------------------------------------------------------------------
  paint() {
    const ib = this.account === 'ibkr', mp = this.account === 'mp2', all = this.account === 'all';
    this.unit = mp ? '₱' : ib ? this.ibkr.unit : '$';
    this.el.querySelector('[data-tab="coins"]').textContent = ib ? 'My holdings' : 'My coins';
    for (const b of this.el.querySelectorAll('[data-account]')) { b.classList.toggle('on', b.dataset.account === this.account); b.setAttribute('aria-pressed', String(b.dataset.account === this.account)); }
    $('.st-tabs', this.el).hidden = mp || all || (ib && !this.ibkr.connected);
    for (const b of this.el.querySelectorAll('[data-tab]')) { b.classList.toggle('on', b.dataset.tab === this.tab); b.setAttribute('aria-pressed', String(b.dataset.tab === this.tab)); }
    const eye = this.el.querySelector('[data-do="hide"]');
    eye.classList.toggle('on', this.hidden);
    eye.title = this.hidden ? 'Show amounts' : 'Hide amounts';
    eye.setAttribute('aria-label', eye.title);
    const top = this.body.scrollTop;
    if (all) {
      this.all.paint();
      this.body.scrollTop = top;
      this.wireLine();
      return;
    }
    if (mp) {
      this.mp2.paint();
      this.body.scrollTop = top;
      return;
    }
    if (ib) {
      this.ibkr.paint();
      this.body.scrollTop = top;
      this.wireLine();
      return;
    }
    if (!this.connected()) {
      this.body.innerHTML = '<div class="wa-empty"><p>Connect a read-only Binance key to see your balance and daily profit here.</p><button type="button" class="btn-primary" data-do="connect">Connect in settings</button></div>';
      return;
    }
    this.body.innerHTML = this.tab === 'coins' ? this.coinsHtml() : this.profitHtml();
    this.body.scrollTop = top;
    if (this.tab === 'profit') this.wireLine();
  }

  wait(error, text) { return `<div class="wa-empty"><p>${error ? esc(error) : text}</p></div>`; }

  /** The chooser: opened or closed, a year or month picked. MP2's calendar has years only. */
  choose({ do: what, pick, pickYear }) {
    const years = this.account === 'mp2';
    let focus = '[data-do="pick"]';
    if (what === 'pick') { this.pick = this.pick ? null : years ? 'year' : 'month'; if (this.pick) focus = '.wa-pick .on'; } else if (what === 'pick-year') { this.pick = 'year'; focus = '.wa-pick .on'; } else if (pickYear) { this.y = Number(pickYear); this.day = null; focus = `[data-pick-year="${this.y + (this.y > this.wasYear ? 1 : -1)}"]`; } else if (years) { this.mp2.year = Number(pick); this.pick = null; } else {
      this.day = null;
      this.y = Number(pick.slice(0, 4));
      if (pick.length === 4) { this.pick = 'month'; focus = '.wa-pick-grid button:not(:disabled)'; } else { this.m = Number(pick.slice(5)) - 1; this.pick = null; }
    }
    // A year's first or last months may be outside of what there is: the nearest one that isn't.
    if (!years && this.range) { const k = this.month < this.range[0] ? this.range[0] : this.month > this.range[1] ? this.range[1] : this.month; this.y = Number(k.slice(0, 4)); this.m = Number(k.slice(5)) - 1; }
    this.wasYear = this.y;
    this.paint();
    (this.el.querySelector(focus) || this.el.querySelector('.wa-pick button:not(:disabled)'))?.focus({ preventScroll: true });
  }

  tile(label, value, note = '', c = '') { return `<div class="wa-tile"><span>${label}</span><b class="${c}">${value}</b><small>${note}</small></div>`; }

  dm(k) { return dateOf(k).toLocaleDateString(locale, { day: 'numeric', month: 'short' }); }

  get month() { return `${this.y}-${pad(this.m + 1)}`; }

  /** The shown month. net: { day: amount } (days without one stay empty); from: the first day there is anything of. */
  calendarHtml(net, today, from) {
    const loc = new Intl.Locale(locale), info = loc.getWeekInfo?.() ?? loc.weekInfo, start = (info?.firstDay ?? 7) % 7, t = dateOf(today);
    const top = Math.max(1e-9, ...Object.keys(net).filter((d) => d.startsWith(this.month)).map((d) => Math.abs(net[d])));
    const names = Array.from({ length: 7 }, (_, i) => new Date(2023, 0, 1 + ((start + i) % 7)).toLocaleDateString(locale, { weekday: 'short' }));
    const cells = weeksOf(this.y, this.m, start).flat().map((d) => {
      if (!d) return '<span></span>';
      const k = keyOf(this.y, this.m, d), x = net[k], now = k === today ? ' today' : '';
      if (x == null) return `<div class="wa-day none${now}"><i>${d}</i></div>`;
      const depth = Math.round(14 + 40 * Math.sqrt(Math.min(1, Math.abs(x) / top))), color = x > 0.005 ? 'up' : x < -0.005 ? 'down' : null;
      return `<button type="button" class="wa-day${now}${k === this.day ? ' on' : ''}" data-day="${k}" aria-pressed="${k === this.day}" title="${esc(`${this.dm(k)}: ${this.usd(x, true)}`)}"${color ? ` style="--muted: var(--text); background: color-mix(in srgb, var(--${color}) ${depth}%, var(--panel))"` : ''}><i>${d}</i><b>${this.short(x)}</b></button>`;
    }).join('');
    const isNow = this.y === t.getFullYear() && this.m === t.getMonth();
    this.range = [from.slice(0, 7), today.slice(0, 7)];
    this.wasYear = this.y;
    const totals = {};
    if (this.pick) for (const [d, v] of Object.entries(net)) for (const k of [d.slice(0, 4), d.slice(0, 7)]) totals[k] = (totals[k] || 0) + v;
    const picker = this.pick ? pickerHtml({ mode: this.pick, y: this.y, m: this.m, from: this.range[0], to: this.range[1], note: (k) => (k in totals ? `<span class="${this.tone(totals[k])}">${this.short(totals[k])}</span>` : '') }) : '';
    return `<div class="wa-month"><button type="button" class="tb-btn icon" data-do="prev" aria-label="Earlier month"${this.month <= from.slice(0, 7) ? ' disabled' : ''}>‹</button><button type="button" class="wa-title" data-do="pick" aria-expanded="${!!this.pick}" title="Choose a month or year">${esc(new Date(this.y, this.m, 1).toLocaleDateString(locale, { month: 'long', year: 'numeric' }))}</button><button type="button" class="tb-btn icon" data-do="next" aria-label="Later month"${isNow ? ' disabled' : ''}>›</button>${picker}</div>
      <div class="wa-cal">${names.map((n) => `<span class="wa-dow">${esc(n)}</span>`).join('')}${cells}</div>`;
  }

  /** The tiles every calendar has: this month, best, worst and average days. */
  monthTiles(net, note = '') {
    const s = { net: 0, up: 0, down: 0, upSum: 0, downSum: 0, best: null, worst: null };
    for (const [day, v] of Object.entries(net)) {
      if (!day.startsWith(this.month)) continue;
      s.net += v;
      if (v > 0) { s.up++; s.upSum += v; } else if (v < 0) { s.down++; s.downSum += v; }
      if (!s.best || v > s.best.v) s.best = { day, v };
      if (!s.worst || v < s.worst.v) s.worst = { day, v };
    }
    const up = s.best && s.best.v > 0, down = s.worst && s.worst.v < 0;
    return this.tile('This month', this.usd(s.net, true), note || (s.up + s.down ? `${s.up} days up, ${s.down} down` : 'Nothing yet'), this.tone(s.net))
      + this.tile('Best day', up ? this.usd(s.best.v, true) : '—', up ? this.dm(s.best.day) : '', 'wa-gain') + this.tile('Worst day', down ? this.usd(s.worst.v, true) : '—', down ? this.dm(s.worst.day) : '', 'wa-loss')
      + this.tile('Average up / down day', s.up + s.down ? `${s.up ? this.short(s.upSum / s.up) : '—'} / ${s.down ? this.short(s.downSum / s.down) : '—'}` : '—');
  }

  lastDays(net, today, n = 7) {
    const t = dateOf(today), x = new Date(t.getFullYear(), t.getMonth(), t.getDate() - n + 1), from = keyOf(x.getFullYear(), x.getMonth(), x.getDate());
    return Object.entries(net).reduce((s, [d, v]) => (d >= from && d <= today ? s + v : s), 0);
  }

  /** Binance's daily profit in its parts, in dollars: { futures, coins, earn, net, from }, each { day: amount }; null before the futures are read. */
  parts() {
    const p = this.earned, s = this.spot;
    if (!p) return null;
    const sum = (o) => Object.values(o).reduce((x, v) => x + v, 0), futures = {}, coins = {}, earn = {}, net = {};
    for (const [d, c] of Object.entries(p.days)) { const x = dayTotal(c); if (x) futures[d] = x.net; }
    for (const [d, c] of Object.entries(s?.days || {})) coins[d] = sum(c);
    for (const [d, c] of Object.entries(s?.earn || {})) earn[d] = sum(c);
    for (const o of [futures, coins, earn]) for (const [d, v] of Object.entries(o)) net[d] = (net[d] || 0) + v;
    return { futures, coins, earn, net, from: s?.from && s.from < p.from ? s.from : p.from };
  }

  profitHtml() {
    const part = this.api.spot ? this.part : 'futures';
    const pick = this.api.spot ? `<div class="wa-seg wl-part" role="group" aria-label="Part of Binance">${[['all', 'All Binance'], ['futures', 'Futures'], ['spot', 'Spot & Earn']].map(([k, l]) => `<button type="button" data-part="${k}" class="${k === part ? 'on' : ''}" aria-pressed="${k === part}">${esc(l)}</button>`).join('')}</div>` : '';
    return pick + (part === 'spot' ? this.spotHtml() : this.futuresHtml(part === 'all'));
  }

  /** Tiles, calendar, the shown day or month beside it, and the line. lines: [[label, { day: amount }]]; coins: [{ symbol, net, chart }]. */
  calendarPage({ net, from, today, lines, coins, title, notes }) {
    const keep = this.day ? (d) => d === this.day : (d) => d.startsWith(this.month), sum = (o) => Object.entries(o).reduce((s, [d, v]) => (keep(d) ? s + v : s), 0);
    const todayNet = net[today] ?? 0, week = this.lastDays(net, today), all = sum(net), list = coins.slice(0, this.day ? 40 : 12);
    return `<div class="wa-tiles">${this.tile('Today', this.usd(todayNet, true), 'so far', this.tone(todayNet))}${this.tile('Last 7 days', this.usd(week, true), '', this.tone(week))}${this.monthTiles(net)}</div>
      <div class="wa-cols"><div>${this.calendarHtml(net, today, from)}</div>
        <div class="wa-side"><h4>${esc(this.day ? dateOf(this.day).toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long' }) : title)}</h4><table class="wa-table"><tbody>${lines.map(([l, o]) => { const v = sum(o); return `<tr><td><small>${l}</small></td><td class="${this.tone(v)}">${this.usd(v, true)}</td></tr>`; }).join('')}<tr><td><b>Net</b></td><td><b class="${this.tone(all)}">${this.usd(all, true)}</b></td></tr></tbody></table>
        ${list.length ? `<table class="wa-table" style="margin-top:12px"><thead><tr><th>Coin</th><th>Net</th></tr></thead><tbody>${list.map((c) => `<tr><td>${c.chart ? `<button type="button" data-sym="${esc(c.chart)}" title="Open the chart">${esc(c.symbol)}</button>` : esc(c.symbol)}</td><td class="${this.tone(c.net)}">${this.usd(c.net, true)}</td></tr>`).join('')}</tbody></table>` : ''}
        ${coins.length > list.length ? `<p class="wa-note">And ${coins.length - list.length} more</p>` : ''}</div></div>
      ${this.lineHtml(net, today)}
      ${notes.filter(Boolean).map((n) => `<p class="wa-note">${esc(n)}</p>`).join('')}`;
  }

  futuresHtml(whole) {
    const p = this.earned, s = this.spot;
    if (!p) return this.wait(this.earnedError, 'Reading your last 90 days from Binance…');
    const parts = this.parts(), keep = this.day ? (d) => d === this.day : (d) => d.startsWith(this.month), shown = summaryOf(p.days, keep);
    const plain = (x) => /^[\p{L}\p{N}_]+$/u.test(x) && x !== 'Other', futures = shown.coins.map((c) => ({ symbol: whole && plain(c.symbol) ? `${c.symbol} futures` : c.symbol, net: c.net, chart: plain(c.symbol) ? `BINANCEF:${c.symbol}` : null }));
    const fail = this.earnedError ? `Can't refresh: ${this.earnedError}` : '';
    if (whole) {
      return this.calendarPage({ net: parts.net, from: parts.from, today: p.today, title: 'All of Binance this month', lines: [['Futures', parts.futures], ['Coins in Spot and Earn', parts.coins], ['Earn rewards', parts.earn]],
        coins: [...futures, ...this.spotCoins(keep)].sort((a, b) => Math.abs(b.net) - Math.abs(a.net)),
        notes: [fail, s ? '' : this.spotError ? `Spot and Earn can't be read: ${this.spotError}` : 'Reading Spot and Earn…', s ? `Spot and Earn count from ${this.dm(s.from)}; before that it's futures only. Open futures positions count once they're closed.` : ''] });
    }
    const by = (k) => Object.fromEntries(Object.entries(p.days).map(([d, c]) => [d, dayTotal(c)?.[k] || 0]));
    return this.calendarPage({ net: parts.futures, from: p.from, today: p.today, title: 'By coin this month', lines: [['Realized profit', by('pnl')], ['Funding', by('funding')], ['Trading fees', by('fees')]], coins: futures,
      notes: [fail, "USD-M futures: closed trades, funding and trading fees, by your computer's date. Open positions aren't counted. Binance gives the last 3 months; days seen here are kept after that."] });
  }

  /** What each coin in Spot and Earn made over some days, rewards included, largest first. */
  spotCoins(keep) {
    const by = new Map();
    for (const o of [this.spot?.days, this.spot?.earn]) for (const [d, c] of Object.entries(o || {})) if (keep(d)) for (const [a, v] of Object.entries(c)) by.set(a, (by.get(a) || 0) + v);
    return [...by].map(([a, net]) => ({ symbol: a, net, chart: /^[\p{L}\p{N}]+$/u.test(a) && !/^(USDT|USDC|FDUSD|BUSD|USD1|BFUSD|TUSD|DAI)$/.test(a) ? `BINANCE:${a}USDT` : null })).filter((c) => Math.abs(c.net) >= 0.005).sort((a, b) => Math.abs(b.net) - Math.abs(a.net));
  }

  spotHtml() {
    const s = this.spot;
    if (!s) return this.wait(this.spotError, 'Working out your Spot and Earn results from the last 30 days. The first time takes a little longer…');
    const sum = (o) => Object.values(o).reduce((x, v) => x + v, 0), coins = {}, earn = {}, net = {};
    for (const [d, c] of Object.entries(s.days)) { coins[d] = sum(c); net[d] = coins[d]; }
    for (const [d, c] of Object.entries(s.earn)) { earn[d] = sum(c); net[d] = (net[d] || 0) + earn[d]; }
    return this.calendarPage({ net, from: s.from, today: s.today, title: 'By coin this month', lines: [['Price changes of your coins', coins], ['Earn rewards', earn]], coins: this.spotCoins(this.day ? (d) => d === this.day : (d) => d.startsWith(this.month)),
      notes: [this.spotError ? `Can't refresh: ${this.spotError}` : '', s.problems.length ? `Binance didn't give everything: ${s.problems.map((x) => `${x.part} (${x.message})`).join('; ')}` : '',
        "Worked out from what you held at the start of each day and how prices moved, plus Earn rewards, so deposits and withdrawals aren't counted. A coin bought during the day counts from the next day, and selling later shows no separate profit. Close, but not exact. Binance gives the last 30 days; days seen here are kept after that.",
        s.assumed ? "Binance's daily balances leave out flexible Earn, so earlier days use the amounts you have there now." : ''] });
  }

  /** The profit added up day by day, up to `end`. */
  lineHtml(net, end) {
    const days = Object.keys(net).sort();
    if (days.length < 2) return '';
    let sum = 0;
    const stop = dateOf(end), pts = [];
    for (let d = dateOf(days[0]); d <= stop; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
      const k = keyOf(d.getFullYear(), d.getMonth(), d.getDate()), v = net[k] ?? 0;
      sum += v;
      pts.push({ k, net: v, sum });
    }
    this.points = pts;
    const W = 1000, H = 170, lo = Math.min(0, ...pts.map((x) => x.sum)), hi = Math.max(0, ...pts.map((x) => x.sum)), span = hi - lo || 1;
    const X = (i) => (i / Math.max(1, pts.length - 1)) * W, Y = (v) => 10 + (1 - (v - lo) / span) * (H - 20);
    return `<div class="wa-line"><h4>Total since ${esc(dateOf(days[0]).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' }))}: <span class="${this.tone(sum)}">${this.usd(sum, true)}</span></h4>
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Profit added up day by day"><line x1="0" x2="${W}" y1="${Y(0)}" y2="${Y(0)}" stroke="var(--border)" vector-effect="non-scaling-stroke"/>
      <polyline fill="none" stroke="var(--text)" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke" points="${pts.map((x, i) => `${X(i).toFixed(1)},${Y(x.sum).toFixed(1)}`).join(' ')}"/>
      <line class="wa-cross" y1="0" y2="${H}" stroke="var(--muted)" vector-effect="non-scaling-stroke" visibility="hidden"/></svg><div class="wa-tip" hidden></div></div>`;
  }

  wireLine() {
    const svg = this.body.querySelector('.wa-line svg'), pts = this.points;
    if (!svg) return;
    const tip = this.body.querySelector('.wa-tip'), cross = svg.querySelector('.wa-cross');
    svg.addEventListener('pointermove', (e) => {
      const r = svg.getBoundingClientRect(), i = Math.max(0, Math.min(pts.length - 1, Math.round(((e.clientX - r.left) / r.width) * (pts.length - 1)))), x = pts[i], at = (i / Math.max(1, pts.length - 1));
      cross.setAttribute('x1', at * 1000); cross.setAttribute('x2', at * 1000); cross.setAttribute('visibility', 'visible');
      tip.hidden = false;
      tip.innerHTML = `${esc(dateOf(x.k).toLocaleDateString(locale, { day: 'numeric', month: 'short' }))}: <b>${this.usd(x.sum, true)}</b> total, ${this.usd(x.net, true)} that day`;
      tip.style.left = `${Math.max(0, Math.min(r.width - tip.offsetWidth, at * r.width + 10))}px`;
    });
    svg.addEventListener('pointerleave', () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); });
  }

  coinsHtml() {
    const h = this.held;
    if (!h) return this.wait(this.heldError, 'Reading your wallets from Binance…');
    const small = h.coins.filter((c) => c.value == null || Math.abs(c.value) < DUST), list = this.allCoins ? h.coins : h.coins.filter((c) => !small.includes(c));
    const qty = (v) => (!v ? '<small>—</small>' : this.hidden ? '••••' : formatNumber(v, Math.min(8, Math.max(2, smartDecimals(v)))));
    const apr = new Map();
    for (const r of h.earn) { const a = apr.get(r.asset) || []; a.push(r); apr.set(r.asset, a); }
    const earnNote = (c) => (apr.get(c.asset) || []).map((r) => `${r.kind === 'locked' ? `Locked${r.until ? ` until ${new Date(r.until).toLocaleDateString(locale, { day: 'numeric', month: 'short' })}` : ''}` : 'Flexible'}${r.apr != null ? `, ${fixed(r.apr * 100, 2)}% a year` : ''}`).join('<br>');
    const known = h.coins.reduce((s, c) => s + Math.max(0, c.value || 0), 0) || 1;
    const bal = Object.entries(this.earned?.balance || {}).sort(([a], [b]) => (a < b ? -1 : 1)), old = bal.length > 1 ? bal[0] : null, diff = old ? h.total - old[1] : null;
    const other = h.places.filter((w) => !/^(spot|earn|usd.*futures)/i.test(w.name));
    return `${this.heldError ? `<p class="wa-note">Can't refresh: ${esc(this.heldError)}</p>` : ''}
      <div class="wa-hero"><b>${this.usd(h.total)}</b><span>${h.whole ? 'in all your Binance wallets' : 'in Spot, Earn and Futures'}${diff != null ? ` · <span class="${this.tone(diff)}">${this.usd(diff, true)}</span> since ${esc(dateOf(old[0]).toLocaleDateString(locale, { day: 'numeric', month: 'short' }))}, deposits and withdrawals included` : ''}</span></div>
      <div class="wa-tiles">${h.places.map((w) => `<div class="wa-tile"><span>${esc(w.name.replace('Ⓢ', ''))}</span><b>${this.usd(w.value)}</b><small>${h.total > 0 ? `${fixed((w.value / h.total) * 100, 1)}%` : ''}</small></div>`).join('')}</div>
      ${h.problems.length ? `<p class="wa-note">Binance didn't give everything: ${h.problems.map((x) => `${esc(x.part)} (${esc(x.message)})`).join('; ')}</p>` : ''}
      <table class="wa-table"><thead><tr><th>Coin</th><th>Spot</th><th>Earn</th><th>Futures</th><th>Price</th><th>Value</th><th>Share</th></tr></thead><tbody>
      ${list.map((c) => `<tr><td>${c.price != null && !/^(USDT|USDC|FDUSD|BUSD|USD1|BFUSD)$/.test(c.asset) && /^[\p{L}\p{N}]+$/u.test(c.asset) ? `<button type="button" data-sym="BINANCE:${esc(c.asset)}USDT" title="Open the chart">${esc(c.asset)}</button>` : `<b>${esc(c.asset)}</b>`}</td>
        <td>${qty(c.spot)}</td><td>${qty(c.earn)}${apr.has(c.asset) ? `<br><small>${earnNote(c)}</small>` : ''}</td><td>${qty(c.futures)}</td><td>${c.price == null ? '—' : `$${formatNumber(c.price, smartDecimals(c.price))}`}</td><td><b>${this.usd(c.value)}</b></td>
        <td><div class="wa-share" title="${fixed((Math.max(0, c.value || 0) / known) * 100, 1)}%"><i style="width:${(Math.max(0, c.value || 0) / known) * 100}%"></i></div></td></tr>`).join('') || '<tr><td colspan="7">Nothing held</td></tr>'}</tbody></table>
      ${small.length ? `<p class="wa-note"><button type="button" class="btn-ghost" data-do="dust">${this.allCoins ? 'Hide' : 'Show'} ${small.length} small ${small.length === 1 ? 'balance' : 'balances'} (under $${DUST})</button></p>` : ''}
      ${other.length ? `<p class="wa-note">${esc(other.map((w) => w.name).join(', '))}: only the total is shown for these, so their coins aren't in the table.</p>` : ''}`;
  }
}
