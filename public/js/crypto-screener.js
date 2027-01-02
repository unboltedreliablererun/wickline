// The Screener's "Crypto" tab: every USDT/USDC perpetual, or every USDT/USDC spot pair, of one
// exchange (Binance, Bybit or OKX), read straight from its public API, so it also works on the static website without a server.
//
//  1. One or two requests give every contract's price, 24h change, volume and (mostly) funding; again every 20 s, or as often as picked.
//  2. The hourly candles of the most traded contracts then load a few at a time, for the 1h/4h/7d
//     changes, RSI, trend and relative volume. They're kept for 10 minutes.
//
// With alerts on (screener-alerts.js) both go on while the Screener is closed or the app is minimised.

import { binanceGet, futuresExchangeInfo } from './datafeed.js';
import { bybitGet, okxGet } from './crypto-exchanges.js';
import { esc, fixed, copyText } from './util.js';
import { t, locale } from './i18n.js';
import { later, cancel } from './background-timer.js';
import { ScreenerAlerts } from './screener-alerts.js';
import { momentOf } from './event-moves.js';
import { logged, activeEvent, eventIdeas, eventOptions, eventTag, sinceText } from './screener-events.js';

const HOUR = 3600000;
const POLL_MS = 20000;
const CANDLES_MS = 600000;   // candles older than this are read again
const DETAIL_MAX = 250;      // contracts whose candles are read, most traded first
const CANDLES = 240;         // hourly bars each: 10 days
const EVENT_MOVE = 10;       // % since an event of the event log that earns a coin its tag
const PERP_QUOTES = ['USDT', 'USDC'];

const num = (v) => { const x = v === '' || v == null ? NaN : Number(v); return Number.isFinite(x) ? x : null; };
const change = (p, from) => (p != null && from > 0 ? (p / from - 1) * 100 : null);

// --- exchanges ------------------------------------------------------------------------------
// list(): [{ s (the app's symbol), id, base, quote, p, c, v (24h turnover, $), fund (%), next, oi ($), cat }]
// candles(id): [{ t, h, l, c, v ($) }] oldest first. gap: ms between requests, within the exchange's limit.
export const EXCHANGES = {
  BINANCEF: {
    name: 'Binance', gap: 70,
    async list() {
      const [info, tick, prem] = await Promise.all([futuresExchangeInfo(), binanceGet('BINANCEF', '/fapi/v1/ticker/24hr'),
        binanceGet('BINANCEF', '/fapi/v1/premiumIndex').catch(() => [])]);
      const stats = new Map(tick.map((r) => [r.symbol, r])), funding = new Map(prem.map((r) => [r.symbol, r]));
      return info.symbols.filter((x) => x.contractType === 'PERPETUAL' && x.status === 'TRADING' && PERP_QUOTES.includes(x.quoteAsset) && stats.has(x.symbol)).map((x) => {
        const r = stats.get(x.symbol), f = funding.get(x.symbol);
        return { s: `BINANCEF:${x.symbol}`, id: x.symbol, base: x.baseAsset, quote: x.quoteAsset, p: num(r.lastPrice), c: num(r.priceChangePercent), v: num(r.quoteVolume),
          fund: num(f?.lastFundingRate) == null ? null : Number(f.lastFundingRate) * 100, next: num(f?.nextFundingTime), oi: null, cat: x.underlyingSubType?.[0] || '' };
      });
    },
    candles: async (id) => (await binanceGet('BINANCEF', `/fapi/v1/klines?symbol=${encodeURIComponent(id)}&interval=1h&limit=${CANDLES}`))
      .map((k) => ({ t: +k[0], h: +k[2], l: +k[3], c: +k[4], v: +k[7] })),
    /** Binance gives open interest one contract at a time (in coins). */
    oi: async (id) => num((await binanceGet('BINANCEF', `/fapi/v1/openInterest?symbol=${encodeURIComponent(id)}`)).openInterest),
  },
  BYBITF: {
    name: 'Bybit', gap: 60,
    async list() {
      const body = await bybitGet('BYBITF', '/v5/market/tickers?category=linear');
      return (body.result?.list || []).map((r) => {
        // "BTCUSDT", and "BTCPERP" for the USDC contract; dated futures ("BTCUSDT-26DEC26") are left out.
        const m = /^(\w+?)(USDT|PERP)$/.exec(r.symbol);
        if (!m) return null;
        const p = num(r.lastPrice), pcnt = num(r.price24hPcnt), fund = num(r.fundingRate);
        return { s: `BYBITF:${r.symbol}`, id: r.symbol, base: m[1], quote: m[2] === 'PERP' ? 'USDC' : 'USDT', p, c: pcnt == null ? null : pcnt * 100, v: num(r.turnover24h),
          fund: fund == null ? null : fund * 100, next: num(r.nextFundingTime), oi: num(r.openInterestValue), cat: '' };
      }).filter(Boolean);
    },
    candles: async (id) => ((await bybitGet('BYBITF', `/v5/market/kline?category=linear&symbol=${encodeURIComponent(id)}&interval=60&limit=${CANDLES}`)).result?.list || [])
      .map((k) => ({ t: +k[0], h: +k[2], l: +k[3], c: +k[4], v: +k[6] })).reverse(),
  },
  OKXF: {
    name: 'OKX', gap: 120,
    async list() {
      const [tick, oi] = await Promise.all([okxGet('OKXF', '/api/v5/market/tickers?instType=SWAP'),
        okxGet('OKXF', '/api/v5/public/open-interest?instType=SWAP').catch(() => ({ data: [] }))]);
      const open = new Map((oi.data || []).map((r) => [r.instId, r]));
      return (tick.data || []).map((r) => {
        const [base, quote, kind] = r.instId.split('-');
        if (kind !== 'SWAP' || !PERP_QUOTES.includes(quote)) return null;
        const p = num(r.last), o = open.get(r.instId), coins = num(o?.oiCcy);
        return { s: `OKXF:${base}-${quote}`, id: r.instId, base, quote, p, c: change(p, num(r.open24h)), v: (num(r.volCcy24h) || 0) * (p || 0),
          fund: null, next: null, oi: num(o?.oiUsd) ?? (coins == null || p == null ? null : coins * p), cat: '' };
      }).filter(Boolean);
    },
    candles: async (id) => ((await okxGet('OKXF', `/api/v5/market/candles?instId=${encodeURIComponent(id)}&bar=1H&limit=${CANDLES}`)).data || [])
      .map((k) => ({ t: +k[0], h: +k[2], l: +k[3], c: +k[4], v: +k[7] })).reverse(),
    /** OKX gives funding one contract at a time. */
    funding: async (id) => { const r = (await okxGet('OKXF', `/api/v5/public/funding-rate?instId=${encodeURIComponent(id)}`)).data?.[0]; return { fund: num(r?.fundingRate) == null ? null : Number(r.fundingRate) * 100, next: num(r?.fundingTime) }; },
  },
};

