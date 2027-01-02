// The user's Binance account in the app, read only and only in the desktop apps: a section in the
// settings to connect a key, their own trades and entry price on Binance charts, and their position
// and recent trades in the details under the watchlist (details.js). desktop/binance.mjs holds the
// key and talks to Binance; this page only ever gets the figures.

import * as LWC from '../vendor/lightweight-charts.mjs';
import { displayTicker, parseSymbol } from './datafeed.js';
import { $, esc, store, fixed, formatNumber, smartDecimals } from './util.js';
import { locale } from './i18n.js';
import { askConfirm } from './confirm-dialog.js';
import { WalletPage } from './wallet.js';

const api = globalThis.window?.wicklineDesktop?.binance || globalThis.window?.wicklineLite?.binance; // full app, Lite (desktop/lite.cs)
const OVERVIEW_MS = 15000, TRADES_MS = 60000;
const MAX_MARKS = 400;
const isBinance = (s) => /^BINANCEF?:/.test(s || '');
const ask = async (p) => { const r = await p; if (r?.error) throw Object.assign(new Error(r.error), { code: r.code }); return r.ok; };

/** One mark per bar and side: [{ i, side, qty, price }] of trades inside the bars. barAt(t): a bar's index, or -1. */
export function marksOf(trades, barAt) {
  const by = new Map();
  for (const tr of trades) {
    const i = barAt(tr.t);
    if (i < 0 || !(tr.qty > 0)) continue;
    const k = `${i}|${tr.side}`, m = by.get(k) || { i, side: tr.side, qty: 0, cost: 0 };
    m.qty += tr.qty;
    m.cost += tr.qty * tr.price;
    by.set(k, m);
  }
  return [...by.values()].map(({ i, side, qty, cost }) => ({ i, side, qty, price: cost / qty })).sort((a, b) => a.i - b.i).slice(-MAX_MARKS);
}

/** Fills of one order at the same moment and price side, shown as one line: newest first. */
export function recentTrades(trades, max = 6) {
  const out = [];
  for (let k = trades.length - 1; k >= 0; k--) {
    const tr = trades[k], last = out.at(-1);
    if (last && last.side === tr.side && last.t - tr.t <= 1) {
      last.cost += tr.price * tr.qty; last.qty += tr.qty; last.pnl += tr.pnl || 0;
      continue;
    }
    if (out.length >= max) break;
    out.push({ t: tr.t, side: tr.side, qty: tr.qty, cost: tr.price * tr.qty, pnl: tr.pnl || 0 });
  }
  return out.map(({ cost, ...x }) => ({ ...x, price: cost / x.qty }));
}

const qtyText = (v) => new Intl.NumberFormat(locale, { maximumSignificantDigits: 6 }).format(v);
const money = (v) => (v == null ? '—' : `${v < 0 ? '−' : v > 0 ? '+' : ''}$${new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Math.abs(v))}`);
const signed = (v) => `${v < 0 ? '−' : v > 0 ? '+' : ''}${formatNumber(Math.abs(v), 2)}`;
const upper = (s) => s.charAt(0).toUpperCase() + s.slice(1);
/** An order in words: "Buy limit 1,200", "Sell stop market, whole position". */
export const orderText = (o) => `${upper(o.side)} ${o.kind}${o.close ? ', whole position' : o.qty ? ` ${qtyText(o.qty)}` : ''}`;
const CSS_TEXT = `
.bp { margin: 2px 0 8px; padding: 10px 12px; border: 1px solid var(--border); border-radius: 10px; font-variant-numeric: tabular-nums; }
.bp-top { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; color: var(--text-strong); font-size: 13px; }
.bp-top i { display: grid; place-items: center; width: 17px; height: 17px; border-radius: 4px; background: #B73535; color: #fff; font: 700 11px/1 system-ui, sans-serif; } .bp-top i.long { background: #1B7F5C; }
.bp-top span { padding: 1px 6px; border-radius: 4px; background: var(--panel-2); color: var(--text); font-size: 11px; }
.bp-row { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin-top: 8px; } .bp-row.big { grid-template-columns: repeat(2, minmax(0, 1fr)); margin-top: 0; }
.bp-row div:last-child { text-align: right; } .bp small { display: block; color: var(--muted); font-size: 11px; }
.bp-row b { display: block; overflow-wrap: anywhere; color: var(--text-strong); font-size: 12.5px; font-weight: 600; } .bp-row.big b { font-size: 18px; font-weight: 700; }
.bp-real { display: flex; justify-content: space-between; margin-top: 10px; padding: 6px 10px; border: 1px solid var(--border); border-radius: 7px; color: var(--muted); font-size: 12px; } .bp-real b { color: var(--text-strong); }
.bp b.up { color: var(--up); } .bp b.down { color: var(--down); }
`;

