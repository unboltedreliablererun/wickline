// Symbol details under the watchlist, for the symbol on the active chart: price and change, today's
// and the 52-week range, volume, performance over a week to a year, and the latest headlines where
// the app's server is there to fetch them. The figures come from one load of daily candles, kept for a while.

import { createFeed, tfById, QuoteStream, displayTicker, sourceName, isCryptoSymbol, parseSymbol } from './datafeed.js';
import { apiUrl, dataMode, serverHas } from './env.js';
import { newsSymbol, ago } from './news.js';
import { $, esc, store, fixed, formatNumber, formatVolume, smartDecimals } from './util.js';
import { t, locale } from './i18n.js';
import { LayersView, LAYERS_CSS } from './layers.js';

const DAY = 86400;
const KEEP_MS = 1800000;  // daily candles are read again after this long
const SETTLE_MS = 500;    // flipping through the list with ↑ ↓ loads only where it stops
const MIN = 120;          // smallest height, px

/** Percent from the close `days`/`months` ago (or last year's end) to `price`; null before the history starts. */
export function performanceOf(bars, price) {
  const out = { w1: null, m1: null, m3: null, m6: null, ytd: null, y1: null };
  if (!bars?.length || !Number.isFinite(price)) return out;
  const last = bars.at(-1).time, d = new Date(last * 1000);
  const monthsAgo = (k) => {
    const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - k, 1));
    const end = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 0)).getUTCDate(); // 31 May − 3 months is 28 February
    return Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), Math.min(d.getUTCDate(), end)) / 1000 + DAY - 1;
  };
  const targets = { w1: Math.floor(last / DAY) * DAY - 6 * DAY - 1, m1: monthsAgo(1), m3: monthsAgo(3), m6: monthsAgo(6), ytd: Date.UTC(d.getUTCFullYear(), 0, 1) / 1000 - 1, y1: monthsAgo(12) };
  for (const [k, at] of Object.entries(targets)) {
    let i = bars.length - 1;
    while (i >= 0 && bars[i].time > at) i--;
    if (i >= 0 && bars[i].close > 0) out[k] = (price / bars[i].close - 1) * 100;
  }
  return out;
}

/** Low and high of the last 365 days, counting the live price. */
export function yearRange(bars, price) {
  const from = (bars.at(-1)?.time ?? 0) - 365 * DAY, year = bars.filter((b) => b.time > from);
  if (!year.length) return null;
  const live = Number.isFinite(price) ? [price] : [];
  return { low: Math.min(...year.map((b) => b.low), ...live), high: Math.max(...year.map((b) => b.high), ...live) };
}