// The same for spot pairs, which have no funding or open interest.
const spotRow = (src, id, base, quote, p, c, v) => ({ s: `${src}:${id}`, id, base, quote, p, c, v, fund: null, next: null, oi: null, cat: '' });
const byQuote = (id) => { const quote = PERP_QUOTES.find((q) => id.endsWith(q) && id.length > q.length); return quote ? [id.slice(0, -quote.length), quote] : null; };
export const SPOT_EXCHANGES = {
  BINANCE: {
    name: 'Binance', gap: 60,
    async list() {
      // MINI leaves out what isn't shown here: the list has thousands of pairs.
      return (await binanceGet('BINANCE', '/api/v3/ticker/24hr?type=MINI')).map((r) => {
        const pair = byQuote(r.symbol), p = num(r.lastPrice), v = num(r.quoteVolume);
        return pair && v > 0 ? spotRow('BINANCE', r.symbol, ...pair, p, change(p, num(r.openPrice)), v) : null; // no trades in a day: delisted
      }).filter(Boolean);
    },
    candles: async (id) => (await binanceGet('BINANCE', `/api/v3/klines?symbol=${encodeURIComponent(id)}&interval=1h&limit=${CANDLES}`))
      .map((k) => ({ t: +k[0], h: +k[2], l: +k[3], c: +k[4], v: +k[7] })),
  },
  BYBIT: {
    name: 'Bybit', gap: 60,
    async list() {
      return ((await bybitGet('BYBIT', '/v5/market/tickers?category=spot')).result?.list || []).map((r) => {
        const pair = byQuote(r.symbol), pcnt = num(r.price24hPcnt);
        return pair ? spotRow('BYBIT', r.symbol, ...pair, num(r.lastPrice), pcnt == null ? null : pcnt * 100, num(r.turnover24h)) : null;
      }).filter(Boolean);
    },
    candles: async (id) => ((await bybitGet('BYBIT', `/v5/market/kline?category=spot&symbol=${encodeURIComponent(id)}&interval=60&limit=${CANDLES}`)).result?.list || [])
      .map((k) => ({ t: +k[0], h: +k[2], l: +k[3], c: +k[4], v: +k[6] })).reverse(),
  },
  OKX: {
    name: 'OKX', gap: 120,
    async list() {
      return ((await okxGet('OKX', '/api/v5/market/tickers?instType=SPOT')).data || []).map((r) => {
        const [base, quote] = r.instId.split('-'), p = num(r.last);
        return PERP_QUOTES.includes(quote) ? spotRow('OKX', r.instId, base, quote, p, change(p, num(r.open24h)), num(r.volCcy24h)) : null; // spot turnover is in the quote currency
      }).filter(Boolean);
    },
    candles: async (id) => ((await okxGet('OKX', `/api/v5/market/candles?instId=${encodeURIComponent(id)}&bar=1H&limit=${CANDLES}`)).data || [])
      .map((k) => ({ t: +k[0], h: +k[2], l: +k[3], c: +k[4], v: +k[7] })).reverse(),
  },
};
/** The 25 hourly candles around an event, from the one that closed at `at` (ms) on: [{ t, c }], oldest first. */
const AROUND = {
  BINANCEF: async (id, at) => (await binanceGet('BINANCEF', `/fapi/v1/klines?symbol=${encodeURIComponent(id)}&interval=1h&startTime=${at - HOUR}&limit=25`)).map((k) => ({ t: +k[0], c: +k[4] })),
  BINANCE: async (id, at) => (await binanceGet('BINANCE', `/api/v3/klines?symbol=${encodeURIComponent(id)}&interval=1h&startTime=${at - HOUR}&limit=25`)).map((k) => ({ t: +k[0], c: +k[4] })),
  ...Object.fromEntries([['BYBITF', 'linear'], ['BYBIT', 'spot']].map(([src, cat]) => [src, async (id, at) => ((await bybitGet(src, `/v5/market/kline?category=${cat}&symbol=${encodeURIComponent(id)}&interval=60&start=${at - HOUR}&end=${at + 23 * HOUR}&limit=25`)).result?.list || []).map((k) => ({ t: +k[0], c: +k[4] })).reverse()])),
  ...Object.fromEntries(['OKXF', 'OKX'].map((src) => [src, async (id, at) => ((await okxGet(src, `/api/v5/market/history-candles?instId=${encodeURIComponent(id)}&bar=1H&after=${at + 24 * HOUR}&limit=25`)).data || []).map((k) => ({ t: +k[0], c: +k[4] })).reverse()])),
};
/** [the price at the event, the price a day later or null while that day isn't over], or null for a coin that wasn't there yet. */
export function aroundEvent(bars, at) {
  const i = bars.findIndex((b) => b.t === at - HOUR);
  return i < 0 || !(bars[i].c > 0) ? null : [bars[i].c, bars.find((b) => b.t === at + 23 * HOUR && b.t + HOUR <= Date.now())?.c ?? null];
}