/** A position's figures at a price, as Binance shows them: profit, ROI on the margin, size and margin. */
export function positionAt(p, mark) {
  const at = mark > 0 ? mark : p.mark, pnl = at > 0 && p.entry > 0 ? (p.side === 'long' ? at - p.entry : p.entry - at) * p.qty : p.pnl, size = at > 0 ? p.qty * at : null;
  const margin = p.leverage && size ? size / p.leverage : p.margin ?? null;
  return { mark: at, pnl, size, margin, roi: margin > 0 ? (pnl / margin) * 100 : null };
}

/** The mark price of one futures coin, every second, from Binance's public stream (no key). */
class MarkFeed {
  constructor(onPrice) { this.onPrice = onPrice; this.symbol = null; this.price = null; }

  watch(symbol) {
    if (symbol === this.symbol) return;
    this.symbol = symbol;
    this.price = null;
    clearTimeout(this.timer);
    this.ws?.close();
    this.ws = null;
    if (symbol) this.open(symbol);
  }

  open(symbol) {
    const ws = this.ws = new WebSocket(`wss://fstream.binance.com/market/stream?streams=${symbol.slice(9).toLowerCase()}@markPrice@1s`);
    ws.onmessage = (e) => {
      if (this.ws !== ws) return;
      let v;
      try { v = Number(JSON.parse(e.data).data?.p); } catch { return; }
      if (v > 0) { this.price = v; this.onPrice(); }
    };
    ws.onerror = () => ws.close();
    ws.onclose = () => { if (this.ws !== ws) return; this.price = null; this.timer = setTimeout(() => { if (this.ws === ws) this.open(symbol); }, 10000); }; // until then: the account's own reading
  }
}

const cls = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : '');

export class BinanceAccountView {
  /** getViews: the charts; getView: the active one; onUpdate: the details have something new to show. */
  constructor({ getViews, getView, onUpdate, onPick, tell }) {
    Object.assign(this, { getViews, getView, onUpdate });
    this.on = !!api;
    this.state = { charts: true, ...store.get('binanceView', {}) };
    this.connected = false;
    this.overview = null;
    this.trades = new Map(); // symbol → { t, list } or { t, error }
    this.drawn = new WeakMap(); // chart → what's on it
    if (!this.on) return;
    const style = document.createElement('style');
    style.textContent = CSS_TEXT;
    document.head.append(style);
    this.marks = new MarkFeed(() => { if (!document.hidden) this.onUpdate(); });
    this.buildSettings();
    this.wallet = new WalletPage({ api, ask, connected: () => this.connected, onPick: onPick || ((full) => getView()?.setSymbol(full)), tell });
    this.refreshStatus();
    setInterval(() => { if (!document.hidden) this.tick(); }, 1000);
  }

