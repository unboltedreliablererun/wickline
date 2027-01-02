// The sums behind "My plans" in the Options panel (option-plans.js): what an option costs, where it breaks even, how often
// the stock moved that much before, and the signs to wait for. No browser-only imports: node runs this in the unit test.
//
// A plan: { id, symbol (Yahoo's: NVDA, BTC-USD), type 'C' | 'P', strike, expiry 'YYYY-MM-DD', premium (per share or coin),
// count, money, low, versus, bought, alert, gain, loss, note, iv, told }.

import { isDate, toSymbol, unixOf } from './event-moves.js';

const DAY = 86400, YEAR = 365 * DAY, RATE = 0.04; // the rate the Options panel's Greeks use
export const isCoin = (symbol) => /-USD$/.test(symbol);
/** What one contract covers: 100 shares, or one coin. */
export const sizeOf = (symbol) => (isCoin(symbol) ? 1 : 100);
const num = (v, min, max, or) => { const x = v === '' || v == null ? NaN : Number(v); return Number.isFinite(x) ? Math.min(max, Math.max(min, x)) : or; };

const CHIPS = new Set('NVDA AMD INTC MU AVGO TSM QCOM ARM ASML AMAT LRCX KLAC MRVL TXN ON NXPI ADI SMCI'.split(' '));
/** What a stock is compared with unless something else is typed: chip stocks with the chip fund SMH, others with the Nasdaq 100 fund, coins with Bitcoin. */
export const versusFor = (symbol) => (symbol === 'BTC-USD' ? 'QQQ' : isCoin(symbol) ? 'BTC-USD' : CHIPS.has(symbol) ? 'SMH' : 'QQQ');

/** A plan made safe (from the form, storage or a file), or null when something needed is missing. */
export function cleanPlan(p) {
  if (!p || typeof p !== 'object') return null;
  const symbol = toSymbol(typeof p.symbol === 'string' ? p.symbol.slice(0, 40) : ''), strike = num(p.strike, 0, 1e9, 0), premium = num(p.premium, 0, 1e9, 0);
  if (typeof p.id !== 'string' || !p.id || p.id.length > 64 || !symbol || !(strike > 0) || !(premium > 0) || !isDate(p.expiry)) return null;
  return {
    id: p.id, symbol, type: p.type === 'P' ? 'P' : 'C', strike, expiry: p.expiry, premium, count: num(p.count, 0.01, 1e6, 1), money: num(p.money, 0, 1e12, 0), low: num(p.low, 0, 1e9, 0),
    versus: toSymbol(typeof p.versus === 'string' ? p.versus.slice(0, 40) : '') || versusFor(symbol), bought: p.bought === true, alert: p.alert === true,
    gain: num(p.gain, 0, 10000, 100), loss: num(p.loss, 0, 100, 50), note: typeof p.note === 'string' ? p.note.slice(0, 1000) : '', iv: num(p.iv, 0.01, 5, null), told: typeof p.told === 'string' ? p.told.slice(0, 40) : '',
  };
}
export function cleanPlans(v) {
  if (!Array.isArray(v)) return null;
  const ids = new Set();
  return v.slice(0, 100).map(cleanPlan).filter((p) => p && !ids.has(p.id) && ids.add(p.id));
}

const cdf = (x) => { // Abramowitz and Stegun 26.2.17, good to 7 digits
  const k = 1 / (1 + 0.2316419 * Math.abs(x)), d = Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI);
  const p = d * k * (0.31938153 + k * (-0.356563782 + k * (1.781477937 + k * (-1.821255978 + k * 1.330274429))));
  return x > 0 ? 1 - p : p;
};
/** An option's Black-Scholes value with `days` left; on the last day what it is worth by itself. */
export function valueAt({ type, strike, price, days, iv }) {
  const call = type === 'C', own = Math.max(0, call ? price - strike : strike - price);
  if (!(days > 0) || !(iv > 0)) return own;
  const T = days / 365, v = iv * Math.sqrt(T), d1 = (Math.log(price / strike) + (RATE + iv * iv / 2) * T) / v, d2 = d1 - v, k = strike * Math.exp(-RATE * T);
  return call ? price * cdf(d1) - k * cdf(d2) : k * cdf(-d2) - price * cdf(-d1);
}
/** The volatility that gives this premium, or null. */
export function volatilityOf({ type, strike, price, days, premium }) {
  if (!(days > 0) || !(price > 0) || premium <= valueAt({ type, strike, price, days: 0 })) return null;
  let lo = 0.01, hi = 5;
  if (valueAt({ type, strike, price, days, iv: hi }) < premium) return null;
  for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (valueAt({ type, strike, price, days, iv: m }) > premium) hi = m; else lo = m; }
  return (lo + hi) / 2;
}