const MARKETS = {
  futures: { label: 'Futures', exchanges: EXCHANGES, key: 'src', poll: POLL_MS },
  spot: { label: 'Spot', exchanges: SPOT_EXCHANGES, key: 'spotSrc', poll: 30000 }, // its list is a much larger download
};

// --- metrics --------------------------------------------------------------------------------

function emaLast(a, len) {
  if (a.length < len) return null;
  let e = a.slice(0, len).reduce((x, y) => x + y, 0) / len;
  for (let i = len; i < a.length; i++) e += (a[i] - e) * (2 / (len + 1));
  return e;
}
function rsiLast(a, len = 14) {
  if (a.length <= len) return null;
  let up = 0, down = 0;
  for (let i = 1; i < a.length; i++) {
    const d = a[i] - a[i - 1], u = Math.max(d, 0), w = Math.max(-d, 0);
    if (i <= len) { up += u / len; down += w / len; } else { up = (up * (len - 1) + u) / len; down = (down * (len - 1) + w) / len; }
  }
  return down === 0 ? (up === 0 ? 50 : 100) : 100 - 100 / (1 + up / down);
}

/** What the hourly candles say at price p: { h1, h4, d7, rsi, e50, e200, rv, hi7, lo7, sig }. */
export function futuresMetrics(bars, p, now = Date.now()) {
  const none = { h1: null, h4: null, d7: null, rsi: null, e50: null, e200: null, rv: null, hi7: null, lo7: null, sig: [] };
  if (!bars?.length || p == null) return none;
  const closes = bars.map((b) => b.c), n = closes.length;
  closes[n - 1] = p; // the candles may be minutes old, the price isn't
  // The price k hours ago lies between two hourly closes: read off by how far this hour has gone.
  const part = Math.max(0, Math.min(1, (now - bars[n - 1].t) / HOUR));
  const ago = (k) => (n - 2 - k >= 0 ? closes[n - 2 - k] * (1 - part) + closes[n - 1 - k] * part : null);
  const e50 = emaLast(closes, 50), e200 = emaLast(closes, 200), rsi = rsiLast(closes);
  // Volume: the last 24 hours against the average 24 hours of the days before.
  const vols = bars.map((b) => b.v), day = vols.slice(-24).reduce((x, y) => x + y, 0), before = vols.slice(0, -24);
  const usual = before.length >= 48 ? (before.reduce((x, y) => x + y, 0) / before.length) * 24 : 0;
  const rv = usual > 0 ? day / usual : null;
  const week = bars.slice(-169, -1), full = week.length >= 168;
  const hi = full ? Math.max(...week.map((b) => b.h)) : null, lo = full ? Math.min(...week.map((b) => b.l)) : null;
  const sig = [];
  if (hi != null && p >= hi) sig.push('high');
  if (lo != null && p <= lo) sig.push('low');
  if (e50 != null && e200 != null) { if (p > e50 && e50 > e200) sig.push('uptrend'); else if (p < e50 && e50 < e200) sig.push('downtrend'); }
  if (rsi != null && rsi >= 70) sig.push('overbought');
  if (rsi != null && rsi <= 30) sig.push('oversold');
  if (rv != null && rv >= 2) sig.push('volume');
  return { h1: change(p, ago(1)), h4: change(p, ago(4)), d7: change(p, ago(168)), rsi, e50: change(p, e50), e200: change(p, e200), rv, hi7: change(p, hi), lo7: change(p, lo), sig };
}

