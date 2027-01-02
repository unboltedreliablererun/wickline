// The practice account of "My plans" (option-practice-panel.js): stock options bought and sold with pretend money, at
// real bid and ask prices. No real order comes from here. No browser-only imports: node runs this in the unit test.
//
// An account: { start, began (ms), orders, open, closed }. Cash is always worked out from these, never kept.
//   order:    { id, side 'buy' | 'sell', of (position id, for a sell), ...contract, count, limit, at, gain, loss, alert, note }
//   position: { id, ...contract, count, paid, at, spot, mark (last known bid), gain, loss, alert, note, told }
//             and, in all three, seen: what My plans said when it was ordered (option-context.js), for a review
//   closed:   a position with { got, end (ms), endSpot, how 'sold' | 'expired' }
// contract: { symbol, type 'C' | 'P', strike, expiry 'YYYY-MM-DD' }; prices are per share.

import { isDate, toSymbol, unixOf } from './event-moves.js';
import { valueAt } from './option-plan.js';

export const FEE = 0.66; // $ a contract, each way: what Binance showed for one IREN contract in January 2027
export const SHARES = 100;
const MAX = 2000;

const num = (v, min, max, or) => { const x = v === '' || v == null ? NaN : Number(v); return Number.isFinite(x) ? Math.min(max, Math.max(min, x)) : or; };
const text = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');

/** A few short figures and words, or nothing. */
function seenOf(v) {
  const l = v && typeof v === 'object' && !Array.isArray(v) ? Object.entries(v).filter(([k, x]) => /^\w{1,20}$/.test(k) && (Number.isFinite(x) || (typeof x === 'string' && x.length <= 80))).slice(0, 20) : [];
  return l.length ? { seen: Object.fromEntries(l) } : {};
}
function contract(x) {
  if (!x || typeof x !== 'object' || typeof x.id !== 'string' || !x.id || x.id.length > 64) return null;
  const symbol = toSymbol(text(x.symbol, 40)), strike = num(x.strike, 0, 1e9, 0), count = Math.floor(num(x.count, 0, 1e6, 0)), at = num(x.at, 0, 1e14, 0);
  if (!symbol || !(strike > 0) || !(count > 0) || !(at > 0) || !isDate(x.expiry)) return null;
  return { id: x.id, symbol, type: x.type === 'P' ? 'P' : 'C', strike, expiry: x.expiry, count, at, gain: num(x.gain, 0, 10000, 0), loss: num(x.loss, 0, 100, 0), alert: x.alert === true, note: text(x.note, 1000), ...seenOf(x.seen) };
}
function order(x) {
  const c = contract(x), limit = num(x?.limit, 0, 1e9, 0);
  return c && limit > 0 ? { ...c, side: x.side === 'sell' ? 'sell' : 'buy', of: text(x.of, 64), limit } : null;
}
function position(x) {
  const c = contract(x), paid = num(x?.paid, 0, 1e9, 0);
  return c && paid > 0 ? { ...c, paid, spot: num(x.spot, 0, 1e9, null), mark: num(x.mark, 0, 1e9, null), told: text(x.told, 40) } : null;
}
function done(x) {
  const p = position(x), got = num(x?.got, 0, 1e9, null), end = num(x?.end, 0, 1e14, 0);
  return p && got != null && end > 0 ? { ...p, got, end, endSpot: num(x.endSpot, 0, 1e9, null), how: x.how === 'expired' ? 'expired' : 'sold' } : null;
}
const listOf = (v, f) => { const ids = new Set(); return (Array.isArray(v) ? v : []).slice(-MAX).map(f).filter((x) => x && !ids.has(x.id) && ids.add(x.id)); };

/** An account made safe (from storage or a file), or null when it isn't one. */
export function cleanAccount(v) {
  const start = num(v?.start, 0, 1e9, 0);
  if (!v || typeof v !== 'object' || !(start > 0)) return null;
  const open = listOf(v.open, position);
  return { start, began: num(v.began, 0, 1e14, 0), orders: listOf(v.orders, order).filter((o) => o.side === 'buy' || open.some((p) => p.id === o.of)), open, closed: listOf(v.closed, done) };
}
export const newAccount = (start, now = Date.now()) => cleanAccount({ start, began: now });

const costOf = (p) => (p.paid * SHARES + FEE) * p.count;
/** What a closed trade made in $, fees included. An option that expires is settled without a fee. */
export const profitOf = (t) => (t.got * SHARES - (t.how === 'sold' ? FEE : 0)) * t.count - costOf(t);
/** A closed trade's result in % of what it cost. */
export const pctOf = (t) => (profitOf(t) / costOf(t)) * 100;

/** { cash, held (set aside for waiting buys), free, worth (of the open options, at their last bid), total, result, pct }. */
export function totals(a) {
  const sum = (l, f) => l.reduce((s, x) => s + f(x), 0);
  const cash = a.start - sum(a.open, costOf) + sum(a.closed, profitOf), held = sum(a.orders.filter((o) => o.side === 'buy'), (o) => (o.limit * SHARES + FEE) * o.count);
  const worth = sum(a.open, (p) => (p.mark ?? p.paid) * SHARES * p.count), total = cash + worth;
  return { cash, held, free: cash - held, worth, total, result: total - a.start, pct: (total / a.start - 1) * 100 };
}

