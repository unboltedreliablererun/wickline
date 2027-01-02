// The trading bot's decisions, without the page: which strategy signals to follow, the size of a trade, stops
// and the daily limit. bot.js gives it candles, prices and a broker; the practice broker is here too.
//
// The strategy runs in the ordinary backtester over the last closed candles (backtest.js). What it wants to do at
// the next open (`next`) is what the bot does now, so the bot trades what the Strategy tester shows. The bot only
// joins trades that start while it runs, unless "join" is on, and leaves when the strategy has left.

import { trimLog } from './bot-log.js';

export const BOT_DEFAULTS = Object.freeze({
  strategy: 'Supertrend + ADX', tf: '4h', source: 'volume', top: 100, btc: 'strong', coins: ['BTC', 'ETH', 'BNB', 'SOL', 'XRP', 'DOGE', 'ADA', 'AVAX', 'LINK', 'LTC', 'BCH', 'DOT', 'TRX', 'ETC', 'XLM'].map((c) => `${c}USDT`),
  balance: 1000, size: 5, leverage: 1, max: 20, safety: 25, target: 0, part: 0, partAt: 20, partMore: false, idle: 0, idleAt: 20, adds: 0, addAt: 5, dayLoss: 10, floor: 0, order: 'list', shorts: true, join: false,
});
/** The strategy that did best with few coins: the 8 most traded are watched, at most 5 are open, and longs that run get more. */
export const FEW_COINS = Object.freeze({ strategy: 'WaveTrend + EMA 200', tf: '4h', source: 'volume', top: 8, btc: 'off', size: 5, leverage: 1, max: 5, safety: 25, target: 0, part: 0, idle: 0, adds: 3, addAt: 5, shorts: true });
export const FRAMES = Object.freeze({ '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 });
export const COST = Object.freeze({ commission: 0.05, slippage: 0.05 }); // % per fill: Binance futures' ordinary taker fee, and a little lost on the price
const MAX_TRADES = 1000, LOG = { important: 200, other: 100, newest: true }, MAX_POINTS = 4000, MAX_JOURNAL = 5000, MAX_RUNS = 500, LATE = 0.25; // a month is about 2,900 points
/** Where the coins come from: an own list, or the Screener's coins, read again at every candle. */
export const SOURCES = Object.freeze({ volume: 'Most traded (Screener)', gainers: 'Top gainers, 24h (Screener)', all: 'All coins (Screener)', list: 'My own list' });
/** Leaves out trades against Bitcoin's trend: the most its price may be on the wrong side of its 200-candle average, %. */
export const BTC_FILTER = Object.freeze({ off: Infinity, strong: 8, any: 0, reverse: 8 });
/** Which signals go first when there are more than free places. */
export const ORDERS = Object.freeze({ list: 'As the coins are listed', month: 'By last month\'s move' });
/** 0: the coin moved 20 to 35% in 30 days, the trade's way. 2: more than 20% against the trade. 1: anything else. */
export const placeOf = (side, month) => { const m = Number.isFinite(month) ? (side === 'long' ? month : -month) : 0; return m >= 20 && m <= 35 ? 0 : m < -20 ? 2 : 1; };
/** The filter that helped each strategy in the tests (4H, 274 coins, 2020-22 and 2023-25 both). */
export const btcFor = (strategy) => ({ 'Supertrend + ADX': 'strong', 'EMA 9/21 Both Ways': 'strong', 'Supertrend + Time Stop': 'any' })[strategy] || 'off';
const pct = (v, lo, hi, def) => (Number.isFinite(Number(v)) && v !== '' && v !== null ? Math.min(hi, Math.max(lo, Number(v))) : def);

/** Settings made safe. */
export function cleanConfig(c = {}) {
  const d = BOT_DEFAULTS, coins = [...new Set((Array.isArray(c.coins) ? c.coins : d.coins).map((s) => String(s).toUpperCase().replace(/^BINANCEF?:/, '').replace(/\.P$/, '').replace(/[^A-Z0-9_]/g, '')).filter(Boolean).map((s) => (/(USDT|USDC)$/.test(s) ? s : `${s}USDT`)))].slice(0, 100);
  const strategy = typeof c.strategy === 'string' && c.strategy ? c.strategy.slice(0, 100) : d.strategy;
  return {
    strategy, source: Object.hasOwn(SOURCES, c.source) ? c.source : c.coins ? 'list' : d.source, top: Math.round(pct(c.top, 5, 300, d.top)), btc: Object.hasOwn(BTC_FILTER, c.btc) ? c.btc : btcFor(strategy), tf: Object.hasOwn(FRAMES, c.tf) ? c.tf : d.tf, coins,
    balance: pct(c.balance, 10, 1e7, d.balance), size: pct(c.size, 0.5, 100, d.size), leverage: Math.round(pct(c.leverage, 1, 20, d.leverage)), max: Math.round(pct(c.max, 1, 40, d.max)),
    safety: pct(c.safety, 0.5, 90, d.safety), target: pct(c.target, 0, 1000, d.target), part: pct(c.part, 0, 90, d.part), partAt: pct(c.partAt, 1, 500, d.partAt), partMore: c.partMore === true, idle: pct(c.idle, 0, 365, d.idle), idleAt: pct(c.idleAt, 1, 500, d.idleAt), adds: Math.round(pct(c.adds, 0, 10, d.adds)), addAt: pct(c.addAt, 0.5, 500, d.addAt), dayLoss: pct(c.dayLoss, 1, 100, d.dayLoss), floor: pct(c.floor, 0, 1e7, d.floor), order: Object.hasOwn(ORDERS, c.order) ? c.order : d.order, shorts: c.shorts !== false, join: c.join === true,
  };
}

const other = (side) => (side === 'long' ? 'short' : 'long');
/** The side the strategy itself is on: a reversed trade is the opposite of its signal. */
const signalOf = (p) => (p.rev ? other(p.side) : p.side);

/** What is wrong with the settings, in words, or null. */
export function problemOf(c) {
  if (c.source === 'list' && !c.coins.length) return 'Add at least one coin';
  // Binance closes the position when the loss nears the margin: the stop has to come first.
  if (c.safety * c.leverage > 80) return `At ${c.leverage}x a position is liquidated after a move of about ${Math.floor(95 / c.leverage)}%: set the safety stop to ${Math.floor(80 / c.leverage)}% or less`;
  return null;
}

export const newState = (config) => ({ config, balance: config.balance, started: null, positions: [], trades: [], log: [], points: [], runs: [], seen: {}, left: {}, day: null, seq: 0, tag: `wl${Date.now().toString(36)}` });

/** A broker opens and closes; the demo's is bot-demo.js. `remote`: the stops wait at Binance, so the engine doesn't act on them itself.
    Fills at the live price, a little worse, with the fee: pretend money. */
export const practiceBroker = {
  open: async ({ side, notional, price }) => { const px = price * (1 + (side === 'long' ? 1 : -1) * COST.slippage / 100); return { price: px, qty: notional / px, fee: notional * COST.commission / 100 }; },
  close: async (p, price) => { const px = price * (1 - (p.side === 'long' ? 1 : -1) * COST.slippage / 100); return { price: px, fee: px * p.qty * COST.commission / 100 }; },
};

/** A position's stop and target now: { stop, target, why }. The nearest counts. take: the bot's own take profit, %, 0: none. */
export function levelsOf(p, safety, take = 0) {
  const long = p.side === 'long', off = (v, up) => p.price * (1 + (up ? 1 : -1) * v / 100);
  let stop = off(safety, !long), why = 'Safety stop', target = null;
  const nearer = (v, reason) => { if (v > 0 && (long ? v > stop : v < stop)) { stop = v; why = reason; } }, sooner = (v) => { if (v > 0 && (target == null || (long ? v < target : v > target))) target = v; };
  if (take > 0) sooner(off(take, long));
  for (const x of p.exits || []) {
    if (x.from != null && x.from !== p.id) continue;
    if (x.stopLoss > 0) nearer(off(x.stopLoss, !long), 'Stop loss');
    if (x.takeProfit > 0) sooner(off(x.takeProfit, long));
    if (x.stopPrice > 0) nearer(x.stopPrice, 'Stop');
    if (x.limitPrice > 0) sooner(x.limitPrice);
    if (x.trailing > 0) nearer(p.best * (1 + (long ? -1 : 1) * x.trailing / 100), 'Trailing stop');
  }
  return { stop, target, why };
}

/**
 * Whether a winner gets another entry now: the long it would join, or null. Each entry is as large as the first, and comes when a candle
 * closed addAt % above the last one. Only longs: in the tests adding to shorts lost money, as a coin can rise without end but not fall so.
 */
export function addTo(positions, price, c) {
  const own = positions.filter((p) => p.side === 'long' && !p.rev && !p.leaving);
  if (!(c.adds > 0) || !own.length || own.length > c.adds || own.length !== positions.length) return null;
  const last = own.reduce((a, p) => (p.t >= a.t ? p : a));
  return price >= last.price * (1 + c.addAt / 100) ? last : null;
}
const MAX_PARTS = 9;
/** Where the next part of a winner is sold: at partAt %, and with partMore at every further partAt %. → a price, or null. */
export function nextPart(p, c) {
  const k = p.parts || 0, at = (c.partAt * (k + 1)) / 100;
  if (!(c.part > 0) || (k && !c.partMore) || k >= MAX_PARTS || (p.side === 'short' && at >= 1)) return null;
  return p.price * (1 + (p.side === 'long' ? at : -at));
}
/** How a position has gone by its closed candles: { best: its furthest %, days since then }, or null before the first one. */
export function idleOf(p, bars, frame) {
  const long = p.side === 'long', own = bars.filter((b) => (b.time + frame / 2) * 1000 > p.t);
  if (!own.length) return null;
  const top = own.reduce((a, b) => ((long ? b.high > a.high : b.low < a.low) ? b : a));
  return { best: (long ? top.high / p.price - 1 : 1 - top.low / p.price) * 100, days: (own.at(-1).time - top.time) / 86400 };
}

/** What the market looked like at the last closed candle, kept with every trade and signal so that winners and losers can be compared later. */
export function factsOf(bars, frame) {
  const n = bars.length, last = bars[n - 1], day = Math.max(1, Math.round(86400 / frame)), r = (v, d = 2) => (Number.isFinite(v) ? Number(v.toFixed(d)) : null);
  const ago = (k) => (n > k ? (last.close / bars[n - 1 - k].close - 1) * 100 : NaN), mean = (l, f) => l.reduce((s, b, i) => s + f(b, i), 0) / l.length;
  const vol = (l) => mean(l, (b) => (b.volume || 0) * b.close), atr = n > 15 ? mean(bars.slice(-14), (b, i) => { const p = bars[n - 15 + i].close; return Math.max(b.high - b.low, Math.abs(b.high - p), Math.abs(b.low - p)); }) : NaN;
  return { ch24: r(ago(day)), ch7d: r(ago(7 * day)), ch30d: r(ago(30 * day)), atr: r((atr / last.close) * 100), vol24: r(vol(bars.slice(-day)) * day, 0), relVol: r(vol(bars.slice(-day)) / vol(bars.slice(-30 * day))), avg200: r(gapOf(bars)) };
}
/** How far the last close is above (+) or below its 200-candle average, %; NaN with too few candles. */
export const gapOf = (bars) => (bars.length < 200 ? NaN : (bars.at(-1).close / (bars.slice(-200).reduce((s, b) => s + b.close, 0) / 200) - 1) * 100);

export class BotEngine {
  /** journal: every event with its figures, for a review later; the log is the short version on the page.
      run(bars) → the backtest's report of the strategy; candles(symbol) → its last bars, oldest first; onEvent({ kind, ... }). */
  constructor({ state, broker, candles, run, now = Date.now, onEvent = () => {}, journal = [] }) {
    Object.assign(this, { state, broker, candles, run, now, onEvent, journal });
    this.prices = new Map();
    this.busy = new Set(); // positions being closed
  }

  get c() { return this.state.config; }
  get frame() { return FRAMES[this.c.tf]; }
  profit(p, price = this.prices.get(p.symbol) ?? p.last ?? p.price) { return (p.side === 'long' ? price - p.price : p.price - price) * p.qty; }
  get equity() { return this.state.balance + this.state.positions.reduce((s, p) => s + this.profit(p), 0); }

  /** A row of the journal. */
  note(text, kind, more = {}) { this.journal.push({ t: this.now(), kind, text, ...more }); if (this.journal.length > MAX_JOURNAL) this.journal.splice(0, this.journal.length - MAX_JOURNAL); this.noted = true; }

  say(text, kind = 'info', more) { this.note(text, kind, more); this.state.log.unshift({ t: this.now(), text, kind, ...(more?.symbol ? { symbol: more.symbol } : {}) }); trimLog(this.state.log, LOG); this.onEvent({ kind: 'log', text, tone: kind, symbol: more?.symbol }); }

  /** The last closed candle's start; a few seconds are left for Binance to finish it. */
  get due() { const f = this.frame; return (Math.floor((this.now() / 1000 - 3) / f) - 1) * f; }
  /** The coins now, and any with a position: those must be followed to their end. */
  get coins() { return [...new Set([...this.state.positions.map((p) => p.symbol), ...(this.c.source === 'list' ? this.c.coins : this.state.universe?.coins || [])])]; }
  waiting() { return this.coins.filter((s) => (this.state.seen[s] ?? 0) < this.due); }

  /** Bitcoin's place against its average, read once per candle. */
  async bitcoin(due) {
    if (this.btc?.due !== due) {
      const gap = gapOf((await this.candles('BTCUSDT')).filter((b) => b.time <= due));
      if (!Number.isFinite(gap)) throw new Error('Bitcoin\'s candles aren\'t there yet');
      this.btc = { due, gap };
    }
    return this.btc.gap;
  }

  /** One coin after its candle closed. → { signals: the sides it wants to open now, side: the strategy's own position } */
  async check(symbol) {
    const due = this.due, f = this.frame, got = await this.candles(symbol), bars = got.filter((b) => b.time <= due), live = got.at(-1);
    const last = bars.at(-1);
    if (!last || last.time < due) throw new Error('the candle isn\'t there yet');
    if (bars.length < 60) { this.state.seen[symbol] = due; this.say(`${symbol}: too new, not enough candles`, 'warn', { symbol }); return null; }
    const report = await this.run(bars, symbol), next = report.next;
    // For the filter and the log; read before the candle counts as done, so that a failed read is tried again.
    if (symbol === 'BTCUSDT') this.btc = { due, gap: gapOf(bars) };
    const facts = next.orders.some((o) => o.type === 'entry') || (this.c.join && next.lots.length) ? { ...factsOf(bars, f), btc: await this.bitcoin(due).then((g) => Number(g.toFixed(2)), (e) => { if (this.c.btc !== 'off') throw e; return null; }) } : null;
    this.state.seen[symbol] = due;
    // The price of now is the candle still forming: a price kept from an earlier trade would be old.
    if (live.time > due) this.prices.set(symbol, live.close); else if (!this.prices.has(symbol)) this.prices.set(symbol, last.close);
    const mine = () => this.state.positions.filter((p) => p.symbol === symbol);
    // What happened while the app was closed: a stop that was passed then counts at its price.
    for (const p of mine()) {
      for (const b of bars) {
        if (b.time * 1000 < p.checked) continue;
        const long = p.side === 'long', { stop, target, why } = levelsOf(p, this.c.safety, this.c.target);
        if (this.broker.remote) { /* Binance's own stop was there: bot-demo.js finds out */ } else if (long ? b.low <= stop : b.high >= stop) { await this.close(p, long ? Math.min(stop, b.open) : Math.max(stop, b.open), why); break; } else if (target != null && (long ? b.high >= target : b.low <= target)) { await this.close(p, target, 'Take profit'); break; }
        p.best = long ? Math.max(p.best, b.high) : Math.min(p.best, b.low);
        p.worst = long ? Math.min(p.worst ?? p.price, b.low) : Math.max(p.worst ?? p.price, b.high);
      }
      p.checked = (due + f) * 1000;
      p.exits = p.rev ? [] : next.exits; // the strategy's own stops are on the other side of a reversed trade
    }
    const price = this.prices.get(symbol), entries = next.orders.filter((o) => o.type === 'entry'), closes = next.orders.filter((o) => o.type === 'close');
    for (const p of mine()) {
      const said = closes.find((o) => o.id == null || o.id === p.id);
      if (said) await this.close(p, price, said.reason && said.reason !== 'Close' ? said.reason : 'Signal');
      else if (entries.some((o) => o.dir !== signalOf(p))) await this.close(p, price, 'Reverse');
      else if (!next.lots.some((l) => l.id === p.id && l.side === signalOf(p)) && !entries.some((o) => o.id === p.id)) await this.close(p, price, 'Strategy is out');
      else if (this.c.idle > 0) {
        const x = idleOf(p, bars, f);
        if (x && x.best >= this.c.idleAt && x.days >= this.c.idle && this.move(p, price) > 0) await this.close(p, price, 'Sideways');
      }
    }
    const late = this.now() / 1000 - (due + f) > f * LATE;
    const more = entries.length || closes.length ? null : addTo(mine(), price, this.c);
    if (more) await this.open(symbol, more.id, 'long', price, next.exits, 1, more.facts, false, mine().length);
    for (const o of entries) {
      if (mine().some((p) => p.id === o.id) || next.lots.some((l) => l.id === o.id && l.side === o.dir)) continue; // in already
      if (late && !this.c.join) { this.say(`${symbol}: ${o.dir} signal missed, the app wasn't running when it came`, 'warn', { symbol, side: o.dir, price, skipped: 'late', facts }); continue; }
      await this.enter({ symbol, id: o.id, side: o.dir, price, exits: next.exits, share: o.qty > 0 && report.equity?.at?.(-1) > 0 ? Math.min(1, (o.qty * last.close) / report.equity.at(-1)) : 1, facts, due });
    }
    if (this.c.join && !entries.length && !closes.length) for (const l of next.lots) {
      if (mine().some((p) => p.id === l.id) || l.time * 1000 <= (this.state.left[symbol] ?? 0)) continue;
      await this.enter({ symbol, id: l.id, side: l.side, price, exits: next.exits, share: 1, facts, due, joined: true });
    }
    return { signals: entries.map((o) => o.dir), side: next.lots.at(-1)?.side ?? null, since: next.lots.at(-1)?.time ?? null };
  }

  /** A signal strongly against Bitcoin's trend, by the filter chosen. */
  against(side, facts) { return !!facts && this.c.btc !== 'off' && (side === 'long' ? facts.btc : -facts.btc) < -BTC_FILTER[this.c.btc]; }

  /** Opens at once, or, with the order "month", waits until every coin is read. The queue is kept with the state: closing the app doesn't lose it. */
  async enter(x) {
    if (this.c.order !== 'month') { await this.open(x.symbol, x.id, x.side, x.price, x.exits, x.share, x.facts, x.joined); return; }
    (this.state.queue ||= []).push({ ...x, at: this.now() });
  }

  /** The waiting signals, best place first. A coin that can't be read holds them up for a few minutes at most. */
  async openQueue() {
    const s = this.state, q = s.queue, late = this.frame * LATE;
    if (!q?.length || (this.waiting().length && this.now() - q[0].at < Math.min(600, late / 2) * 1000)) return;
    const at = new Map(this.coins.map((c, i) => [c, i])), place = (x) => (this.against(x.side, x.facts) ? 1 : placeOf(x.side, x.facts?.ch30d)), order = [...q].sort((a, b) => place(a) - place(b) || (at.get(a.symbol) ?? 1e9) - (at.get(b.symbol) ?? 1e9));
    for (const x of order) {
      const mine = s.positions.filter((p) => p.symbol === x.symbol);
      if (mine.some((p) => p.id === x.id)) { s.queue = s.queue.filter((y) => y !== x); continue; }
      if (!x.joined && !this.c.join && this.now() / 1000 - (x.due + this.frame) > late * 1.5) { s.queue = s.queue.filter((y) => y !== x); this.say(`${x.symbol}: ${x.side} signal missed, the app wasn't running when it came`, 'warn', { symbol: x.symbol, side: x.side, price: x.price, skipped: 'late', facts: x.facts }); continue; }
      // Minutes may have passed since the coin was read: the price of now, if there is a place for it.
      if (mine.length || new Set(s.positions.map((p) => p.symbol)).size < this.c.max) {
        const live = await this.candles(x.symbol).then((l) => l.at(-1)?.close, () => null);
        if (!(live > 0)) continue; // stays in the queue: tried again in a few seconds
        this.prices.set(x.symbol, live);
        x.price = live;
      }
      s.queue = s.queue.filter((y) => y !== x);
      await this.open(x.symbol, x.id, x.side, x.price, x.exits, x.share, x.facts, x.joined);
    }
  }

  async open(symbol, id, side, price, exits, share = 1, facts = null, joined = false, added = 0) {
    const s = this.state, c = this.c, coins = new Set(s.positions.map((p) => p.symbol)), name = added ? `${symbol}: entry ${added + 1}` : `${symbol}: ${side} signal`;
    const skip = (why, code) => this.say(`${name} skipped, ${why}`, 'warn', { symbol, side, price, skipped: code, facts });
    const against = !added && this.against(side, facts), rev = against && c.btc === 'reverse', trend = against ? `${facts.btc > 0 ? '+' : ''}${facts.btc.toFixed(1)}%` : '';
    if (rev) { side = other(side); exits = []; }
    if (side === 'short' && !c.shorts) { this.note(`${name} skipped, shorts are off`, 'warn', { symbol, side, price, skipped: 'shorts off', facts }); return; }
    if (against && !rev) { skip(`against Bitcoin's trend (${trend})`, 'bitcoin'); return; }
    if (s.halted) { skip('the total loss limit was reached', 'total limit'); return; }
    if (this.newDay().stopped) { skip('today\'s loss limit was reached', 'day limit'); return; }
    if (!coins.has(symbol) && coins.size >= c.max) { skip(`${c.max} positions are open already`, 'max open'); return; }
    const notional = this.equity * (c.size / 100) * c.leverage * share, room = this.equity * c.leverage - s.positions.reduce((a, p) => a + p.qty * p.price, 0);
    if (!(notional > 0) || room < notional * 0.5) { skip('not enough balance left', 'balance'); return; }
    const key = `${s.tag || 'b'}n${++s.seq}`;
    let r;
    try { r = await this.broker.open({ key, symbol, side, notional: Math.min(notional, room), price, leverage: c.leverage, safety: c.safety, have: s.positions.filter((p) => p.symbol === symbol).reduce((a, p) => a + (p.side === 'long' ? p.qty : -p.qty), 0) }); } catch (e) { this.say(`${name} not filled: ${e.message}`, 'bad', { symbol, side, price, skipped: 'error', facts }); return; }
    s.balance -= r.fee;
    const t = this.now(), p = { key, symbol, id, side, qty: r.qty, price: r.price, fee: r.fee, t, checked: t, best: r.price, worst: r.price, last: price, signal: price, by: c.strategy, tf: c.tf, lev: c.leverage, facts, exits, ...(added ? { added } : {}), ...(rev ? { rev } : {}), ...(r.stop ? { stop: r.stop, ok: t } : {}) };
    s.positions.push(p);
    this.say(`${added ? `Added entry ${added + 1} to` : joined ? 'Joined' : 'Opened'} ${side} ${symbol} at ${Number(r.price.toPrecision(6))}${rev ? `, reversed: the ${other(side)} signal is against Bitcoin's trend (${trend})` : ''}`, 'open', { symbol, side, price: r.price, usdt: r.price * r.qty, equity: this.equity, joined, facts, ...(rev ? { rev } : {}) });
    this.onEvent({ kind: 'open', p, joined });
  }

  async close(p, price, reason) {
    if (this.busy.has(p.key) || !this.state.positions.includes(p)) return;
    this.busy.add(p.key);
    try {
      this.settle(p, await this.broker.close(p, price), price, reason);
    } catch (e) {
      if (e.code === 'gone') return; // closed at Binance: its price is looked up there
      if (!p.leaving) this.say(`${p.symbol} could not be closed, trying again: ${e.message}`, 'bad', { symbol: p.symbol, side: p.side });
      p.leaving = reason; // the signal comes only once: price() keeps trying
    } finally { this.busy.delete(p.key); }
  }

  /** Sells a part of a winner; the rest runs on. Its stop order at Binance is made smaller by the next comparison (bot-demo.js). */
  async takePart(p, price) {
    if (this.busy.has(p.key) || !this.state.positions.includes(p) || this.now() < (p.partWait || 0)) return;
    this.busy.add(p.key);
    const qty = p.qty * this.c.part / 100, level = this.c.partAt * ((p.parts || 0) + 1);
    try {
      const r = await this.broker.close({ ...p, qty, stop: undefined }, price);
      p.parts = (p.parts || 0) + 1;
      p.partTries = 0;
      this.settle(p, { ...r, qty: r.qty > 0 ? r.qty : qty }, price, `Part at +${level}%`);
    } catch (e) {
      p.partTries = (p.partTries || 0) + 1;
      p.partWait = this.now() + 15000;
      // No clear answer: it may have been sold, so never a second order. The comparison books what is missing.
      const over = e.code === 'unknown' || e.code === 'gone' || p.partTries >= 3;
      if (over) { p.parts = (p.parts || 0) + 1; p.partTries = 0; }
      if (e.code !== 'gone' && (over || p.partTries === 1)) this.say(`${p.symbol}: a part could not be sold, ${over ? 'the position runs on' : 'trying again'}: ${e.message}`, 'warn', { symbol: p.symbol, side: p.side });
    } finally { this.busy.delete(p.key); }
  }

  /** Books a closed position: r = { price, fee, qty? }; a smaller qty books that part and keeps the rest. */
  settle(p, r, price, reason) {
    let of = 0;
    if (r.qty > 0 && r.qty < p.qty * 0.999) {
      const share = r.qty / p.qty, part = { ...p, qty: r.qty, fee: p.fee * share, fund: (p.fund || 0) * share };
      p.qty -= r.qty; p.fee -= part.fee; if (p.fund) p.fund -= part.fund;
      of = Math.round(share * 100);
      this.state.positions.push(part);
      p = part;
    }
    const long = p.side === 'long', s = this.state, gross = this.profit(p, r.price), pnl = gross - r.fee - p.fee + (p.fund || 0); // funding is in the balance already
    s.balance += gross - r.fee;
    s.positions.splice(s.positions.indexOf(p), 1);
    s.left[p.symbol] = this.now();
    const tr = { key: p.key, symbol: p.symbol, side: p.side, qty: p.qty, in: p.price, out: r.price, t0: p.t, t1: this.now(), pnl, pct: (pnl / (p.price * p.qty)) * 100, ...(p.rev ? { rev: true } : {}), fees: p.fee + r.fee, why: reason, by: p.by, tf: p.tf, lev: p.lev, signal: p.signal, ...(p.fund ? { fund: p.fund } : {}), facts: p.facts ?? null,
      up: this.move(p, long ? Math.max(p.best, price) : Math.min(p.best, price)), down: this.move(p, long ? Math.min(p.worst ?? p.price, price) : Math.max(p.worst ?? p.price, price)) }; // the furthest it was in profit and in loss, %
    s.trades.push(tr);
    if (s.trades.length > MAX_TRADES) s.trades.shift();
    this.say(`Closed ${of ? `${of}% of ` : ''}${p.side} ${p.symbol} at ${Number(r.price.toPrecision(6))} (${reason})`, pnl >= 0 ? 'good' : 'bad', { symbol: p.symbol, side: p.side, price: r.price, pnl, pct: tr.pct, why: reason, equity: this.equity });
    this.onEvent({ kind: 'close', tr });
  }

  move(p, price) { return (p.side === 'long' ? price / p.price - 1 : 1 - price / p.price) * 100; }

  reached(p, price) { const at = nextPart(p, this.c); return at != null && (p.side === 'long' ? price >= at : price <= at); }

  /** A live price: stops, targets and the day's limit. */
  async price(symbol, price) {
    if (!(price > 0)) return;
    this.prices.set(symbol, price);
    for (const p of this.state.positions.filter((x) => x.symbol === symbol)) {
      const long = p.side === 'long', { stop, target, why } = levelsOf(p, this.c.safety, this.c.target); // before this price moves a trailing stop
      p.last = price;
      p.checked = Math.max(p.checked, this.now());
      if (p.leaving) await this.close(p, price, p.leaving);
      else if (!this.broker.remote && (long ? price <= stop : price >= stop)) await this.close(p, price, why);
      else if (target != null && (long ? price >= target : price <= target)) await this.close(p, target, 'Take profit');
      else if (this.reached(p, price)) await this.takePart(p, price);
      else { p.best = long ? Math.max(p.best, price) : Math.min(p.best, price); p.worst = long ? Math.min(p.worst ?? p.price, price) : Math.max(p.worst ?? p.price, price); }
    }
    await this.limit();
  }

  /** Today on this computer's calendar: { key, equity at its start, stopped }. */
  newDay() {
    const d = new Date(this.now()), key = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
    if (this.state.day?.key !== key) this.state.day = { key, equity: this.equity, stopped: false };
    return this.state.day;
  }

  async limit() {
    const s = this.state, { floor } = this.c;
    if (s.halted) return;
    if (floor > 0 && this.equity <= floor) {
      s.halted = { t: this.now(), equity: this.equity, floor };
      s.queue = [];
      this.say(`The balance is down to ${this.equity.toFixed(2)} USDT, your total loss limit: everything is closed and the bot stops`, 'bad', { event: 'halt' });
      this.onEvent({ kind: 'halt' });
      await this.closeAll('Total loss limit');
      return;
    }
    const day = this.newDay();
    if (day.stopped || this.equity > day.equity * (1 - this.c.dayLoss / 100)) return;
    day.stopped = true;
    this.say(`Down ${this.c.dayLoss}% today: everything is closed, nothing new until tomorrow`, 'bad');
    this.onEvent({ kind: 'limit' });
    await this.closeAll('Daily loss limit');
  }

  async closeAll(reason = 'Closed by hand') { for (const p of [...this.state.positions]) await this.close(p, this.prices.get(p.symbol) ?? p.last, reason); }

  /** What was put in: the starting balance and what was added since. */
  get paidIn() { return this.c.balance + addedTo(this.state); }

  /** More money for the bot. btc: Bitcoin's price now, for the comparison with holding it. */
  addFunds(v, btc = null) {
    const s = this.state, t = this.now();
    s.balance += v;
    if (s.day) s.day.equity += v; // no profit of today
    (s.deposits ||= []).push({ t, v, btc });
    s.points.push([t, Math.round(this.equity * 100) / 100]);
    this.say(`Added ${v} USDT`, 'info', { event: 'funds', usdt: v, equity: this.equity });
  }

  /** Called every few seconds while running: when the bot was awake, as [from, to]. A PC asleep leaves a gap. */
  alive() {
    const t = this.now(), runs = (this.state.runs ||= []), l = runs.at(-1);
    if (l && t - l[1] < 180000) l[1] = t; else runs.push([t, t]);
    if (runs.length > MAX_RUNS) runs.shift();
  }

  /** Share of the time since it first ran that it was awake, 0 to 1; null before 1 hour. */
  uptime(to = this.now()) {
    const runs = this.state.runs || [];
    return runs.length && to - runs[0][0] > 3600000 ? Math.min(1, runs.reduce((s, r) => s + r[1] - r[0], 0) / (to - runs[0][0])) : null;
  }

  /** For the balance line: a point at most every quarter of an hour. */
  mark() {
    const pts = this.state.points, t = this.now();
    if (pts.length && t - pts.at(-1)[0] < 900000) return;
    pts.push([t, Math.round(this.equity * 100) / 100]);
    if (pts.length > MAX_POINTS) this.state.points = pts.filter((_, i) => i % 2 === 0 || i > pts.length - 200);
  }
}

/** The money added after the start, up to a time. */
export const addedTo = (s, t = Infinity) => (s.deposits || []).reduce((a, d) => a + (d.t <= t ? d.v : 0), 0);

/** The figures of what the bot did: { trades, wins, winRate, net, factor, best, worst, drawdown (%) }. */
export function statsOf(s, equity) {
  // Parts sold earlier belong to one trade.
  const one = new Map(); s.trades.forEach((x, i) => { const k = x.key ?? i, o = one.get(k); one.set(k, o ? { ...x, pnl: o.pnl + x.pnl, pct: (o.pct * o.usdt + x.pct * x.qty * x.in) / (o.usdt + x.qty * x.in), usdt: o.usdt + x.qty * x.in } : { ...x, usdt: x.qty * x.in }); });
  const l = [...one.values()], wins = l.filter((x) => x.pnl > 0), sum = (a) => a.reduce((x, y) => x + y.pnl, 0), lost = -sum(l.filter((x) => x.pnl <= 0));
  let top = s.config.balance, dd = 0, had = 0;
  for (const [t, v] of [...s.points, [Infinity, equity]]) { const put = addedTo(s, t); top = Math.max(top + put - had, v); had = put; dd = Math.max(dd, 1 - v / top); }
  return { trades: l.length, winRate: l.length ? (wins.length / l.length) * 100 : null, net: sum(l), factor: lost > 0 ? sum(wins) / lost : null,
    best: l.length ? Math.max(...l.map((x) => x.pct)) : null, worst: l.length ? Math.min(...l.map((x) => x.pct)) : null, drawdown: dd * 100 };
}