const has = (r, id) => r.sig.includes(id);
/** Ready-made screens. sort: [column, direction] (-1 = largest first). */
export const FUTURES_IDEAS = [
  { id: 'active', label: 'Most traded', hint: 'Largest 24-hour volume', filter: () => true, sort: ['v', -1] },
  { id: 'gainers', label: t('sc.idea.gainers'), hint: 'Up the most in 24 hours', filter: (r) => r.c > 0, sort: ['c', -1] },
  { id: 'losers', label: t('sc.idea.losers'), hint: 'Down the most in 24 hours', filter: (r) => r.c < 0, sort: ['c', 1] },
  { id: 'movers', label: 'Moving now', hint: 'Up or down 1% or more in the last hour', filter: (r) => Math.abs(r.h1 ?? 0) >= 1, sort: ['h1Abs', -1] },
  { id: 'unusual', label: t('sc.idea.unusual'), hint: '24-hour volume at least twice the usual', filter: (r) => r.rv >= 2, sort: ['rv', -1] },
  { id: 'highs', label: '7-day highs', hint: 'Price above every high of the last 7 days', filter: (r) => has(r, 'high'), sort: ['c', -1] },
  { id: 'lows', label: '7-day lows', hint: 'Price below every low of the last 7 days', filter: (r) => has(r, 'low'), sort: ['c', 1] },
  { id: 'uptrend', label: t('sc.idea.uptrend'), hint: 'Price above its 50-hour average, and that above the 200-hour one', filter: (r) => has(r, 'uptrend'), sort: ['d7', -1] },
  { id: 'downtrend', label: t('sc.idea.downtrend'), hint: 'Price below its 50-hour average, and that below the 200-hour one', filter: (r) => has(r, 'downtrend'), sort: ['d7', 1] },
  { id: 'oversold', label: t('sc.idea.oversold'), hint: 'RSI (14, hourly) at 30 or less', filter: (r) => has(r, 'oversold'), sort: ['rsi', 1] },
  { id: 'overbought', label: t('sc.idea.overbought'), hint: 'RSI (14, hourly) at 70 or more', filter: (r) => has(r, 'overbought'), sort: ['rsi', -1] },
  ...eventIdeas(EVENT_MOVE),
  { id: 'fundhigh', futures: true, label: 'High funding', hint: 'Longs pay shorts 0.02% or more per funding period', filter: (r) => r.fund >= 0.02, sort: ['fund', -1] },
  { id: 'fundneg', futures: true, label: 'Negative funding', hint: 'Shorts pay longs', filter: (r) => r.fund != null && r.fund < 0, sort: ['fund', 1] },
];
const ideaOf = (id) => FUTURES_IDEAS.find((x) => x.id === id) || FUTURES_IDEAS[0];

/** Rows that pass an idea and the filters, sorted; missing values last. */
export function screenFutures(rows, { idea = 'active', vol = 0, quote = '', cat = '' } = {}, sort = null) {
  const def = ideaOf(idea), [key, dir] = sort || def.sort;
  const val = (r) => (key === 'h1Abs' ? (r.h1 == null ? null : Math.abs(r.h1)) : key === 'sig' ? r.sig.length : key === 's' ? r.base : r[key]);
  return rows.filter((r) => (r.v || 0) >= vol && (!quote || r.quote === quote) && (!cat || r.cat === cat) && def.filter(r)).sort((a, b) => {
    const x = val(a), y = val(b);
    if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1;
    return typeof x === 'string' ? dir * x.localeCompare(y) : dir * (x - y);
  });
}

// --- panel ------------------------------------------------------------------------------------

const VOLS = [[0, t('sc.anyVolume')], [1e6, '≥ $1M / 24h'], [1e7, '≥ $10M / 24h'], [5e7, '≥ $50M / 24h'], [2e8, '≥ $200M / 24h']];
const COLUMNS = [['s', t('common.symbol')], ['p', t('common.price')], ['c', '24h %'], ['h1', '1h %'], ['h4', '4h %'], ['d7', '7d %'], ['v', '24h volume'], ['rv', t('sc.col.relVol')],
  ['oi', 'Open interest'], ['fund', 'Funding'], ['rsi', 'RSI 1h'], ['e50', 'vs EMA 50'], ['sig', t('sc.col.signals')]];
const TAGS = { high: ['7d high', 'up'], low: ['7d low', 'down'], uptrend: [t('sc.tag.uptrend'), 'up'], downtrend: [t('sc.tag.downtrend'), 'down'],
  overbought: [t('sc.idea.overbought'), 'info'], oversold: [t('sc.idea.oversold'), 'info'], volume: ['Volume', 'info'] };