export const daysTo = (expiry, now = Date.now() / 1000) => Math.max(0, Math.ceil((unixOf(expiry) + 21 * 3600 - now) / DAY));

/** { cost, share (% of the money), even, need (% from the price now), days, iv, chance (% that the market's own pricing gives to ending past break-even) }. */
export function sums(p, price, now = Date.now() / 1000) {
  const days = daysTo(p.expiry, now), even = p.type === 'C' ? p.strike + p.premium : p.strike - p.premium, cost = p.premium * sizeOf(p.symbol) * p.count;
  const iv = price > 0 ? p.iv ?? volatilityOf({ type: p.type, strike: p.strike, price, days, premium: p.premium }) : null;
  let chance = null;
  if (iv > 0 && days > 0 && even > 0) { const T = days / 365, d2 = (Math.log(price / even) + (RATE - iv * iv / 2) * T) / (iv * Math.sqrt(T)); chance = cdf(p.type === 'C' ? d2 : -d2) * 100; }
  return { cost, share: p.money > 0 ? (cost / p.money) * 100 : null, even, need: price > 0 ? (even / price - 1) * 100 : null, days, iv, chance };
}

/** What the option is worth with the price at `at` and `left` days to go: { value (per share or coin), total, gain (in $), pct }. */
export function resultAt(p, at, left, iv) {
  const value = valueAt({ type: p.type, strike: p.strike, price: at, days: left, iv }), n = sizeOf(p.symbol) * p.count;
  return { value, total: value * n, gain: (value - p.premium) * n, pct: (value / p.premium - 1) * 100 };
}

/** The price at which the option is worth what it cost, with `left` days to go; null when no price does it. */
export function evenAt(p, left, iv) {
  const worth = (x) => valueAt({ type: p.type, strike: p.strike, price: x, days: left, iv }), call = p.type === 'C';
  let lo = p.strike / 1000, hi = p.strike * 20;
  if (call ? worth(hi) < p.premium : worth(lo) < p.premium) return null;
  for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (worth(m) > p.premium === call) hi = m; else lo = m; }
  return (lo + hi) / 2;
}

/** The prices the chart shows: [lowest, highest], with room around the price now, the strike and break-even. */
export function priceRange(p, price) {
  const even = p.type === 'C' ? p.strike + p.premium : Math.max(0, p.strike - p.premium), lo = Math.min(price * 0.6, p.strike * 0.85, even * 0.85), hi = Math.max(price * 1.6, p.strike * 1.15, even * 1.25);
  return [Math.max(0.0001, lo), hi];
}

/**
 * How often the price moved at least `need` % (down for a negative one) within exactly `days`, over all of its history, and only
 * from days on which it was 30% or more under its 52-week high: { all: { n, hit }, low: { n, hit } }, hit in %. closes: [{ d, c }].
 */
