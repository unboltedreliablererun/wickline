// The bot page (the robot button): runs a strategy by itself on Binance Futures coins with pretend money.
// bot-engine.js decides; this file brings candles and prices, keeps the state and draws the page. It runs while
// the app is open, also minimised, in one window only.

import { BotEngine, BOT_DEFAULTS, COST, FRAMES, SOURCES, btcFor, cleanConfig, levelsOf, newState, practiceBroker, problemOf, statsOf } from './bot-engine.js';
import { engine, scriptStore, TEMPLATES } from './scripts.js';
import { TESTED } from './strategies.js';
import { binanceGet, futuresExchangeInfo, QuoteStream } from './datafeed.js';
import { EXCHANGES } from './crypto-screener.js';
import { chime, popUp } from './alerts.js';
import { later } from './background-timer.js';
import { askConfirm } from './confirm-dialog.js';
import { downloadFile } from './csv.js';
import { $, esc, store, fixed, formatNumber, smartDecimals } from './util.js';
import { locale } from './i18n.js';

const STEP_MS = 4000, GAP_MS = 250, BARS = 1000, WARM_UP = 450, REVIEW_COINS = 150; // WARM_UP: candles before the test's start that go into the review file
const ICON = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4.5" y="8" width="15" height="11" rx="2.5"/><path d="M12 8V4.5M2.5 12.5v3M21.5 12.5v3M9 16h6"/></g><circle cx="9.2" cy="12.4" r="1.3" fill="currentColor"/><circle cx="14.8" cy="12.4" r="1.3" fill="currentColor"/><circle cx="12" cy="3.8" r="1.3" fill="currentColor"/></svg>';
const nameOf = (code) => /^\s*strategy\(\s*(['"])(.*?)\1/m.exec(code)?.[2] || '';
const cls = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : '');
const signed = (v, d = 2) => `${v < 0 ? '−' : v > 0 ? '+' : ''}${formatNumber(Math.abs(v), d)}`;
const px = (v) => (v == null ? '—' : formatNumber(v, smartDecimals(v)));
const when = (ms) => new Date(ms).toLocaleString(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

const CSS_TEXT = `
.bt-card { width: min(980px, 100%); max-height: 86vh; } #bot-modal { padding-top: 6vh; }
.bt-body { overflow-y: auto; padding: 0 18px 18px; display: grid; gap: 14px; font-variant-numeric: tabular-nums; }
.bt-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 12px 14px; border: 1px solid var(--border); border-radius: 10px; } .bt-bar p { flex: 1; min-width: 220px; margin: 0; } .bt-bar p b { display: block; color: var(--text-strong); font-size: 14px; } .bt-bar small { color: var(--muted); font-size: 12px; }
.bt-tag { padding: 3px 9px; border-radius: 999px; background: var(--panel-2); color: var(--text-strong); font-size: 11.5px; font-weight: 700; } .bt-tag.on { background: var(--up); color: #04120c; }
.bt-tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 8px; } .bt-tiles div { padding: 9px 12px; border-radius: 8px; background: var(--panel-2); } .bt-tiles span { display: block; color: var(--muted); font-size: 11.5px; } .bt-tiles b { font-size: 15px; color: var(--text-strong); }
.bt-form { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 12px 14px; } .bt-form label { display: grid; gap: 4px; align-content: start; color: var(--muted); font-size: 12px; } .bt-form .wide { grid-column: 1 / -1; } .bt-form .field { width: 100%; }
.bt-form textarea { min-height: 54px; padding: 8px 10px; resize: vertical; font: 13px/1.4 var(--font); } .bt-form label.check { display: flex; align-items: center; gap: 8px; color: var(--text); font-size: 13px; } .bt-note { margin: 0; color: var(--muted); font-size: 12.5px; line-height: 1.45; } .bt-note.bad { color: var(--down); }
.bt-body h4 { margin: 4px 0 6px; font-size: 13px; color: var(--text-strong); } .bt-scroll { overflow-x: auto; } .bt-body table { width: 100%; border-collapse: collapse; font-size: 12.5px; } .bt-body th { padding: 4px 8px; text-align: right; color: var(--muted); font-weight: 500; white-space: nowrap; } .bt-body td { padding: 6px 8px; text-align: right; border-top: 1px solid var(--border); white-space: nowrap; } .bt-body th:first-child, .bt-body td:first-child { text-align: left; padding-left: 0; }
.bt-body td button.sym { color: var(--text-strong); font-weight: 600; } .bt-body td button.sym:hover { text-decoration: underline; }
.bt-body .up { color: var(--up); } .bt-body .down { color: var(--down); }
.bt-line { width: 100%; height: 90px; display: block; } .bt-log { max-height: 180px; overflow-y: auto; font-size: 12px; color: var(--text); } .bt-log div { padding: 3px 0; border-top: 1px solid var(--border); } .bt-log span { color: var(--muted); margin-right: 8px; } .bt-log .bad, .bt-log .warn { color: var(--text-strong); }
#bot-btn { position: relative; } #bot-btn.on::after { content: ""; position: absolute; top: 5px; right: 5px; width: 8px; height: 8px; border-radius: 50%; background: var(--up); }
`;

export class BotPage {
  /** watchlist(): the shown list's symbols; onPick(symbol): opens a chart. */
  constructor({ watchlist, onPick, toast }) {
    Object.assign(this, { watchlist, onPick, toast });
    const saved = store.get('bot', null), ok = saved && typeof saved === 'object' && Array.isArray(saved.positions) && Array.isArray(saved.trades) && Number.isFinite(saved.balance);
    this.state = { ...newState(cleanConfig(saved?.config)), ...(ok ? saved : {}), config: cleanConfig(saved?.config) };
    this.on = false;
    this.opts = { sound: true, popup: true, ...store.get('botView', {}) };
    const journal = ok ? store.get('botJournal', []) : [];
    this.engine = new BotEngine({ state: this.state, journal: Array.isArray(journal) ? journal : [], broker: practiceBroker, candles: (s) => this.candles(s), run: (b, s) => this.run(b, s), onEvent: (e) => this.onEvent(e) });
    this.stream = new QuoteStream((full, q) => { const s = full.slice(9); if (this.on && q.price > 0) { this.engine.price(s, q.price).then(() => this.save()); this.soon(); } });
    const style = document.createElement('style');
    style.textContent = CSS_TEXT;
    document.head.append(style);
    const btn = this.btn = document.createElement('button');
    btn.id = 'bot-btn';
    btn.className = 'tb-btn icon';
    btn.title = 'Practice bot';
    btn.setAttribute('aria-label', 'Practice bot');
    btn.innerHTML = ICON;
    $('#settings-btn').before(btn);
    btn.addEventListener('click', () => this.open());
    const el = this.el = document.createElement('div');
    el.id = 'bot-modal';
    el.className = 'modal';
    el.hidden = true;
    el.innerHTML = '<div class="modal-card bt-card" role="dialog" aria-modal="true" aria-label="Practice bot" tabindex="-1"><div class="modal-head"><span>Practice bot</span><button type="button" class="close" aria-label="Close">×</button></div><div class="bt-body"><div data-bt="live"></div><div data-bt="form"></div><div data-bt="lists"></div></div></div>';
    document.body.append(el);
    el.addEventListener('mousedown', (e) => { if (e.target === el) this.close(); });
    el.addEventListener('click', (e) => this.onClick(e));
    el.addEventListener('change', (e) => this.onChange(e));
    document.addEventListener('keydown', (e) => { // the app's own keys must not act behind the page
      if (el.hidden || document.querySelector('.confirm-modal')) return;
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); this.close(); }
    }, true);
    addEventListener('pagehide', () => { if (this.on) this.save(true); }); // the last seconds count for a trailing stop
    if (ok && saved.running) this.start(true); // it was running when the app was closed
  }

  // --- the strategy ---------------------------------------------------------------------------------
  strategies() {
    const list = TEMPLATES.map((x) => ({ id: nameOf(x.code), label: x.label, code: x.code })).filter((x) => x.id);
    return [...list, ...scriptStore.list().filter((x) => /^\s*strategy\s*\(/m.test(x.code)).map((x) => ({ id: `script:${x.id}`, label: `My script: ${x.name}`, code: x.code }))];
  }

  chosen(id = this.state.config.strategy) { return this.strategies().find((x) => x.id === id) || null; }

  async run(bars, symbol) {
    const s = this.chosen(), c = this.state.config;
    if (!s) throw new Error('the strategy was deleted');
    const r = await engine().run(s.code, bars, {}, { tfSec: FRAMES[c.tf], tzOffset: 0, symbol: `BINANCEF:${symbol}`, noPlots: true, strategy: { ...COST, fillOn: 'open' } }, `bot:${s.id}`);
    if (!r.strategy?.next) throw new Error('this script isn\'t a strategy');
    return r.strategy;
  }

  async candles(symbol, limit = BARS, before = 0) {
    const list = await binanceGet('BINANCEF', `/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=${this.state.config.tf}&limit=${limit}${before ? `&endTime=${before * 1000 - 1}` : ''}`);
    return list.map((k) => ({ time: Math.floor(k[0] / 1000), open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5] }));
  }

  /** The Screener's coins, sorted and cut to the number asked for; once per candle. */
  async universe() {
    const { source, top } = this.state.config, due = this.engine.due, u = this.state.universe;
    if (source === 'list' || (u && u.due === due && u.key === `${source}${top}`)) return;
    const rows = (await EXCHANGES.BINANCEF.list()).filter((r) => r.quote === 'USDT' && r.v > 0).sort((a, b) => (source === 'gainers' ? b.c - a.c : b.v - a.v));
    if (!rows.length) throw new Error('the Screener has no coins yet');
    this.state.universe = { due, key: `${source}${top}`, coins: (source === 'all' ? rows : rows.slice(0, top)).map((r) => r.id) };
  }

  coinsText() { const c = this.state.config; return c.source === 'list' ? `${c.coins.length} coins` : c.source === 'all' ? 'all coins' : `the ${c.top} ${c.source === 'gainers' ? 'top gainers' : 'most traded coins'}`; }

  // --- running --------------------------------------------------------------------------------------
  async start(again = false) {
    if (this.on || this.starting) return;
    const problem = problemOf(this.state.config) || (this.chosen() ? null : 'Choose a strategy');
    if (problem) { this.error = problem; this.paint(); return; }
    this.starting = true;
    this.error = null;
    this.paint();
    try {
      // One window at a time: two would trade the same signals twice.
      if (navigator.locks) {
        const got = await new Promise((yes) => { navigator.locks.request('wickline-bot', { ifAvailable: true }, (lock) => { yes(!!lock); return lock ? new Promise((free) => { this.free = free; }) : null; }).catch(() => yes(true)); });
        if (!got) throw new Error('The bot already runs in another window of the app');
      }
      const info = await futuresExchangeInfo().catch(() => null), trading = info && new Set(info.symbols.filter((x) => x.status === 'TRADING').map((x) => x.symbol));
      if (trading && this.state.config.source === 'list') {
        const gone = this.state.config.coins.filter((s) => !trading.has(s));
        if (gone.length === this.state.config.coins.length) throw new Error('None of these coins is on Binance Futures');
        if (gone.length) { this.state.config.coins = this.state.config.coins.filter((s) => trading.has(s)); this.engine.say(`Left out, not on Binance Futures: ${gone.join(', ')}`, 'warn'); }
      }
      this.on = true;
      this.state.started ??= Date.now();
      if (!again) this.engine.say(`Started: ${this.chosen().label}, ${this.state.config.tf.toUpperCase()}, ${this.coinsText()}`, 'info', { event: 'start', config: { ...this.state.config } });
      this.save(true);
      this.loop();
    } catch (e) { this.error = e.message; this.free?.(); this.free = null; } finally { this.starting = false; this.paint(); }
  }

  stop() {
    if (!this.on) return;
    this.on = false;
    this.stream.stop();
    this.free?.();
    this.free = null;
    this.engine.say(this.state.positions.length ? 'Stopped. Open positions are kept but not watched' : 'Stopped', 'info', { event: 'stop' });
    this.save(true);
    this.paint();
  }

  /** Every few seconds: coins whose candle has closed, one after another. */
  async loop() {
    if (!this.on || this.looping) return;
    this.looping = true;
    try {
      this.engine.alive();
      this.engine.newDay();
      try { await this.universe(); } catch (e) { this.trouble = `Coin list: ${e.message}`; } // the coins of before go on
      for (const symbol of this.engine.waiting()) {
        if (!this.on) break;
        if ((this.retry?.get(symbol) ?? 0) > Date.now()) continue;
        try { await this.engine.check(symbol); this.retry?.delete(symbol); this.trouble = null; } catch (e) {
          (this.retry ||= new Map()).set(symbol, Date.now() + 30000);
          const text = `${symbol}: ${e.message}`, due = this.engine.due;
          if ((this.told ||= {})[symbol] !== due) { this.told[symbol] = due; this.engine.note(text, 'error', { symbol }); } // once per candle
          this.trouble = text;
        }
        this.save();
        this.soon();
        await new Promise((r) => { later(r, GAP_MS); });
      }
      if (this.on) this.stream.setSymbols([...new Set(this.state.positions.map((p) => `BINANCEF:${p.symbol}`))]);
      this.engine.mark();
      this.save();
      this.soon();
    } finally { this.looping = false; if (this.on) later(() => this.loop(), STEP_MS); }
  }

  onEvent(e) {
    if (e.kind === 'log') return;
    const text = e.kind === 'open' ? [`Bot ${e.joined ? 'joined' : 'opened'} ${e.p.side} ${e.p.symbol}`, `Practice, at ${px(e.p.price)}`] : e.kind === 'close' ? [`Bot closed ${e.tr.symbol}: ${signed(e.tr.pct)}%`, `Practice, ${signed(e.tr.pnl)} USDT · ${e.tr.why}`] : ['Bot stopped for today', 'The daily loss limit was reached'];
    if (this.opts.sound) chime();
    if (this.opts.popup) popUp(text[0], text[1], () => { const s = e.p?.symbol || e.tr?.symbol; if (s) this.onPick(`BINANCEF:${s}`); }, 'bot');
    this.save(true);
    this.soon();
  }

  /** Prices come many times a second: saved at most every few seconds, trades at once. */
  save(now = false) {
    if (!now && Date.now() - (this.savedAt || 0) < 5000) return;
    this.savedAt = Date.now();
    store.set('bot', { ...this.state, running: this.on });
    if (this.engine.noted) { this.engine.noted = false; store.set('botJournal', this.engine.journal); }
  }

  /** Everything needed to judge the test later, in one file: settings, trades, all signals, balance, and the candles of the time, so that other settings can be tried on the same weeks. */
  async review() {
    const s = this.state, c = s.config, f = this.engine.frame, eq = this.engine.equity, first = Math.min(s.started || Date.now(), s.trades[0]?.t0 ?? Infinity) / 1000, from = Math.floor(first / f) * f - WARM_UP * f;
    const all = [...new Set(['BTCUSDT', ...s.trades.map((t) => t.symbol), ...this.engine.coins, ...this.engine.journal.filter((j) => j.facts).map((j) => j.symbol)])], coins = all.slice(0, REVIEW_COINS), candles = {}, missing = [], need = Math.min(1500, Math.ceil((Date.now() / 1000 - from) / f) + 2);
    for (const symbol of coins) {
      try {
        await new Promise((r) => { later(r, GAP_MS); });
        let bars = await this.candles(symbol, need);
        for (let i = 0; i < 3 && bars.length && bars[0].time > from; i++) { const more = await this.candles(symbol, 1500, bars[0].time); if (!more.length) break; bars = [...more, ...bars]; }
        candles[symbol] = bars.filter((b) => b.time >= from && b.time <= this.engine.due).map((b) => [b.time, b.open, b.high, b.low, b.close, b.volume]);
      } catch { missing.push(symbol); }
    }
    return { app: 'wickline-bot-review', version: 1, made: new Date().toISOString(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, mode: 'practice', cost: COST, config: c, strategy: this.chosen()?.code ?? null,
      started: s.started, uptime: this.engine.uptime(), runs: s.runs, balance: s.balance, equity: eq, stats: statsOf(s, eq), positions: s.positions, trades: s.trades, points: s.points, journal: this.engine.journal, universe: s.universe ?? null, candles, missing, leftOut: all.slice(REVIEW_COINS) };
  }

  // --- the page --------------------------------------------------------------------------------------
  open() {
    this.back = document.activeElement;
    this.el.hidden = false;
    this.paint();
    $('.bt-card', this.el).focus({ preventScroll: true });
  }

  close() { this.el.hidden = true; this.back?.focus?.({ preventScroll: true }); }

  soon() { if (!this.el.hidden && !this.waitPaint) this.waitPaint = setTimeout(() => { this.waitPaint = null; this.paint(true); }, 700); }

  /** live: only what moves, so that a form being filled in stays. */
  paint(live = false) {
    this.btn.classList.toggle('on', this.on);
    if (this.el.hidden) return;
    const part = (n) => this.el.querySelector(`[data-bt="${n}"]`), set = (n, html) => { const p = part(n); if (p.last === html) return; const at = p.querySelector('.bt-log')?.scrollTop; p.last = html; p.innerHTML = html; if (at) p.querySelector('.bt-log').scrollTop = at; };
    set('live', this.liveHtml());
    if (!live) { part('form').last = null; set('form', this.formHtml()); }
    set('lists', this.listsHtml());
  }

  liveHtml() {
    const s = this.state, c = s.config, eq = this.engine.equity, st = statsOf(s, eq), all = eq - c.balance, left = this.on ? this.engine.waiting().length : 0, used = s.trades.length || s.positions.length || s.started, up = this.engine.uptime();
    const next = new Date((this.engine.due + 2 * this.engine.frame) * 1000).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
    const status = this.starting ? 'Starting…' : this.on ? (s.day?.stopped ? 'Stopped for today: daily loss limit reached' : !this.engine.coins.length ? 'Reading the coin list…' : left ? `Reading charts, ${left} to go…` : `Watching ${this.engine.coins.length} coins, next candle at ${next}`) : s.positions.length ? 'Not running: open positions aren\'t watched' : 'Not running';
    const tile = (l, v, k = '') => `<div><span>${l}</span><b class="${k}">${v}</b></div>`;
    return `<div style="display:grid;gap:12px"><div class="bt-bar"><span class="bt-tag${this.on ? ' on' : ''}">${this.on ? 'Running' : 'Off'}</span><p><b>${esc(status)}</b><small>Pretend money on live Binance Futures prices. It works while the app is open and the PC is awake.</small></p>
      ${s.positions.length && this.on ? '<button type="button" class="btn-ghost" data-do="close-all">Close all</button>' : ''}<button type="button" class="${this.on ? 'btn-ghost' : 'btn-primary'}" data-do="${this.on ? 'stop' : 'start'}"${this.starting ? ' disabled' : ''}>${this.on ? 'Stop' : 'Start'}</button></div>
      ${this.error ? `<p class="bt-note bad" role="alert">${esc(this.error)}</p>` : this.trouble && this.on ? `<p class="bt-note">Trying again soon: ${esc(this.trouble)}</p>` : ''}
      ${used ? `<div class="bt-tiles">${tile('Balance (USDT)', formatNumber(eq, 2))}${tile('Profit / loss', `${signed(all)} (${signed((all / c.balance) * 100)}%)`, cls(all))}${tile('Trades closed', st.trades)}${tile('Winners', st.winRate == null ? '—' : `${fixed(st.winRate, 0)}%`)}${tile('Profit factor', st.factor == null ? '—' : fixed(st.factor, 2))}${tile('Largest drop', `${fixed(st.drawdown, 1)}%`)}${up == null ? '' : tile('Time running', `${fixed(up * 100, 0)}%`)}</div>${this.lineHtml(eq)}` : ''}</div>`;
  }

  lineHtml(eq) {
    const pts = [...this.state.points.map((p) => p[1]), eq];
    if (pts.length < 8) return '';
    const start = this.state.config.balance, lo = Math.min(...pts, start), hi = Math.max(...pts, start), y = (v) => 86 - ((v - lo) / (hi - lo || 1)) * 80, x = (i) => (i / (pts.length - 1)) * 1000;
    return `<svg class="bt-line" viewBox="0 0 1000 90" preserveAspectRatio="none" role="img" aria-label="Balance from ${formatNumber(start, 2)} to ${formatNumber(eq, 2)}"><path d="M0 ${y(start)}H1000" stroke="var(--muted)" stroke-dasharray="4 5" vector-effect="non-scaling-stroke" opacity=".6"/><path d="M${pts.map((v, i) => `${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join('L')}" fill="none" stroke="#4FA3F7" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>`;
  }

  formHtml() {
    const c = this.state.config, off = this.on ? ' disabled' : '', list = this.strategies(), num = (k, label, step = 1, more = '') => `<label>${label}<input class="field" type="number" data-c="${k}" value="${c[k]}" step="${step}" min="0"${off}>${more}</label>`;
    const t = TESTED[c.strategy], each = this.engine.equity * (c.size / 100) * c.leverage;
    const tested = t ? `<p class="bt-note wide"><b>Tested before</b> on Binance Futures coins, Jan 2023 to May 2025, with fees and funding, no leverage: ${['1h', '4h', '1d'].map((f, i) => `${f.toUpperCase()} ${signed(t[i][0], 0)}% a year, largest drop ${t[i][1]}%`).join(' · ')}. Past results don't promise anything.</p>` : c.strategy.startsWith('script:') ? '<p class="bt-note wide">Your own script: try it in the Strategy tester first.</p>' : '';
    return `<h4>Settings${this.on ? ' <span class="bt-note">(stop the bot to change them)</span>' : ''}</h4><div class="bt-form">
      <label>Strategy<select class="field" data-c="strategy"${off}>${list.map((x) => `<option value="${esc(x.id)}"${x.id === c.strategy ? ' selected' : ''}>${esc(x.label.replace(/^Strategy: /, ''))}</option>`).join('')}</select></label>
      <label>Timeframe<select class="field" data-c="tf"${off}>${Object.keys(FRAMES).map((f) => `<option value="${f}"${f === c.tf ? ' selected' : ''}>${f.toUpperCase()}</option>`).join('')}</select></label>
      ${num('balance', 'Starting balance (USDT)', 100)}${num('size', 'Margin per trade (% of balance)', 1)}${num('leverage', 'Leverage', 1)}${num('max', 'Coins open at once, at most', 1)}${num('safety', 'Safety stop (% price move)', 1)}${num('dayLoss', 'Stop for the day at a loss of %', 1)}
      ${tested}<p class="bt-note wide">Each trade is about ${formatNumber(each, 2)} USDT; with ${c.max} coins open that is ${fixed(Math.min(c.leverage, (c.size * c.leverage * c.max) / 100), 1)}× your balance.</p>
      <label>Coins<select class="field" data-c="source"${off}>${Object.entries(SOURCES).map(([k, v]) => `<option value="${k}"${k === c.source ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
      ${c.source === 'volume' || c.source === 'gainers' ? num('top', 'How many coins', 10) : ''}
      <label>Bitcoin filter<select class="field" data-c="btc"${off}>${[['off', 'Off'], ['strong', 'Skip trades strongly against it'], ['any', 'Only trade with it']].map(([k, v]) => `<option value="${k}"${k === c.btc ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
      <p class="bt-note wide">${c.source === 'list' ? '' : 'The coin list is read again at every candle. When there are more signals than free places, the first coins on the list go first. '}The Bitcoin filter looks at Bitcoin's distance from its 200-candle average: "strongly" is 8% or more on the wrong side.${btcFor(c.strategy) !== 'off' ? ' It helped this strategy in tests on 2020 to 2025, 4H.' : ''}</p>
      ${c.source !== 'list' ? '' : `<label class="wide">My coins (Binance Futures)<textarea class="field" data-c="coins" spellcheck="false"${off}>${c.coins.map((s) => s.replace(/USDT$/, '')).join(', ')}</textarea></label>
      <div class="wide" style="display:flex;flex-wrap:wrap;gap:8px"><button type="button" class="btn-ghost" data-do="coins-main"${off}>15 large coins</button><button type="button" class="btn-ghost" data-do="coins-list"${off}>From my watchlist</button></div>`}
      <div class="wide"><button type="button" class="btn-ghost" data-do="tested"${off}>Use the tested settings</button></div>
      <label class="check"><input type="checkbox" data-c="shorts"${c.shorts ? ' checked' : ''}${off}>Also go short, if the strategy does</label><label class="check"><input type="checkbox" data-c="join"${c.join ? ' checked' : ''}${off}>Join trades already running when I start</label>
      <label class="check"><input type="checkbox" data-o="sound"${this.opts.sound ? ' checked' : ''}>Sound on a trade</label><label class="check"><input type="checkbox" data-o="popup"${this.opts.popup ? ' checked' : ''}>Notification on a trade</label></div>`;
  }

  listsHtml() {
    const s = this.state, sym = (x) => `<button type="button" class="sym" data-sym="${esc(x)}" title="Open the chart">${esc(x.replace(/USDT$/, ''))}</button>`;
    const open = s.positions.map((p) => { const price = this.engine.prices.get(p.symbol) ?? p.last, v = this.engine.profit(p), l = levelsOf(p, s.config.safety); return `<tr><td>${sym(p.symbol)}</td><td>${p.side === 'long' ? 'Long' : 'Short'}</td><td>${formatNumber(p.qty * p.price, 2)}</td><td>${px(p.price)}</td><td>${px(price)}</td><td>${px(l.stop)}</td><td>${px(l.target)}</td><td class="${cls(v)}">${signed(v)} (${signed((v / (p.qty * p.price)) * 100)}%)</td><td>${when(p.t)}</td></tr>`; }).join('');
    const done = s.trades.slice(-100).reverse().map((t) => `<tr><td>${sym(t.symbol)}</td><td>${t.side === 'long' ? 'Long' : 'Short'}</td><td>${px(t.in)}</td><td>${px(t.out)}</td><td class="${cls(t.pnl)}">${signed(t.pnl)} (${signed(t.pct)}%)</td><td>${esc(t.why)}</td><td>${when(t.t1)}</td></tr>`).join('');
    return `<div style="display:grid;gap:14px">${open ? `<div><h4>Open positions (${s.positions.length})</h4><div class="bt-scroll"><table><tr><th>Coin</th><th>Side</th><th>Size (USDT)</th><th>Entry</th><th>Now</th><th>Stop</th><th>Target</th><th>Profit / loss</th><th>Since</th></tr>${open}</table></div></div>` : ''}
      ${done ? `<div><h4>Closed trades (${s.trades.length})</h4><div class="bt-scroll"><table><tr><th>Coin</th><th>Side</th><th>In</th><th>Out</th><th>Profit / loss</th><th>Why</th><th>Closed</th></tr>${done}</table></div></div>` : ''}
      ${s.log.length ? `<div><h4>What it did</h4><div class="bt-log">${s.log.slice(0, 100).map((l) => `<div class="${l.kind}"><span>${when(l.t)}</span>${esc(l.text)}</div>`).join('')}</div></div>` : ''}
      ${s.trades.length || s.log.length ? `<div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px"><button type="button" class="btn-primary" data-do="review"${this.making ? ' disabled' : ''}>${this.making ? 'Collecting…' : 'Download review file'}</button>${s.trades.length ? '<button type="button" class="btn-ghost" data-do="csv">Download trades (CSV)</button>' : ''}${this.on ? '' : '<button type="button" class="btn-ghost" data-do="reset">Start over</button>'}</div><p class="bt-note">The review file holds the settings, every trade and signal, also the skipped ones, the balance, and the strategy's code and candles. No keys or account details.</p>` : ''}</div>`;
  }

  onChange(e) {
    const d = e.target.dataset;
    if (d.o) { this.opts[d.o] = e.target.checked; store.set('botView', this.opts); return; }
    if (!d.c || this.on) return;
    const v = e.target.type === 'checkbox' ? e.target.checked : d.c === 'coins' ? e.target.value.split(/[\s,;]+/) : e.target.value;
    this.setConfig({ [d.c]: v, ...(d.c === 'strategy' ? { btc: btcFor(v) } : {}) }); // each strategy's own filter
  }

  setConfig(change) {
    const s = this.state, before = s.config, c = cleanConfig({ ...before, ...change });
    if (c.balance !== before.balance) { if (s.trades.length || s.positions.length) { this.toast('Press "Start over" first to change the starting balance'); c.balance = before.balance; } else s.balance = c.balance; }
    if (c.tf !== before.tf || c.strategy !== before.strategy) s.seen = {};
    if (c.tf !== before.tf || c.source !== before.source || c.top !== before.top) s.universe = null;
    const changed = Object.keys(c).filter((k) => String(c[k]) !== String(before[k]));
    if (changed.length && s.started) this.engine.note(`Settings changed: ${changed.join(', ')}`, 'info', { event: 'settings', from: Object.fromEntries(changed.map((k) => [k, before[k]])), to: Object.fromEntries(changed.map((k) => [k, c[k]])) });
    s.config = c;
    this.error = problemOf(c);
    this.save(true);
    this.paint();
  }

  async onClick(e) {
    if (e.target.closest('.close')) { this.close(); return; }
    const sym = e.target.closest('[data-sym]')?.dataset.sym, what = e.target.closest('[data-do]')?.dataset.do;
    if (sym) { this.close(); this.onPick(`BINANCEF:${sym}`); return; }
    if (what === 'start') {
      if (this.state.positions.length && !await askConfirm('Positions from before are still open. The bot goes on with them, by the strategy chosen now.', { ok: 'Start', danger: false })) return;
      this.start();
    } else if (what === 'stop') this.stop();
    else if (what === 'close-all') { if (await askConfirm(`Close all ${this.state.positions.length} practice positions at the price of now?`, { ok: 'Close all' })) { await this.engine.closeAll(); this.save(true); this.paint(); } } else if (what === 'tested') this.setConfig({ ...BOT_DEFAULTS, balance: this.state.config.balance }); else if (what === 'coins-main') this.setConfig({ coins: BOT_DEFAULTS.coins });
    else if (what === 'coins-list') {
      const coins = this.watchlist().filter((s) => /^BINANCEF?:.+(USDT|USDC)$/.test(s)).map((s) => s.replace(/^BINANCEF?:/, ''));
      if (coins.length) this.setConfig({ coins }); else this.toast('No Binance coins in this watchlist');
    } else if (what === 'review') {
      if (this.making) return;
      this.making = true;
      this.paint(true);
      try {
        const r = await this.review();
        downloadFile(`wickline-bot-review-${new Date().toLocaleDateString('sv')}.json`, JSON.stringify(r), 'application/json');
        this.toast(r.missing.length ? `Saved, but without the candles of ${r.missing.length} coins: try again later for a complete file` : 'Review file saved');
      } finally { this.making = false; this.paint(true); }
    } else if (what === 'csv') {
      downloadFile(`wickline-bot-${new Date().toLocaleDateString('sv')}.csv`, ['Coin,Side,Quantity,Entry,Exit,Opened,Closed,Profit USDT,Profit %,Fees,Furthest up %,Furthest down %,Bitcoin vs average %,Change 24h %,Change 30d %,ATR %,Relative volume,Strategy,Timeframe,Leverage,Why', ...this.state.trades.map((t) => [t.symbol, t.side, t.qty, t.in, t.out, new Date(t.t0).toISOString(), new Date(t.t1).toISOString(), t.pnl.toFixed(4), t.pct.toFixed(3), t.fees.toFixed(4), t.up?.toFixed(3) ?? '', t.down?.toFixed(3) ?? '', t.facts?.btc ?? '', t.facts?.ch24 ?? '', t.facts?.ch30d ?? '', t.facts?.atr ?? '', t.facts?.relVol ?? '', `"${String(this.chosen(t.by)?.label ?? t.by ?? '').replace(/^Strategy: /, '').replace(/"/g, '""')}"`, t.tf ?? '', t.lev ?? '', `"${String(t.why).replace(/"/g, '""')}"`].join(','))].join('\n'), 'text/csv');
    } else if (what === 'reset') {
      if (!await askConfirm('Start over with the starting balance? The practice trades and the journal are deleted: download the review file first if you want to keep them.', { ok: 'Start over' })) return;
      const c = this.state.config;
      for (const k of Object.keys(this.state)) delete this.state[k];
      Object.assign(this.state, newState(c));
      this.engine.journal.length = 0;
      this.engine.noted = true;
      this.save(true);
      this.paint();
    }
  }
}