const pct = (v, d = 2) => (v == null ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${fixed(Math.abs(v), d)}%`);
const cls = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : '');
const money = (v) => (v == null ? '—' : `$${new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(v)}`);
const price = (v) => (v == null ? '—' : v.toLocaleString(locale, v >= 1 ? { minimumFractionDigits: 2, maximumFractionDigits: v >= 100 ? 2 : 4 } : { maximumSignificantDigits: 5 }));
const ROWS = 300;
const EVERY = [[10, '10 s'], [20, '20 s'], [30, '30 s'], [60, '1 min'], [120, '2 min'], [300, '5 min'], [900, '15 min']]; // seconds between refreshes
const POPOUT = new URLSearchParams(globalThis.location?.search || '').get('popout') === '1'; // a chart in its own window: the main one alerts
const within = (p, ms) => new Promise((yes, no) => { const h = later(() => no(new Error('No answer')), ms); p.then(yes, no).finally(() => cancel(h)); });

export class CryptoScreener {
  /** state: { market, src, spotSrc, idea, vol, quote, cat, every (s, 0: the market's own), alerts }, kept with the Screener's own by save(). onMarket: futures or spot was picked. */
  constructor({ body, onPick, getActiveSymbol, state, save, onMarket }) {
    Object.assign(this, { body, onPick, getActiveSymbol, save, onMarket });
    this.state = Object.assign(state, { market: 'futures', src: null, spotSrc: null, idea: 'active', vol: 1e7, quote: '', cat: '', every: 0, ...state });
    if (!EVERY.some(([v]) => v === this.state.every)) this.state.every = 0;
    if (!Object.hasOwn(MARKETS, this.state.market)) this.state.market = 'futures';
    for (const m of Object.values(MARKETS)) if (!Object.hasOwn(m.exchanges, this.state[m.key] ?? '')) this.state[m.key] = null;
    this.rows = [];
    this.around = new Map(); // event and app symbol → aroundEvent(), or { failed: time }
    this.candles = new Map(); // app symbol → { t, bars, oi, fund, next } (or { t, failed })
    this.sort = null;
    this.limit = ROWS;
    this.selected = -1;
    this.on = false;
    this.live = false; // refreshing: shown, or watched for alerts
    this.run = 0; // counts starts, stops and exchange changes: answers to an older one are dropped
    body.addEventListener('click', (e) => this.onClick(e));
    body.addEventListener('change', (e) => this.onChange(e));
    body.addEventListener('keydown', (e) => this.onKey(e));
    this.state.alerts = { ...(this.state.alerts || {}) };
    this.alerts = new ScreenerAlerts({ state: this.state.alerts, save, onPick, allowed: !POPOUT, onSwitch: () => this.watch() });
    if (this.alerts.on) later(() => this.watch(), 5000); // after the charts
  }

  /** Alerts were switched on, off or changed: the refreshing goes on or stops with them. */
  watch() {
    if (this.alerts.on && !this.live) this.go();
    else if (!this.alerts.on && !this.on) this.halt();
    else if (this.rows.length) { this.measure(); this.checkAlerts(); }
  }

  go() { this.live = true; this.load(++this.run); }

  halt() {
    this.live = false;
    this.run++;
    cancel(this.timer);
  }

  get market() { return MARKETS[this.state.market]; }
  get exchanges() { return this.market.exchanges; }
  get spot() { return this.state.market === 'spot'; }
  /** The exchange picked for this market (each market remembers its own), or null before the first answer. */
  get src() { return this.state[this.market.key]; }
  set src(v) { this.state[this.market.key] = v; }

  start() {
    this.on = true;
    if (!this.rows.length) this.message(`Loading crypto ${this.spot ? 'spot pairs' : 'futures'}…`, `Reading every USDT and USDC ${this.spot ? 'pair' : 'perpetual contract'}.`);
    else { this.renderShell(); this.render(); }
    // Already refreshing for the alerts: what's there is recent.
    if (!this.live || !this.rows.length || Date.now() - this.updated > this.poll) this.go();
  }

  stop() {
    this.on = false;
    clearTimeout(this.paint);
    this.paint = null;
    if (!this.alerts.on) this.halt();
  }

  get poll() { return this.state.every ? this.state.every * 1000 : this.market.poll; }

  message(title, text, more = '') {
    this.shell = false;
    this.body.innerHTML = `<div class="st-empty"><b>${esc(title)}</b><span>${esc(text)}</span>${more}</div>`;
  }

  async load(run) {
    cancel(this.timer);
    if (run !== this.run) return;
    if (!document.hidden || !this.rows.length || this.alerts.on) {
      // Until an exchange has been picked, the first one that answers is used: some networks block some of them.
      const order = this.src ? [this.src] : Object.keys(this.exchanges);
      let rows = null, error = null, src = null;
      for (src of order) {
        try { rows = await within(this.exchanges[src].list(), 15000); if (rows.length) break; rows = null; } catch (e) { error = e; }
        if (run !== this.run) return;
      }
      if (run !== this.run) return;
      if (rows) {
        const first = !this.rows.length;
        if (!this.src) { this.src = src; this.save(); }
        this.rows = rows;
        this.updated = Date.now();
        this.failed = null;
        if (first || !this.shell) this.renderShell();
        this.measure();
        this.checkAlerts();
        this.render();
        this.loadDetails(run);
      } else if (!this.rows.length) {
        const others = Object.keys(this.exchanges).filter((k) => k !== this.src);
        this.message(this.src ? `Can't reach ${this.exchanges[this.src].name}` : "Can't reach any of the exchanges",
          `${error?.message || 'No answer'}. Your internet provider or network may block it.`,
          `<span>${others.map((k) => `<button class="sc-stat link" data-src="${k}">Try ${this.exchanges[k].name}</button>`).join(' ')} ${this.marketSwitch()}</span>`);
      } else { this.failed = error; this.render(); }
    }
    this.timer = later(() => this.load(run), this.poll);
  }

  /** The contracts whose candles are wanted: what the filters let through, most traded first. */
  wanted() {
    return screenFutures(this.rows, { ...this.state, idea: 'active' }).slice(0, DETAIL_MAX);
  }

  async loadDetails(run) {
    if (this.busy === run) return;
    this.busy = run;
    const ex = this.exchanges[this.src];
    // Old, or from before the newest hourly candle began (the RSI needs that one).
    const stale = (r) => { const c = this.candles.get(r.s), now = Date.now(); return !c || now - c.t > (c.failed ? 120000 : CANDLES_MS) || (!c.failed && Math.floor(now / HOUR) !== Math.floor(c.t / HOUR)); };
    let slot = 0, misses = 0;
    const one = async () => {
      for (;;) {
        const r = run === this.run && misses < 5 ? this.wanted().find((x) => stale(x) && !this.asked.has(x.s)) : null;
        if (!r) return;
        this.asked.add(r.s);
        const at = Math.max(Date.now(), slot);
        slot = at + ex.gap;
        await new Promise((ok) => { later(ok, at - Date.now()); });
        if (run !== this.run) return;
        try {
          const [bars, oi, f] = await within(Promise.all([ex.candles(r.id), ex.oi?.(r.id).catch(() => null), ex.funding?.(r.id).catch(() => null)]), 15000);
          this.candles.set(r.s, { t: Date.now(), bars, oi, ...f });
          misses = 0;
        } catch (e) {
          misses = e.status === 429 || e.status === 418 ? 5 : misses + 1; // told to slow down: the next refresh goes on
          const old = this.candles.get(r.s);
          this.candles.set(r.s, old?.bars ? { ...old, t: Date.now() - CANDLES_MS + 120000 } : { t: Date.now(), failed: true });
        }
        if (run !== this.run) return;
        this.renderSoon();
      }
    };
    this.asked = new Set();
    await Promise.all(Array.from({ length: 5 }, one));
    if (this.busy === run) this.busy = null;
    if (run !== this.run) return;
    this.complete = this.wanted().every((r) => this.candles.has(r.s));
    this.measure();
    this.checkAlerts();
    this.render();
    this.loadEvent(run);
  }

  /** The event the moves count from, and when (ms, a full hour). */
  findEvent() {
    this.log = logged();
    this.event = activeEvent(this.log.items, this.state.since, this.state.idea);
    this.eventAt = this.event ? Math.floor((momentOf(this.event) * 1000) / HOUR) * HOUR : null;
  }

  aroundKey(r) { return `${this.eventAt}|${r.s}`; }

  /** The wanted coins' prices around the event, one request each, after their candles; kept while the app is open. */
  async loadEvent(run) {
    const ask = this.eventAt, src = this.src;
    if (!ask || this.eventBusy || run !== this.run) return;
    this.eventBusy = true;
    let misses = 0;
    try {
      for (const r of this.wanted()) {
        if (run !== this.run || ask !== this.eventAt || misses >= 5) break;
        const key = `${ask}|${r.s}`, old = this.around.get(key);
        // The price a day later comes once that day is over: asked for again then.
        if (old !== undefined && !(old?.failed < Date.now() - 120000) && !(old?.[1] === null && Date.now() > ask + 24 * HOUR)) continue;
        await new Promise((ok) => { later(ok, this.exchanges[src].gap * 2); });
        try { this.around.set(key, aroundEvent(await within(AROUND[src](r.id, ask), 15000), ask)); misses = 0; }
        catch (e) { this.around.set(key, { failed: Date.now() }); misses = e.status === 429 || e.status === 418 ? 5 : misses + 1; }
        this.renderSoon();
      }
    } finally { this.eventBusy = false; }
    if (ask !== this.eventAt && run === this.run) this.loadEvent(run);
  }

  renderSoon() { this.paint ||= setTimeout(() => { this.paint = null; this.render(); }, 1000); }

  /** Changing the exchange starts over with its contracts. */
  setSource(src) {
    if (!this.exchanges[src]) return;
    this.src = src;
    this.state.cat = '';
    this.reset();
  }

  /** Futures or spot: each with its own exchange; the other filters stay. */
  setMarket(market) {
    if (!Object.hasOwn(MARKETS, market) || market === this.state.market) return;
    this.state.market = market;
    this.state.cat = '';
    if (this.spot && ideaOf(this.state.idea).futures) this.state.idea = 'active';
    this.sort = null;
    this.limit = ROWS;
    this.reset();
    this.onMarket?.();
  }

  reset() {
    this.save();
    this.rows = [];
    this.selected = -1;
    this.complete = false;
    this.alerts.restart();
    this.stop();
    this.halt();
    this.start();
  }

  /** What the alerts watch: the coins the filters let through. */
  checkAlerts() {
    const st = this.state, more = [st.vol ? `${money(st.vol)}+ a day` : '', st.quote, st.cat].filter(Boolean);
    this.alerts.check(this.wanted(), !!this.complete, `${this.exchanges[this.src].name} ${this.market.label.toLowerCase()}${more.length ? `, ${more.join(', ')}` : ''}`);
  }

  onChange(e) {
    const k = e.target.dataset?.cf;
    if (!k) return;
    if (k === 'src') { this.setSource(e.target.value); return; }
    if (k === 'every') {
      this.state.every = Number(e.target.value) || 0;
      this.save();
      this.go();
      return;
    }
    if (k === 'since') {
      this.state.since = e.target.value;
      this.save();
      this.sort = e.target.value && e.target.value !== 'none' && !['evup', 'evdown'].includes(this.state.idea) ? ['se', -1] : null;
      this.render(true);
      this.loadEvent(this.run);
      return;
    }
    this.state[k] = k === 'vol' ? Number(e.target.value) || 0 : e.target.value;
    this.save();
    this.complete = false;
    this.alerts.restart(); // other coins: those already past a level aren't news
    this.selected = -1;
    this.limit = ROWS;
    this.render();
    if (this.rows.length) this.loadDetails(this.run);
  }

  marketSwitch() {
    return `<span class="nw-seg" role="group" aria-label="Market">${Object.entries(MARKETS).map(([k, m]) => `<button data-market="${k}" class="${k === this.state.market ? 'on' : ''}" aria-pressed="${k === this.state.market}">${m.label}</button>`).join('')}</span>`;
  }

  onClick(e) {
    const market = e.target.closest('[data-market]');
    if (market) { this.setMarket(market.dataset.market); return; }
    const src = e.target.closest('[data-src]');
    if (src) { this.setSource(src.dataset.src); return; }
    const idea = e.target.closest('[data-cidea]');
    if (idea) { this.state.idea = idea.dataset.cidea; this.sort = null; this.limit = ROWS; this.selected = -1; this.save(); this.render(true); this.loadEvent(this.run); return; }
    if (e.target.closest('[data-cmore]')) { this.limit = Infinity; this.render(); return; }
    const copy = e.target.closest('[data-ccopy]');
    if (copy) { this.copySymbols(copy); return; }
    const th = e.target.closest('[data-csort]');
    if (th) {
      const key = th.dataset.csort, cur = this.sort || ideaOf(this.state.idea).sort;
      this.sort = [key, cur[0] === key ? -cur[1] : key === 's' ? 1 : -1];
      this.selected = -1;
      this.render();
      return;
    }
    const row = e.target.closest('[data-crow]');
    if (row) this.pick(Number(row.dataset.crow));
  }

  async copySymbols(btn) {
    const list = this.all?.map((r) => r.s) || [];
    if (!list.length || !(await copyText(list.join('\n'), btn))) return;
    btn.textContent = t('sc.copied', { n: list.length.toLocaleString(locale) });
    setTimeout(() => { if (btn.isConnected) btn.textContent = t('sc.copy'); }, 1500);
  }

  onKey(e) {
    if (!e.target.closest('.sc-table-wrap') || !this.shown?.length || !['ArrowDown', 'ArrowUp'].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    this.pick(Math.max(0, Math.min(this.shown.length - 1, this.selected + (e.key === 'ArrowDown' ? 1 : -1))));
  }

  pick(i) {
    const r = this.shown[i];
    if (!r) return;
    this.selected = i;
    this.picked = r.s; // the table re-sorts by itself: the highlight follows the contract
    this.body.querySelectorAll('[data-crow]').forEach((el) => el.classList.toggle('active', Number(el.dataset.crow) === i));
    this.body.querySelector(`[data-crow="${i}"]`)?.scrollIntoView({ block: 'nearest' });
    clearTimeout(this.pickTimer);
    this.pickTimer = setTimeout(() => this.onPick(r.s), 120);
  }

  /** The parts that stay while the numbers refresh, so an open list or the keyboard focus isn't lost. */
  renderShell() {
    const st = this.state, cats = [...new Set(this.rows.map((r) => r.cat).filter(Boolean))].sort();
    if (st.cat && !cats.includes(st.cat)) st.cat = '';
    const options = (list, cur) => list.map(([v, l]) => `<option value="${esc(v)}"${String(cur) === String(v) ? ' selected' : ''}>${esc(l)}</option>`).join('');
    this.body.innerHTML = `
      <div class="sc-insights"></div>
      <div class="sc-ideas" role="tablist">${FUTURES_IDEAS.filter((x) => !this.spot || !x.futures).map((x) => `<button data-cidea="${x.id}" title="${esc(x.hint)}">${esc(x.label)}</button>`).join('')}</div>
      <div class="sc-filters">
        ${this.marketSwitch()}
        <select class="select" data-cf="src" aria-label="Exchange">${options(Object.entries(this.exchanges).map(([k, x]) => [k, x.name]), this.src)}</select>
        <select class="select" data-cf="vol" aria-label="24-hour volume">${options(VOLS, st.vol)}</select>
        <select class="select" data-cf="quote" aria-label="Quote currency">${options([['', 'USDT and USDC'], ['USDT', 'USDT'], ['USDC', 'USDC']], st.quote)}</select>
        ${cats.length ? `<select class="select" data-cf="cat" aria-label="Category">${options([['', 'All categories'], ...cats.map((c) => [c, c])], st.cat)}</select>` : ''}
        ${logged().items.length ? `<select class="select" data-cf="since" aria-label="Move since an event" title="How far every coin went since an event of your event log (News, Event log). Events of the past year.">${eventOptions(logged().items, st.since)}</select>` : ''}
        <span class="muted sc-count"></span>
        <button class="sc-stat link" data-ccopy>${t('sc.copy')}</button>
        <span class="spacer"></span>
        <span class="muted sc-updated"></span>
        <select class="select" data-cf="every" aria-label="Refresh every" title="How often prices and RSI are refreshed">${options(EVERY.map(([v, l]) => [v, `Every ${l}`]), this.poll / 1000)}</select>
        <button type="button" class="btn-ghost sc-bell" style="height: 26px; padding: 0 10px"></button>
      </div>
      <div class="sca" hidden></div>
      <div class="sc-note" hidden></div>
      <div class="sc-table-wrap" tabindex="0" aria-label="Crypto: use the arrow keys to flip through charts"></div>`;
    this.alerts.mount(this.body.querySelector('.sca'), this.body.querySelector('.sc-bell'));
    this.shell = true;
  }

  /** Each row's figures at its price now. */
  measure() {
    const now = Date.now();
    this.findEvent();
    for (const r of this.rows) {
      const d = this.candles.get(r.s);
      Object.assign(r, futuresMetrics(d?.bars, r.p, now));
      if (d?.oi != null && r.p != null) r.oi = d.oi * r.p;
      if (d?.fund != null) { r.fund = d.fund; r.next = d.next; }
      const a = this.event ? this.around.get(this.aroundKey(r)) : null;
      r.se = Array.isArray(a) ? change(r.p, a[0]) : null;
      r.ef = Array.isArray(a) ? change(a[1], a[0]) : null;
    }
  }

  render(top = false) {
    if (!this.on || !this.shell) return;
    const st = this.state;
    this.measure();
    const all = this.all = screenFutures(this.rows, st, this.sort);
    this.shown = all.slice(0, this.limit);
    if (this.selected >= 0) this.selected = this.shown.findIndex((r) => r.s === this.picked);
    const q = (s) => this.body.querySelector(s);
    const scope = screenFutures(this.rows, { ...st, idea: 'active' });
    const up = scope.filter((r) => r.c > 0).length, down = scope.filter((r) => r.c < 0).length;
    const count = (id) => scope.filter(ideaOf(id).filter).length;
    const funded = scope.filter((r) => r.fund != null), avg = funded.length ? funded.reduce((x, r) => x + r.fund, 0) / funded.length : null;
    q('.sc-insights').innerHTML = `
      <div class="sc-breadth" title="Up and down over 24 hours"><span class="up">${t('sc.up', { n: up.toLocaleString(locale) })}</span>
        <span class="sc-bar"><i style="width:${up + down ? Math.round((up / (up + down)) * 100) : 50}%"></i></span><span class="down">${t('sc.down', { n: down.toLocaleString(locale) })}</span></div>
      <span class="sc-stat">24h volume <b>${money(scope.reduce((x, r) => x + (r.v || 0), 0))}</b></span>
      ${this.spot ? '' : `<span class="sc-stat" title="Average of the contracts listed; above zero, longs pay shorts">Avg funding <b class="${cls(avg)}">${pct(avg, 4)}</b></span>`}
      <button class="sc-stat link" data-cidea="highs">7-day highs <b class="up">${count('highs')}</b></button>
      <button class="sc-stat link" data-cidea="lows">7-day lows <b class="down">${count('lows')}</b></button>
      <button class="sc-stat link" data-cidea="unusual">${t('sc.idea.unusual')} <b>${count('unusual')}</b></button>`;
    this.body.querySelectorAll('.sc-ideas [data-cidea]').forEach((b) => b.classList.toggle('on', b.dataset.cidea === st.idea));
    q('.sc-count').innerHTML = all.length > this.shown.length
      ? `${t('sc.matchesCapped', { n: all.length.toLocaleString(locale), max: this.shown.length })} <button class="sc-stat link" data-cmore>${t('sc.showAll')}</button>`
      : t('sc.matches', { n: all.length.toLocaleString(locale) });
    q('[data-ccopy]').hidden = !all.length;
    const want = this.wanted(), done = want.filter((r) => this.candles.has(r.s)).length;
    const time = new Date(this.updated).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    q('.sc-updated').textContent = `${this.failed ? "Can't refresh right now · " : ''}${t('sc.updated', { time })}${done < want.length ? ` · reading charts ${done} of ${want.length}` : ''}`;

    const sort = this.sort || ideaOf(st.idea).sort, sortKey = sort[0] === 'h1Abs' ? 'h1' : sort[0], active = this.getActiveSymbol?.();
    const columns = COLUMNS.filter(([k]) => !this.spot || (k !== 'oi' && k !== 'fund'));
    if (this.event) columns.splice(3, 0, ['se', 'Since event']);
    const note = q('.sc-note'), some = scope.some((r) => r.se != null);
    note.hidden = !this.event;
    if (this.event) note.innerHTML = sinceText(this.event, scope, some || (done === want.length && !this.eventBusy));
    const cell = (r, k) => {
      switch (k) {
        case 's': return `<td class="sc-sym" title="${esc(`${r.base} / ${r.quote}${this.spot ? ' spot' : ' perpetual'}${r.cat ? ` · ${r.cat}` : ''}`)}"><b>${esc(r.base)}</b><span>${esc(r.quote)}${r.cat ? ` · ${esc(r.cat)}` : ''}</span></td>`;
        case 'p': return `<td>${price(r.p)}</td>`;
        case 'se': case 'c': case 'h1': case 'h4': case 'd7': case 'e50': return `<td class="${cls(r[k])}">${pct(r[k])}</td>`;
        case 'v': case 'oi': return `<td>${money(r[k])}</td>`;
        case 'rv': return `<td class="${r.rv >= 2 ? 'hot' : ''}">${r.rv == null ? '—' : `${fixed(r.rv, 2)}×`}</td>`;
        case 'fund': return `<td class="${cls(r.fund)}"${r.next ? ` title="Next funding ${esc(new Date(r.next).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }))}"` : ''}>${pct(r.fund, 4)}</td>`;
        case 'rsi': return `<td class="${r.rsi >= 70 ? 'down' : r.rsi != null && r.rsi <= 30 ? 'up' : ''}">${r.rsi == null ? '—' : r.rsi.toFixed(0)}</td>`;
        default: return `<td class="sc-tags">${eventTag(r, this.event, EVENT_MOVE) + r.sig.slice(0, this.event ? 2 : 3).map((id) => `<span class="sc-tag ${TAGS[id][1]}">${esc(TAGS[id][0])}</span>`).join('') || '<span class="sc-tag" style="visibility:hidden">-</span>'}</td>`;
      }
    };
    const wrap = q('.sc-table-wrap'), scroll = top ? 0 : wrap.scrollTop;
    wrap.innerHTML = this.shown.length ? `<table class="sc-table">
      <thead><tr>${columns.map(([k, label]) => `<th data-csort="${k}" class="${sortKey === k ? `sorted ${sort[1] > 0 ? 'asc' : 'desc'}` : ''}">${esc(label)}</th>`).join('')}</tr></thead>
      <tbody>${this.shown.map((r, i) => `<tr data-crow="${i}" class="${r.s === active ? 'current ' : ''}${i === this.selected ? 'active' : ''}">${columns.map(([k]) => cell(r, k)).join('')}</tr>`).join('')}</tbody></table>`
      : `<div class="st-empty"><b>Nothing matches</b><span>${done < want.length ? 'Still reading charts: more may appear in a moment.' : 'Try another idea or a lower volume.'}</span></div>`;
    wrap.scrollTop = scroll;
  }
}