export function pastMoves(closes, need, days) {
  const t = closes.map((x) => unixOf(x.d)), all = { n: 0, k: 0 }, low = { n: 0, k: 0 }, up = need >= 0;
  let j = 0;
  for (let i = 0; i < closes.length; i++) {
    const end = t[i] + days * DAY;
    if (end > t.at(-1)) break;
    while (j < closes.length - 1 && t[j + 1] <= end) j++;
    const r = (closes[j].c / closes[i].c - 1) * 100, hit = up ? r >= need : r <= need;
    all.n++; all.k += hit;
    if (i >= 250) {
      let hi = 0;
      for (let k = i - 250; k <= i; k++) if (closes[k].c > hi) hi = closes[k].c;
      if (closes[i].c <= hi * 0.7) { low.n++; low.k += hit; }
    }
  }
  const say = (x) => ({ n: x.n, hit: x.n ? (x.k / x.n) * 100 : null });
  return { all: say(all), low: say(low) };
}

const mean = (c, n) => (c.length < n ? null : c.slice(-n).reduce((a, b) => a + b, 0) / n);
/** The lowest close of the last 60 sessions. */
export const lowOf = (closes) => (closes.length ? Math.min(...closes.slice(-60).map((x) => x.c)) : null);

/**
 * The signs for a call, each { id, label, ok (null: not known), say }. closes and versus: [{ d, c }], oldest first.
 * (A put has none: they are about a fall that ends.)
 */
export function signs(p, closes, versus) {
  const c = closes.map((x) => x.c), last = c.at(-1), m50 = mean(c, 50), v = (versus || []).map((x) => x.c), v50 = mean(v, 50), f = (x) => (x >= 1000 ? x.toFixed(0) : x.toFixed(2));
  let jump = null;
  for (let i = c.length - 1; i >= Math.max(1, c.length - 41) && !jump; i--) {
    if ((c[i] / c[i - 1] - 1) * 100 < 8) continue;
    let row = 0, held = false;
    for (let k = i + 1; k < c.length && !held; k++) { row = c[k] >= c[i] ? row + 1 : 0; held = row >= 5; }
    jump = { held, at: c[i] };
  }
  const s = sums(p, last);
  return [
    { id: 'low', label: 'Holds above its low', ok: p.low > 0 && last ? last > p.low : null, say: p.low > 0 && last ? `${f(last)} against ${f(p.low)}` : '' },
    { id: 'm50', label: 'Above its 50-day average', ok: m50 ? last > m50 : null, say: m50 ? `${f(last)} against ${f(m50)}` : '' },
    { id: 'versus', label: `${p.versus.replace(/-USD$/, '')} above its 50-day average`, ok: v50 ? v.at(-1) > v50 : null, say: v50 ? `${f(v.at(-1))} against ${f(v50)}` : 'No prices' },
    { id: 'jump', label: 'No jump that still has to hold', ok: c.length ? !jump || jump.held : null, say: jump ? (jump.held ? `Held above ${f(jump.at)} for 5 days` : `Waiting for 5 closes at or above ${f(jump.at)}`) : 'No jump of 8% in 40 sessions' },
    { id: 'cost', label: 'Costs 10% of the money or less', ok: s.share == null ? null : s.share <= 10, say: s.share == null ? 'Enter your money' : `${s.share.toFixed(0)}%` },
  ];
}

/** What a plan's alert has to say now: { key, text } or null. key: what was told, so it is said once. value: the option's price now, when bought. */
export function alertOf(p, list, value = null) {
  if (!p.alert) return null;
  const name = `${p.symbol.replace(/-USD$/, '')} ${p.strike} ${p.type === 'C' ? 'call' : 'put'} ${p.expiry}`;
  if (p.bought) {
    if (!(value > 0)) return null;
    const r = (value / p.premium - 1) * 100;
    if (p.gain > 0 && r >= p.gain) return { key: 'gain', text: `${name} is up ${r.toFixed(0)}%, past your ${p.gain}%.` };
    if (p.loss > 0 && r <= -p.loss) return { key: 'loss', text: `${name} is down ${Math.abs(r).toFixed(0)}%, past your ${p.loss}%.` };
    return { key: '', text: '' };
  }
  const ok = p.type === 'C' && list.length && list.every((x) => x.ok);
  return ok ? { key: 'signs', text: `All ${list.length} signs of your ${name} plan are there. Check the option's price again before you decide.` } : { key: '', text: '' };
}