  // --- settings -------------------------------------------------------------------------------
  buildSettings() {
    const box = document.createElement('div');
    box.id = 'set-binance';
    box.className = 'set-history'; // the same spacing as the section above
    box.innerHTML = `
      <div class="set-sec">Binance account (read only)</div>
      <p class="form-note">Shows your own trades, positions and balances. In Binance, open <b>API Management</b>, create a key and leave only <b>Enable Reading</b> ticked.
        The app refuses a key that can trade or withdraw. Your key is encrypted on this computer and sent only to Binance.</p>
      <label><span>API key</span><input id="set-bn-key" class="field" type="password" autocomplete="off" spellcheck="false"></label>
      <label><span>Secret key</span><input id="set-bn-secret" class="field" type="password" autocomplete="off" spellcheck="false"></label>
      <p class="form-note set-alpaca-row"><span id="set-bn-status" role="status"></span><span class="spacer"></span>
        <button type="button" id="set-bn-remove" class="btn-ghost" hidden>Remove key</button><button type="button" id="set-bn-save" class="btn-ghost">Connect</button></p>
      <label class="set-check"><input type="checkbox" id="set-bn-charts"><span>Show my trades and entry price on Binance charts</span></label>`;
    $('#set-history').after(box);
    const charts = $('#set-bn-charts');
    charts.checked = this.state.charts;
    charts.addEventListener('change', () => { this.state.charts = charts.checked; store.set('binanceView', { ...store.get('binanceView', {}), charts: charts.checked }); this.drawAll(); });
    $('#set-bn-save').addEventListener('click', () => this.connect());
    for (const id of ['#set-bn-key', '#set-bn-secret']) {
      $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); this.connect(); } });
    }
    $('#set-bn-remove').addEventListener('click', async () => {
      if (!await askConfirm('Remove your Binance key and the wallet history kept on this computer? To switch the key off completely, also delete it in Binance.', { ok: 'Remove key' })) return;
      try { this.setStatus(await ask(api.disconnect())); this.say('Key removed'); } catch (e) { this.say(e.message, 'down'); }
    });
  }

  say(text, tone = '') {
    const el = $('#set-bn-status');
    el.textContent = text;
    el.style.color = tone ? `var(--${tone})` : '';
  }

  async refreshStatus() {
    try {
      const s = await ask(api.status());
      this.setStatus(s);
      if (s.lost) this.say("The saved key can't be read on this computer or Windows account: enter it again", 'down');
    } catch { /* the section stays as it is */ }
  }

  setStatus(s) {
    this.connected = s.connected;
    this.overview = null;
    this.overviewAt = 0;
    this.trades.clear();
    this.wallet?.reset();
    $('#set-bn-remove').hidden = !s.connected;
    $('#set-bn-save').textContent = s.connected ? 'Replace key' : 'Connect';
    this.say(s.connected ? `Connected: ${s.key}${s.kept ? '' : ' (until the app closes: this computer has no safe place to keep it)'}` : '', s.connected ? 'up' : '');
    this.drawAll();
    this.onUpdate();
    this.tick();
  }

  async connect() {
    const key = $('#set-bn-key'), secret = $('#set-bn-secret'), btn = $('#set-bn-save');
    if (btn.disabled) return;
    if (!key.value.trim() || !secret.value.trim()) { this.say('Enter both the API key and the secret key', 'down'); return; }
    btn.disabled = true;
    this.say('Checking the key with Binance…');
    try {
      const s = await ask(api.connect({ key: key.value, secret: secret.value }));
      this.setStatus(s);
    } catch (e) {
      this.say(e.message, 'down');
    } finally {
      key.value = ''; secret.value = ''; // never left in the page
      btn.disabled = false;
    }
  }

  // --- data -----------------------------------------------------------------------------------
  tick() {
    const shown = this.connected ? this.getView()?.state.symbol : null;
    this.marks.watch(shown?.startsWith('BINANCEF:') && this.positions(shown).length ? shown : null);
    if (!this.connected) return;
    const now = Date.now();
    if (now - (this.overviewAt || 0) > OVERVIEW_MS) this.loadOverview();
    for (const s of new Set(this.getViews().map((v) => v.state.symbol).filter(isBinance))) {
      const have = this.trades.get(s);
      if (!have || (!have.busy && now - have.t > TRADES_MS)) this.loadTrades(s);
    }
    this.drawAll();
  }

  async loadOverview() {
    this.overviewAt = Date.now();
    const before = this.positionKey();
    try { this.overview = await ask(api.overview()); this.error = null; } catch (e) { if (e.code === 'none') return; this.error = e.message; }
    if (!this.connected) { this.overview = null; return; }
    // A position that changed means new trades: they're read now, not at the next minute.
    if (before !== null && before !== this.positionKey()) for (const have of this.trades.values()) if (!have.busy) have.t = 0;
    this.onUpdate();
  }

  positionKey() { return this.overview?.futures?.positions ? JSON.stringify(this.overview.futures.positions.map((p) => [p.symbol, p.side, p.qty])) : null; }

  async loadTrades(symbol) {
    const have = this.trades.get(symbol) || { t: 0, list: [] };
    have.busy = true;
    have.t = Date.now();
    this.trades.set(symbol, have);
    try { have.list = await ask(api.trades(symbol)); have.error = null; have.ready = true; } catch (e) { have.error = e.message; }
    have.busy = false;
    if (this.trades.get(symbol) !== have) return; // the key changed meanwhile
    this.drawAll();
    this.onUpdate();
  }

  // --- charts ---------------------------------------------------------------------------------
  drawAll() { for (const v of this.getViews()) { try { this.draw(v); } catch { /* a chart being rebuilt: the next second */ } } }

  draw(v) {
    let d = this.drawn.get(v);
    const symbol = v.state.symbol, on = this.connected && this.state.charts && isBinance(symbol) && !!v.main && v.bars.length > 0 && !v.rebuilding;
    if (d && (!on || d.main !== v.main)) { // the chart's series was rebuilt, or there's nothing to show any more
      try { d.marks.detach(); } catch { /* gone with the series */ }
      for (const l of d.lines) { try { d.main.removePriceLine(l); } catch { /* same */ } }
      this.drawn.delete(v);
      d = null;
    }
    if (!on) return;
    if (!d) { d = { main: v.main, marks: LWC.createSeriesMarkers(v.main, []), lines: [], sig: '', lineSig: '' }; this.drawn.set(v, d); }
    const list = this.trades.get(symbol)?.list || [], bars = v.bars, tz = v.meta.tzOffset || 0, last = bars.at(-1);
    const sig = [symbol, v.state.tf, list.length, list.at(-1)?.id, bars.length, bars[0].time, last.time, tz].join('|');
    if (sig !== d.sig) {
      d.sig = sig;
      // Not past the last bar: a replay must not show what came after it.
      const end = last.time + (v.tf?.sec || 60);
      d.marks.setMarkers(marksOf(list, (time) => (time + tz >= end ? -1 : v.indexAtOrBefore(time + tz))).map((m) => {
        const buy = m.side === 'buy';
        return { time: bars[m.i].time, position: buy ? 'belowBar' : 'aboveBar', shape: buy ? 'arrowUp' : 'arrowDown', color: buy ? '#26C6DA' : '#FFA726', text: `${buy ? 'Bought' : 'Sold'} ${qtyText(m.qty)}` };
      }));
    }
    const mine = v.replay ? [] : this.positions(symbol);
    const waiting = v.replay ? [] : this.orders(symbol).filter((o) => (o.trigger || o.price) > 0);
    const lineSig = [...mine.map((p) => [p.side, p.qty, p.entry].join()), ...waiting.map((o) => [o.side, o.kind, o.qty, o.price, o.trigger].join())].join('|');
    if (lineSig !== d.lineSig) {
      d.lineSig = lineSig;
      for (const l of d.lines) v.main.removePriceLine(l);
      d.lines = mine.filter((p) => p.entry > 0).map((p) => v.main.createPriceLine({
        price: p.entry, color: p.side === 'long' ? '#26C6DA' : '#FFA726', lineWidth: 1, lineStyle: LWC.LineStyle.LargeDashed, axisLabelVisible: true, title: `My ${p.side} ${qtyText(p.qty)}`,
      }));
      for (const o of waiting) d.lines.push(v.main.createPriceLine({ price: o.trigger || o.price, color: o.side === 'buy' ? '#26C6DA' : '#FFA726', lineWidth: 1, lineStyle: LWC.LineStyle.Dotted, axisLabelVisible: true, title: orderText(o) }));
    }
  }

  orders(symbol) { return (this.overview?.orders?.list || []).filter((o) => o.symbol === symbol); }

  positions(symbol) { return (this.overview?.futures?.positions || []).filter((p) => p.symbol === symbol); }

  /** An open position as Binance's app shows it. It moves with the mark price, which Binance uses for profit and liquidation. */
  card(p, px) {
    const x = positionAt(p, this.marks.symbol === p.symbol ? this.marks.price : null), [, coin, quote] = /^BINANCEF:(.+?)(USDT|USDC|BTC|USD1)?(?:_\d+)?$/.exec(p.symbol) || [, p.symbol, ''];
    const unit = quote ? ` (${quote})` : '', cell = (label, value, c = '', more = '') => `<div><small>${label}</small><b class="${c}">${value}</b>${more}</div>`, two = (v) => (v == null ? '—' : formatNumber(v, 2));
    return `<div class="bp"><div class="bp-top"><i class="${p.side}" role="img" title="${p.side === 'long' ? 'Long' : 'Short'}" aria-label="${p.side === 'long' ? 'Long' : 'Short'}">${p.side === 'long' ? 'B' : 'S'}</i><b>${esc(p.symbol.slice(9))}</b><span>Perp</span><span>${p.isolated ? 'Isolated' : 'Cross'}${p.leverage ? ` ${p.leverage}x` : ''}</span></div>
      <div class="bp-row big">${cell(`PNL${unit}`, signed(x.pnl), cls(x.pnl))}${cell('ROI', x.roi == null ? '—' : `${signed(x.roi)}%`, cls(x.roi))}</div>
      <div class="bp-row">${cell(`Size${unit}`, two(x.size), '', `<small>${qtyText(p.qty)} ${esc(coin)}</small>`)}${cell(`Margin${unit}`, two(x.margin))}${cell('Margin ratio', p.ratio == null ? '—' : `${fixed(p.ratio, 2)}%`, p.ratio == null ? '' : p.ratio < 50 ? 'up' : 'down')}</div>
      <div class="bp-row">${cell('Entry price', px(p.entry))}${cell('Mark price', px(x.mark))}${cell('Liq. price', p.liq ? px(p.liq) : '—')}</div>
      ${p.realized == null ? '' : `<div class="bp-real" title="Closed parts, fees and funding since the position was opened"><span>Realized PNL${unit}</span><b class="${cls(p.realized)}">${signed(p.realized)}</b></div>`}</div>`;
  }

  // --- the details under the watchlist ------------------------------------------------------------
  /** HTML for the symbol's part of the account, and a line for each other open position. */
  html(symbol, price) {
    if (!this.on || !this.connected) return '';
    const o = this.overview, f = o?.futures;
    if (!o) return `<h4>My Binance account</h4><div class="sd-stat"><span>${esc(this.error || 'Reading your account…')}</span></div>`;
    const row = (label, value, c = '') => `<div class="sd-stat"><span>${label}</span><b class="${c}">${value}</b></div>`;
    const px = (v) => (v == null ? '—' : formatNumber(v, smartDecimals(v)));
    const parts = [];
    if (f.error) parts.push(`<div class="sd-stat"><span>Futures: ${esc(f.error)}</span></div>`);
    if (this.error) parts.push(`<div class="sd-stat"><span>Can't refresh: ${esc(this.error)}</span></div>`);
    if (symbol.startsWith('BINANCEF:')) {
      const mine = this.positions(symbol);
      if (!f.error && !mine.length) parts.push(row('Position', 'None'));
      for (const p of mine) {
        parts.push(this.card(p, px));
      }
    } else if (symbol.startsWith('BINANCE:')) {
      const { ticker } = parseSymbol(symbol), base = /^(.+?)(USDT|USDC|FDUSD|BTC|ETH|BNB|EUR|TRY)$/.exec(ticker);
      if (o.spot.error) parts.push(`<div class="sd-stat"><span>Spot: ${esc(o.spot.error)}</span></div>`);
      else if (base) {
        const have = o.spot.balances.find((b) => b.asset === base[1])?.qty || 0;
        parts.push(row(`${esc(base[1])} held`, qtyText(have)));
        if (have && price > 0) parts.push(row('Worth now', `${formatNumber(have * price, 2)} ${esc(base[2])}`));
      }
    }
    const od = o.orders;
    if (od && !f.error) {
      const head = (text) => `<div class="sd-stat" style="margin-top:6px"><span>${text}</span></div>`, at = (x) => `${x.trigger ? `at ${px(x.trigger)}${x.price && x.price !== x.trigger ? `, limit ${px(x.price)}` : ''}` : px(x.price)}`;
      if (od.error) parts.push(head(`Open orders: ${esc(od.error)}`));
      else {
        const mine = od.list.filter((x) => x.symbol === symbol), others = od.list.filter((x) => x.symbol !== symbol);
        if (mine.length || symbol.startsWith('BINANCEF:')) parts.push(head(`Open orders${mine.length ? ` (${mine.length})` : ''}`), mine.map((x) => row(esc(orderText(x)), `${at(x)}${price > 0 && (x.trigger || x.price) ? ` <small class="muted">${((x.trigger || x.price) / price - 1) * 100 >= 0 ? '+' : '−'}${fixed(Math.abs((x.trigger || x.price) / price - 1) * 100, 1)}%</small>` : ''}`, x.side === 'buy' ? 'up' : 'down')).join('') || head('None'));
        if (others.length) {
          parts.push(head(`${mine.length || symbol.startsWith('BINANCEF:') ? 'Open orders on other coins' : 'Open futures orders'} (${others.length})`), others.slice(0, 20).map((x) => `<button class="sd-stat sd-pos" data-acc-sym="${esc(x.symbol)}" title="Open the chart"><span>${esc(displayTicker(x.symbol))} · ${esc(orderText(x))}</span><b class="${x.side === 'buy' ? 'up' : 'down'}">${at(x)}</b></button>`).join(''));
        }
        if (od.problem) parts.push(head(`Stop and take-profit orders can't be read: ${esc(od.problem)}`));
      }
    }
    if (isBinance(symbol)) {
      const tr = this.trades.get(symbol), list = recentTrades(tr?.list || []);
      const when = (s) => new Date(s * 1000).toLocaleString(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
      parts.push(`<div class="sd-stat" style="margin-top:6px"><span>My recent trades</span></div>`, list.map((x) => `<div class="sd-stat"><span>${esc(when(x.t))}</span><b class="${x.side === 'buy' ? 'up' : 'down'}">${x.side === 'buy' ? 'Buy' : 'Sell'} ${qtyText(x.qty)} @ ${px(x.price)}</b></div>${x.pnl ? `<div class="sd-stat"><span></span><b class="${cls(x.pnl)}">${money(x.pnl)}</b></div>` : ''}`).join('')
        || `<div class="sd-stat"><span>${tr?.error ? esc(tr.error) : tr?.ready ? (symbol.startsWith('BINANCEF:') ? 'None in the last 90 days' : 'None') : 'Loading…'}</span></div>`);
    }
    if (f && !f.error) {
      const others = f.positions.filter((p) => p.symbol !== symbol);
      if (others.length) {
        parts.push(`<div class="sd-stat" style="margin-top:6px"><span>${isBinance(symbol) ? 'Other open positions' : 'Open positions'}</span></div>`,
          others.map((p) => `<button class="sd-stat sd-pos" data-acc-sym="${esc(p.symbol)}" title="Open the chart"><span>${esc(displayTicker(p.symbol))} · ${p.side} ${qtyText(p.qty)}${p.leverage ? ` · ${p.leverage}x` : ''}</span><b class="${cls(p.pnl)}">${money(p.pnl)}${positionAt(p).roi == null ? '' : ` (${signed(positionAt(p).roi)}%)`}</b></button>`).join(''));
      }
      parts.push(row('Futures wallet', f.wallet == null ? '—' : `$${formatNumber(f.wallet, 2)}`));
    }
    return `<h4>My Binance account</h4>${parts.join('')}`;
  }
}
