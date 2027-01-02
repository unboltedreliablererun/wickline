// The bot's closed trades page: its chart's figures, the coins open again, and the sums by coin.
import test from 'node:test';
import assert from 'node:assert/strict';
import { curveOf, dayKey, daysOf, thin } from '../public/js/bot-curve.js';
import { againOf, byCoin, openByCoin } from '../public/js/bot-closed.js';

const at = (d, h = 12) => new Date(2027, 0, d, h).getTime(), near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
const trade = (symbol, pnl, d, x) => ({ symbol, pnl, pct: pnl / 2, t0: at(d, 1), t1: at(d), side: 'long', ...x });

test('added money is no profit, and each day counts from the evening before', () => {
  const s = { config: { balance: 1000 }, deposits: [{ t: at(2, 10), v: 500 }], points: [[at(1, 8), 1000], [at(1, 20), 1040], [at(2, 9), 1020], [at(2, 10), 1520], [at(2, 22), 1540], [at(5), 1510]] }, c = curveOf(s, 1560, at(5, 15));
  assert.deepEqual(c.map((p) => p.profit), [0, 40, 20, 20, 40, 10, 60]); near(c[1].pct, 4); near(c.at(-1).pct, 4);
  const d = daysOf(c, [trade('BTCUSDT', 5, 2), trade('ETHUSDT', -2, 2)]); assert.deepEqual(d.map((x) => x.change), [40, 0, 20]); assert.deepEqual(d.map((x) => x.key), ['2027-01-01', '2027-01-02', '2027-01-05']); assert.equal(d[1].trades.length, 2); near(d[2].pct, (20 / 1540) * 100);
  assert.equal(curveOf({ config: { balance: 10 }, points: [[5, 11], [3, 12], [6, NaN]] }, 13, 9).length, 2); assert.equal(dayKey(at(2, 0)), '2027-01-02');
});

test('a long run is thinned without losing its highest and lowest points', () => {
  const c = Array.from({ length: 4000 }, (_, t) => ({ t, profit: Math.sin(t / 50) })); c[1234].profit = 9; c[2345].profit = -9; const d = thin(c, 200);
  assert.ok(d.length <= 401); assert.ok(d.some((p) => p.profit === 9) && d.some((p) => p.profit === -9)); assert.equal(d.at(-1).t, 3999); assert.ok(d.every((p, i) => !i || p.t > d[i - 1].t)); assert.equal(thin(c.slice(0, 100), 200).length, 100);
});

test('coins that are open again', () => {
  const o = openByCoin([{ symbol: 'BTCUSDT', side: 'long', price: 100, qty: 1, v: 5 }, { symbol: 'BTCUSDT', side: 'short', price: 100, qty: 1, v: -1 }, { symbol: 'SOLUSDT', side: 'short', price: 10, qty: 10, v: -3 }], (p) => p.v);
  assert.equal(o.get('BTCUSDT').pnl, 4); assert.equal(o.get('BTCUSDT').pct, 2); assert.equal(o.get('BTCUSDT').list[0].pct, 5);
  assert.deepEqual(againOf([trade('BTCUSDT', 1, 1), trade('BTCUSDT', 1, 2), trade('XRPUSDT', 1, 1)], o), { n: 1, up: 1, down: 0, pnl: 4 }); assert.equal(againOf([trade('XRPUSDT', 1, 1)], o), null);
});

test('by coin', () => {
  const [b, e] = byCoin([trade('BTCUSDT', 10, 1), trade('ETHUSDT', -4, 2), trade('BTCUSDT', -6, 3, { side: 'short' })]);
  assert.deepEqual(b, { symbol: 'BTCUSDT', n: 2, won: 1, pnl: 4, last: at(3), side: 'short', pct: 1 }); assert.equal(e.won, 0);
});