const signed = (v, text) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${text}`;
const pct = (v) => (v == null ? '—' : signed(v, `${fixed(Math.abs(v), 2)}%`));
const cls = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : '');

const CSS_TEXT = `
.sd { flex: none; display: flex; flex-direction: column; min-height: 0; border-top: 1px solid var(--border); position: relative; font-variant-numeric: tabular-nums; }
.sd-grip { position: absolute; left: 0; right: 0; top: -4px; height: 8px; cursor: ns-resize; touch-action: none; z-index: 2; }
.sd-grip:hover { background: var(--accent-soft); }
.sd-head { display: flex; align-items: center; gap: 10px; padding: 10px 8px 8px 14px; flex: none; }
.sd-icon { flex: none; width: 34px; height: 34px; border-radius: 50%; display: grid; place-items: center; color: #fff; font-weight: 700; font-size: 13px; }
.sd-title { flex: 1; min-width: 0; line-height: 1.25; }
.sd-title b, .sd-title small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sd-title b { color: var(--text-strong); font-size: 15px; }
.sd-title small { color: var(--muted); font-size: 11.5px; }
.sd-head .tb-btn.icon { flex: none; width: 28px; height: 28px; }
.sd-head svg { transition: transform 0.15s; }
.sd.closed .sd-head svg { transform: rotate(180deg); }
.sd.closed .sd-body, .sd.closed .sd-grip { display: none; }
.sd-body { overflow-y: auto; min-height: 0; padding: 0 14px 14px; }
.sd-tags { display: flex; gap: 6px; font-size: 11px; font-weight: 600; }
.sd-tags span { padding: 2px 8px; border-radius: 10px; background: var(--panel-2); color: var(--text); }
.sd-tags .open { color: var(--up); background: color-mix(in srgb, var(--up) 14%, transparent); }
.sd-price { margin-top: 8px; font-size: 25px; font-weight: 600; color: var(--text-strong); line-height: 1.2; }
.sd-price small { font-size: 11px; color: var(--muted); margin-left: 5px; }
.sd-chg { font-weight: 600; }
.sd-chg small { color: var(--muted); font-weight: 400; margin-left: 4px; }
.sd .up { color: var(--up); } .sd .down { color: var(--down); }
.sd-range { margin-top: 12px; }
.sd-range > div:first-child { display: flex; justify-content: space-between; gap: 6px; font-size: 12px; color: var(--text); }
.sd-range span:nth-child(2) { color: var(--muted); }
.sd-track { position: relative; height: 5px; margin: 5px 0 8px; border-radius: 3px; background: var(--panel-2); }
.sd-track i { display: block; height: 100%; border-radius: 3px; background: var(--up); }
.sd-track em { position: absolute; top: 6px; margin-left: -5px; border: 5px solid transparent; border-top: 0; border-bottom-color: var(--text); }
.sd h4 { margin: 14px 0 6px; font-size: 12.5px; color: var(--text-strong); }
.sd-stat { display: flex; justify-content: space-between; padding: 2px 0; font-size: 12px; color: var(--muted); }
.sd-stat b { color: var(--text-strong); font-weight: 600; }
.sd-pos { width: 100%; text-align: left; } .sd-pos:hover { background: var(--panel-2); }
.sd-stat b.up { color: var(--up); } .sd-stat b.down { color: var(--down); }
.sd-perf { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
.sd-perf div { padding: 6px 2px; border-radius: 5px; text-align: center; font-weight: 600; font-size: 12px; background: var(--panel-2); }
.sd-perf .up { background: color-mix(in srgb, var(--up) 16%, transparent); }
.sd-perf .down { background: color-mix(in srgb, var(--down) 16%, transparent); }
.sd-perf small { display: block; margin-top: 1px; font-size: 10.5px; font-weight: 600; color: var(--muted); }
.sd-news a { display: block; padding: 7px 9px; margin-bottom: 5px; border-radius: 7px; background: var(--panel-2); color: var(--text); text-decoration: none; font-size: 12px; line-height: 1.35; }
.sd-news a:hover { color: var(--text-strong); }
.sd-news small { display: block; margin-bottom: 1px; color: var(--muted); font-size: 11px; }
.sd-note { margin-top: 12px; font-size: 12px; color: var(--muted); }
`;

export class SymbolDetails {
  /** after: the watchlist's rows; getView: the active chart; onPick: opens a symbol; account: () => the Binance account (binance-account.js), if any; layers: what its Layers tab opens (layers.js). */
  constructor({ after, getView, onPick, account = () => null, layers = {} }) {
    Object.assign(this, { getView, onPick, account });
    const style = document.createElement('style');
    style.textContent = CSS_TEXT + LAYERS_CSS;
    document.head.append(style);
    this.el = document.createElement('div');
    this.el.className = 'sd';
    this.el.innerHTML = `<div class="sd-grip" title="${esc(t('common.dragToResize'))}"></div><div class="sd-head"></div>
      <div class="sd-tabs" role="group" aria-label="What to show"><button type="button" data-sd="details">Details</button><button type="button" data-sd="layers">Layers</button></div><div class="sd-body"></div>`;
    this.layers = new LayersView({ getView, ...layers });
    after.after(this.el);
    this.head = this.el.querySelector('.sd-head');
    this.body = this.el.querySelector('.sd-body');
    this.cache = new Map(); // full symbol → { t, bars, meta } or { t, error }
    this.news = new Map();  // news symbol → { t, stories }
    this.state = { open: true, height: 410, ...store.get('details', {}) };
    this.stream = new QuoteStream((full, q) => { if (full === this.symbol) { this.quote = q; this.paint(); } }, { show: true });
    this.visible = false;
    this.head.addEventListener('click', (e) => { if (e.target.closest('button')) this.toggle(); });
    this.el.querySelector('.sd-tabs').addEventListener('click', (e) => {
      const tab = e.target.closest('[data-sd]')?.dataset.sd;
      if (!tab || tab === this.state.tab) return;
      this.state.tab = tab;
      store.set('details', this.state);
      this.html = null;
      this.body.scrollTop = 0;
      this.paint();
    });
    this.body.addEventListener('click', (e) => { if (this.layers.click(e)) { this.syncLayers(); return; } const p = e.target.closest('[data-acc-sym]'); if (p) this.onPick?.(p.dataset.accSym); });
    const grip = this.el.querySelector('.sd-grip');
    grip.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const bottom = this.el.getBoundingClientRect().bottom;
      const move = (ev) => this.setHeight(bottom - ev.clientY);
      const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); store.set('details', this.state); };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });
    window.addEventListener('resize', () => this.setHeight(this.state.height, false));
    this.setHeight(this.state.height);
  }

  /** The height asked for, but never more than leaves the list a few rows. */
  setHeight(h, keep = true) {
    const height = Math.max(MIN, Math.round(h));
    if (keep) this.state.height = height;
    this.el.classList.toggle('closed', !this.state.open);
    this.el.style.height = this.state.open ? `min(${height}px, calc(100% - 200px))` : 'auto';
  }

  /** Opens the Layers tab (its shortcut). */
  showLayers() {
    if (!this.state.open) this.toggle();
    if (!this.onLayers) this.el.querySelector('[data-sd="layers"]').click();
  }

  get onLayers() { return this.state.tab === 'layers'; }

  /** Something was drawn, changed or selected on the chart: once per frame is enough. */
  syncLayers() {
    this.soon ||= requestAnimationFrame(() => { this.soon = null; this.paint(); });
  }

  /** The Layers tab. A focused button keeps the focus while the list is made anew. */
  paintLayers() {
    const html = this.layers.html();
    if (html === this.html) return;
    const f = this.body.contains(document.activeElement) ? document.activeElement : null, row = f?.closest('[data-drawing], [data-ind]'), at = this.body.scrollTop;
    const find = f?.dataset.ly && `${row ? (row.dataset.drawing ? `[data-drawing="${CSS.escape(row.dataset.drawing)}"] ` : `[data-ind="${CSS.escape(row.dataset.ind)}"] `) : ''}[data-ly="${f.dataset.ly}"]`;
    this.html = html;
    this.body.innerHTML = html;
    this.body.scrollTop = at;
    if (find) this.body.querySelector(find)?.focus({ preventScroll: true });
  }

  toggle() {
    this.state.open = !this.state.open;
    store.set('details', this.state);
    this.setHeight(this.state.height);
    this.sync(true);
  }

  /** The watchlist tab was opened or left: nothing is loaded or streamed for a hidden panel. */
  setVisible(on) {
    this.visible = on;
    clearInterval(this.timer);
    if (on) this.timer = setInterval(() => { if (!document.hidden) this.sync(); }, 1000);
    this.sync(true);
  }

  /** Follows the active chart; also once a second, for its live price. */
  sync(force = false) {
    const symbol = this.getView()?.state.symbol || null;
    if (!this.visible || !this.state.open) { this.stream.stop(); clearTimeout(this.wait); this.streaming = false; if (symbol !== this.symbol || force) { this.symbol = symbol; this.quote = null; this.paintHead(); } return; }
    if (symbol !== this.symbol || force || !this.streaming) {
      if (symbol !== this.symbol) { this.quote = null; this.html = null; this.body.scrollTop = 0; }
      this.symbol = symbol;
      this.streaming = true;
      this.paintHead();
      clearTimeout(this.wait);
      this.wait = setTimeout(() => { if (symbol) { this.stream.setSymbols([symbol]); this.load(symbol); } }, force ? 0 : SETTLE_MS);
    } else if (symbol && this.cache.has(symbol) && Date.now() - this.cache.get(symbol).t > (this.cache.get(symbol).error ? 60000 : KEEP_MS)) this.load(symbol);
    this.paint();
  }

  async load(symbol) {
    this.loadNews(symbol);
    const have = this.cache.get(symbol);
    if (this.loading === symbol || (have && Date.now() - have.t < (have.error ? 60000 : KEEP_MS))) return;
    this.loading = symbol;
    try {
      const { bars, meta } = await createFeed(symbol, tfById('1D')).loadInitial();
      // A year and a bit is all that's shown; the rest isn't kept.
      this.cache.set(symbol, { t: Date.now(), bars: bars.slice(-400), meta: meta || {} });
      if (this.cache.size > 60) this.cache.delete(this.cache.keys().next().value);
    } catch (e) {
      this.cache.set(symbol, have?.bars ? { ...have, t: Date.now() - KEEP_MS + 60000 } : { t: Date.now(), error: e.message || String(e) });
    }
    if (this.loading === symbol) this.loading = null;
    if (symbol === this.symbol) { this.paintHead(); this.paint(); }
  }

  /** Headlines need the app's server: a website can't read the news feeds. */
  async loadNews(symbol) {
    const id = newsSymbol(symbol);
    if (!id || (await dataMode()) !== 'server' || !serverHas('news')) return;
    const have = this.news.get(id);
    if (have && Date.now() - have.t < 600000) return;
    this.news.set(id, { t: Date.now(), stories: have?.stories || [] });
    try {
      const r = await fetch(apiUrl(`api/news?symbol=${encodeURIComponent(id)}`));
      if (!r.ok) return;
      this.news.set(id, { t: Date.now(), stories: ((await r.json()).stories || []).slice(0, 3) });
      if (this.news.size > 60) this.news.delete(this.news.keys().next().value);
      this.paint();
    } catch { /* offline: no headlines */ }
  }

  paintHead() {
    const s = this.symbol;
    this.el.hidden = !s;
    if (!s) return;
    const ticker = displayTicker(s), meta = this.cache.get(s)?.meta, view = this.getView();
    const name = meta?.name || (view?.state.symbol === s && view.meta?.name) || sourceName(s);
    let hue = 0;
    for (const c of parseSymbol(s).ticker) hue = (hue * 31 + c.charCodeAt(0)) % 360;
    const label = this.state.open ? 'Hide details' : 'Show details';
    this.head.innerHTML = `<span class="sd-icon" style="background:hsl(${hue} 55% 42%)" aria-hidden="true">${esc(ticker.replace(/[^A-Za-z0-9]/g, '').slice(0, 2))}</span>
      <span class="sd-title"><b title="${esc(ticker)}">${esc(ticker)}</b><small title="${esc(name)}">${esc(name)}</small></span>
      <button class="tb-btn icon" title="${label}" aria-label="${label}" aria-expanded="${this.state.open}"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>`;
  }

  paint() {
    const s = this.symbol;
    if (!s || !this.visible || !this.state.open) return;
    const n = this.layers.count(), says = n ? `Layers (${n})` : 'Layers';
    for (const b of this.el.querySelectorAll('[data-sd]')) {
      const on = (b.dataset.sd === 'layers') === this.onLayers;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
      if (b.dataset.sd === 'layers' && b.textContent !== says) b.textContent = says;
    }
    if (this.onLayers) { this.paintLayers(); return; }
    const d = this.cache.get(s), view = this.getView(), live = view?.state.symbol === s && !view.replay ? view.lastBar?.close : null;
    const bars = d?.bars || [], today = bars.at(-1), prev = bars.at(-2);
    const price = live ?? this.quote?.price ?? today?.close ?? null;
    const precision = d?.meta?.precision ?? this.quote?.precision ?? smartDecimals(price ?? 1);
    const num = (v) => (Number.isFinite(v) ? formatNumber(v, precision) : '—');
    // The same change the watchlist shows (24 hours for crypto); from the daily candles where it has none.
    const crypto = isCryptoSymbol(s), quoted = this.quote?.change;
    const base = Number.isFinite(quoted) && this.quote.price > 0 ? this.quote.price / (1 + quoted / 100) : prev?.close;
    const abs = price != null && base > 0 ? price - base : null, change = abs == null ? null : (abs / base) * 100;
    const range = (label, low, high) => {
      if (!(high >= low) || price == null) return '';
      const at = high > low ? Math.max(0, Math.min(100, ((price - low) / (high - low)) * 100)) : 50;
      return `<div class="sd-range"><div><span>${num(low)}</span><span>${label}</span><span>${num(high)}</span></div><div class="sd-track"><i style="width:${fixedCss(at)}%"></i><em style="left:${fixedCss(at)}%"></em></div></div>`;
    };
    const year = bars.length ? yearRange(bars, price) : null, perf = performanceOf(bars, price);
    const before = bars.slice(-31, -1), avg = before.length ? before.reduce((a, b) => a + (b.volume || 0), 0) / before.length : 0;
    const stories = this.news.get(newsSymbol(s))?.stories || [];
    const html = `
      <div class="sd-tags"><span>${esc(sourceName(s))}</span>${crypto ? '<span class="open">● Open 24/7</span>' : ''}</div>
      <div class="sd-price">${num(price)}<small>${esc(d?.meta?.currency || '')}</small></div>
      <div class="sd-chg ${cls(change)}">${abs == null ? '' : `${signed(abs, num(Math.abs(abs)))} &nbsp;${pct(change)}<small>${crypto && Number.isFinite(quoted) ? '24h' : 'today'}</small>`}</div>
      ${this.account()?.html(s, price) || ''}
      ${today ? range("Day's range", Math.min(today.low, price ?? today.low), Math.max(today.high, price ?? today.high)) : ''}
      ${year ? range('52-week range', year.low, year.high) : ''}
      ${today && avg > 0 ? `<h4>Key stats</h4><div class="sd-stat"><span>Volume today</span><b>${formatVolume(today.volume)}</b></div><div class="sd-stat"><span>Average volume (30 days)</span><b>${formatVolume(avg)}</b></div>` : ''}
      ${stories.length ? `<h4>News</h4><div class="sd-news">${stories.map((x) => `<a href="${esc(/^https?:\/\//.test(x.link) ? x.link : '#')}" target="_blank" rel="noopener noreferrer"><small>${esc([x.source, ago(x.t)].filter(Boolean).join(' · '))}</small>${esc(x.title)}</a>`).join('')}</div>` : ''}
      ${bars.length > 1 ? `<h4>Performance</h4><div class="sd-perf">${[['w1', '1W'], ['m1', '1M'], ['m3', '3M'], ['m6', '6M'], ['ytd', 'YTD'], ['y1', '1Y']].map(([k, label]) => `<div class="${cls(perf[k])}">${pct(perf[k])}<small>${label}</small></div>`).join('')}</div>` : ''}
      ${!d ? `<div class="sd-note">${esc(t('common.loading'))}</div>` : d.error ? `<div class="sd-note">Ranges and performance aren't available for this symbol right now.</div>` : ''}`;
    if (html === this.html) return; // nothing new: a selection or a hovered link stays as it is
    this.html = html;
    this.body.innerHTML = html;
  }
}
const fixedCss = (v) => v.toFixed(1); // always a decimal point, whatever the language