let ny = null;
/** Whether US options trade at this moment by the clock, from 20 minutes after the open: Yahoo's prices are 15 minutes late. Holidays show in the quote's `state`. */
export function inHours(now = Date.now()) {
  ny ??= new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
  const p = Object.fromEntries(ny.formatToParts(now).map((x) => [x.type, x.value])), m = Number(p.hour) * 60 + Number(p.minute);
  return p.weekday !== 'Sat' && p.weekday !== 'Sun' && m >= 590 && m < 960;
}
/** Whether an order can be filled from this quote now. */
export const trades = (q, now = Date.now()) => inHours(now) && q.state === 'REGULAR' && q.ask > 0;

/** Why an order can't be placed, or ''. */
export function refusal(a, o) {
  if (!Number.isInteger(o.count) || o.count < 1) return 'Options are bought in whole contracts: 1, 2, 3…';
  if (!(o.limit >= 0.01)) return 'Enter a limit of at least $0.01.';
  if (o.side === 'sell') {
    const p = a.open.find((x) => x.id === o.of), waiting = a.orders.filter((x) => x.of === o.of).reduce((s, x) => s + x.count, 0);
    if (!p) return 'You no longer hold this option.';
    return o.count > p.count - waiting ? `You can sell ${p.count - waiting} at most.` : '';
  }
  const need = (o.limit * SHARES + FEE) * o.count, { free } = totals(a);
  return need > free + 1e-9 ? `That needs $${need.toFixed(2)}, and $${Math.max(0, free).toFixed(2)} of the practice money is free.` : '';
}
export const place = (a, o) => cleanAccount({ ...a, orders: [...a.orders, o] });
export const cancel = (a, id) => ({ ...a, orders: a.orders.filter((o) => o.id !== id) });

/**
 * Fills a waiting order from a quote { bid, ask, spot, state }: a buy at the ask when that is at or under its limit, a sell
 * at the bid when that is at or over it. The account after it, or null when the order keeps waiting.
 */
export function fill(a, id, q, now = Date.now()) {
  const o = a.orders.find((x) => x.id === id);
  if (!o || !trades(q, now)) return null;
  const orders = a.orders.filter((x) => x !== o);
  if (o.side === 'buy') {
    if (q.ask > o.limit) return null;
    const { side, of, limit, ...rest } = o;
    return { ...a, orders, open: [...a.open, { ...rest, at: now, paid: q.ask, spot: q.spot ?? null, mark: q.bid ?? 0, told: '' }] };
  }
  const p = a.open.find((x) => x.id === o.of);
  if (!p || !(q.bid > 0) || q.bid < o.limit) return null;
  const count = Math.min(o.count, p.count), open = a.open.flatMap((x) => (x !== p ? [x] : p.count > count ? [{ ...p, count: p.count - count }] : []));
  return { ...a, orders, open, closed: [...a.closed, { ...p, id: o.id, count, mark: q.bid, got: q.bid, end: now, endSpot: q.spot ?? null, how: 'sold' }] };
}

/** Notes what an open option could be sold for now. Without any quote (market closed) it keeps the last one. */
export const mark = (a, id, q) => ({ ...a, open: a.open.map((p) => (p.id === id && (q.ask > 0 || p.mark == null) ? { ...p, mark: q.bid ?? q.last ?? p.mark } : p)) });

/** Settles what has expired at what it is worth by itself at the expiry day's close. closesFor(symbol): [{ d, c }] or undefined. */
export function settle(a, closesFor, now = Date.now()) {
  const over = (x) => now / 1000 > unixOf(x.expiry) + 21 * 3600, closed = [...a.closed], open = [];
  for (const p of a.open) {
    const c = over(p) ? closesFor(p.symbol) : null;
    const last = c?.length && c.at(-1).d >= p.expiry ? c.filter((x) => x.d <= p.expiry).at(-1) : null;
    if (!last) { open.push(p); continue; }
    const got = valueAt({ type: p.type, strike: p.strike, price: last.c, days: 0 });
    closed.push({ ...p, mark: got, got, end: (unixOf(p.expiry) + 21 * 3600) * 1000, endSpot: last.c, how: 'expired' });
  }
  const orders = a.orders.filter((o) => !over(o) && (o.side === 'buy' || open.some((p) => p.id === o.of)));
  return closed.length === a.closed.length && orders.length === a.orders.length ? a : { ...a, orders, open, closed };
}

/** The closed trades in figures: { n, won (%), profit, fees, pct (average), stock (the stocks' average move over the same time, %) }. */
export function record(a) {
  const l = a.closed, mean = (v) => (v.length ? v.reduce((s, x) => s + x, 0) / v.length : null), moved = l.filter((t) => t.spot > 0 && t.endSpot > 0);
  return {
    n: l.length, won: l.length ? (l.filter((t) => profitOf(t) > 0).length / l.length) * 100 : null, profit: l.reduce((s, t) => s + profitOf(t), 0),
    fees: l.reduce((s, t) => s + FEE * t.count * (t.how === 'sold' ? 2 : 1), 0), pct: mean(l.map(pctOf)), stock: mean(moved.map((t) => (t.endSpot / t.spot - 1) * 100)),
  };
}
