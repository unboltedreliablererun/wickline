// The bot sells part of a winner, and closes one that goes sideways: the rules, the practice broker and Binance's side.
import test from 'node:test';
import assert from 'node:assert/strict';
import { BotEngine, addTo, cleanConfig, idleOf, newState, nextPart, practiceBroker, statsOf } from '../public/js/bot-engine.js';
import { DemoBroker } from '../public/js/bot-demo.js';

const F = 14400, T0 = Math.floor(1.8e9 / F) * F;
let T = T0 * 1000;
const near = (a, b, d = 1e-6) => assert.ok(Math.abs(a - b) < d, `${a} is not ${b}`);
const make = (c = {}, broker = practiceBroker, more = {}) => new BotEngine({ state: newState(cleanConfig({ coins: ['A'], btc: 'off', size: 10, ...c })), broker, now: () => T, ...more });
const open = (e, side = 'long') => e.open('AUSDT', 'L', side, 100, [], 1);

test('settings are made safe, and both are off at first', () => {
  const d = cleanConfig({}); assert.deepEqual([d.part, d.partAt, d.partMore, d.idle, d.idleAt], [0, 20, false, 0, 20]);
  const c = cleanConfig({ part: 100, partAt: 0, partMore: 'x', idle: -1 }); assert.deepEqual([c.part, c.partAt, c.partMore, c.idle], [90, 1, false, 0]);
  const p = { price: 100, side: 'long' }; assert.equal(nextPart(p, d), null); near(nextPart(p, { ...d, part: 50 }), 120); assert.equal(nextPart({ ...p, parts: 1 }, { ...d, part: 50 }), null); near(nextPart({ ...p, parts: 1 }, { ...d, part: 50, partMore: true }), 140); near(nextPart({ ...p, side: 'short' }, { ...d, part: 50 }), 80); assert.equal(nextPart({ ...p, side: 'short', parts: 4 }, { ...d, part: 50, partMore: true }), null);
});

test('half is sold once, the rest runs to its stop, and it stays one trade in the figures', async () => {
  const e = make({ part: 50 }); await open(e); const q = e.state.positions[0].qty, before = e.equity;
  await e.price('AUSDT', 119); assert.equal(e.state.trades.length, 0); await e.price('AUSDT', 121); assert.equal(e.state.trades.length, 1); near(e.state.positions[0].qty, q / 2); near(e.state.trades[0].qty, q / 2); assert.equal(e.state.trades[0].why, 'Part at +20%'); assert.match(e.state.log[0].text, /^Closed 50% of long AUSDT/);
  await e.price('AUSDT', 150); await e.price('AUSDT', 110); assert.equal(e.state.trades.length, 1); await e.price('AUSDT', 74); assert.equal(e.state.positions.length, 0); assert.equal(e.state.trades.length, 2);
  const s = statsOf(e.state, e.equity); assert.equal(s.trades, 1); near(s.net, e.state.trades[0].pnl + e.state.trades[1].pnl); assert.equal(s.winRate, 0); near(e.equity - 1000, s.net, 1e-6); assert.ok(before < 1000);
});

test('again at every further step; shorts the other way; off does nothing', async () => {
  const e = make({ part: 50, partMore: true }); await open(e); const q = e.state.positions[0].qty; for (const x of [121, 130, 141, 141]) await e.price('AUSDT', x); near(e.state.positions[0].qty, q / 4); assert.deepEqual(e.state.trades.map((t) => t.why), ['Part at +20%', 'Part at +40%']);
  const s = make({ part: 50 }); await open(s, 'short'); await s.price('AUSDT', 79); assert.equal(s.state.trades.length, 1); assert.ok(s.state.trades[0].pnl > 0);
  const o = make(); await open(o); await o.price('AUSDT', 300); assert.equal(o.state.trades.length, 0);
});

test('sideways: only after the gain, only without a new best, only in profit', async () => {
  T = T0 * 1000; const bars = (path) => path.map((c, i) => ({ time: T0 + i * F, open: c, high: c, low: c, close: c })), p = { price: 100, side: 'long', t: T0 * 1000 };
  const x = idleOf(p, bars([105, 125, 120, 118, 119]), F); near(x.best, 25); near(x.days, 0.5); assert.equal(idleOf({ ...p, t: 9e15 }, bars([1]), F), null); near(idleOf({ ...p, side: 'short' }, bars([95, 75, 80]), F).best, 25);
  const go = async (path, c = {}) => { T = T0 * 1000; let b = []; const e = make({ idle: 7, ...c }, practiceBroker, { candles: async () => b, run: async () => ({ equity: [1], next: { orders: [], exits: [], lots: [{ id: 'L', side: 'long', time: T0 }] } }) }); await open(e); b = [...Array.from({ length: 80 }, (_, i) => ({ time: T0 - (80 - i) * F, open: 100, high: 100, low: 100, close: 100 })), ...bars(path)]; T = (T0 + path.length * F + 5) * 1000; await e.check('AUSDT'); return e.state.trades[0]?.why; };
  const flat = (v, n) => Array(n).fill(v); assert.equal(await go([125, ...flat(118, 42)]), 'Sideways'); assert.equal(await go([125, ...flat(118, 41)]), undefined); assert.equal(await go([115, ...flat(112, 60)]), undefined); assert.equal(await go([125, ...flat(99, 60)]), undefined); assert.equal(await go([125, ...flat(118, 60)], { idle: 0 }), undefined);
});

/** A made-up Binance account: one position, one stop order. */
const binance = () => { const a = { qty: 0, stop: null, asked: [], fail: null, n: 0 }; const ask = async (name, x) => { a.asked.push([name, x]);
  if (name === 'open') { a.qty = x.usdt / x.price; a.stop = { id: 's0', qty: a.qty }; return { price: x.price, qty: a.qty, fee: 0, stop: { id: 's0', trigger: 75, qty: a.qty } }; }
  if (name === 'close') { if (a.fail) { const f = a.fail; if (f.sold) a.qty -= x.qty; throw Object.assign(new Error('x'), { code: f.code }); } a.qty -= x.qty; return { price: 121, qty: x.qty, fee: 0 }; }
  if (name === 'account') return { wallet: 1000, available: 1000, positions: a.qty > 1e-9 ? [{ symbol: 'AUSDT', qty: a.qty, mark: 121, liq: 0 }] : [] };
  if (name === 'stops') return a.stop ? [{ ...a.stop, name: 'x' }] : []; if (name === 'move') { a.stop = { id: `s${++a.n}`, qty: x.qty }; return { id: a.stop.id, trigger: x.trigger }; }
  return name === 'fills' ? { price: 121, qty: 1, fee: 0 } : name === 'funding' ? [] : null; }; return { a, ask }; };
const atBinance = async (c) => { const { a, ask } = binance(), b = new DemoBroker({ ask, now: () => T }), e = make({ part: 50, ...c }, b); b.engine = e; await open(e); return { a, b, e }; };

test('Binance: half is sold without touching the stop, which then shrinks with the position', async () => {
  const { a, b, e } = await atBinance(), q = a.qty; await e.price('AUSDT', 121); near(a.qty, q / 2); near(e.state.positions[0].qty, q / 2); assert.equal(a.asked.find(([n]) => n === 'close')[1].stop, undefined); near(a.stop.qty, q);
  await b.sync(e, true); near(a.stop.qty, q / 2); assert.equal(e.state.positions.length, 1); assert.equal(e.state.trades.length, 1); await b.sync(e, true); assert.equal(a.asked.filter(([n]) => n === 'move').length, 1); assert.equal(a.asked.filter(([n]) => n === 'close').length, 1);
});

test('Binance: an order without a clear answer is never sent twice, and what it sold is booked', async () => {
  const { a, b, e } = await atBinance(), q = a.qty; a.fail = { code: 'unknown', sold: true }; await e.price('AUSDT', 121); await e.price('AUSDT', 122); assert.equal(a.asked.filter(([n]) => n === 'close').length, 1); for (let k = 0; k < 3; k++) await b.sync(e, true);
  near(e.state.positions[0].qty, q / 2, 1e-3); assert.equal(e.state.trades.length, 1); assert.equal(a.asked.filter(([n]) => n === 'close').length, 1);
});

test('Binance: too small to split is tried three times, then the position runs on', async () => {
  const { a, e } = await atBinance(); a.fail = { code: 'api' }; for (let k = 0; k < 8; k++) { await e.price('AUSDT', 121); T += 16000; } assert.equal(a.asked.filter(([n]) => n === 'close').length, 3); assert.equal(e.state.positions.length, 1); assert.equal(e.state.trades.length, 0); assert.match(e.state.log[0].text, /runs on/);
});

test('adding to a winner: only longs, only above the last entry, only so many times', () => {
  const c = { adds: 2, addAt: 5 }, p = (price, t, x) => ({ price, t, side: 'long', ...x }); assert.equal(addTo([p(100, 1)], 105, c).price, 100); assert.equal(addTo([p(100, 1)], 104.9, c), null); assert.equal(addTo([p(100, 1), p(106, 2)], 110, c), null); assert.equal(addTo([p(106, 2), p(100, 1)], 112, c).price, 106);
  assert.equal(addTo([p(100, 1), p(106, 2), p(112, 3)], 150, c), null); assert.equal(addTo([p(100, 1, { side: 'short' })], 150, c), null); assert.equal(addTo([p(100, 1, { rev: true })], 150, c), null); assert.equal(addTo([p(100, 1, { leaving: 'x' })], 150, c), null); assert.equal(addTo([p(100, 1)], 150, { adds: 0, addAt: 5 }), null); assert.equal(addTo([], 150, c), null); assert.equal(cleanConfig({ adds: 99 }).adds, 10); assert.equal(cleanConfig({}).adds, 0);
});

test('a long gets its entries candle by candle and leaves with all of them', async () => {
  T = (T0 + 5) * 1000; let price = 100, next; const at = Math.floor(T / 1000 / F) * F, e = make({ adds: 2, addAt: 5, size: 20, max: 1 }, practiceBroker, { candles: async () => { const due = Math.floor((T / 1000 - 3) / F) * F; return [...Array.from({ length: 80 }, (_, i) => ({ time: due - (80 - i) * F, open: price, high: price, low: price, close: price })), { time: due, open: price, high: price, low: price, close: price }]; }, run: async () => ({ equity: [1], next }) });
  const go = async (x, n) => { price = x; next = n; await e.check('AUSDT'); T += F * 1000; }, sig = { orders: [{ type: 'entry', id: 'Long', dir: 'long' }], exits: [], lots: [] }, on = { orders: [], exits: [], lots: [{ id: 'Long', side: 'long', time: at }] };
  await go(100, sig); assert.equal(e.state.positions.length, 1); await go(104, on); assert.equal(e.state.positions.length, 1); await go(106, on); assert.equal(e.state.positions.length, 2); await go(107, on); assert.equal(e.state.positions.length, 2); await go(112, on); await go(140, on); assert.equal(e.state.positions.length, 3); assert.deepEqual(e.state.positions.map((p) => p.added ?? 0), [0, 1, 2]); assert.match(e.state.log[0].text, /^Added entry 3 to long AUSDT/);
  await go(130, { orders: [{ type: 'close', id: 'Long' }], exits: [], lots: on.lots }); assert.equal(e.state.positions.length, 0); assert.equal(e.state.trades.length, 3); assert.ok(e.equity > 1100);
});
