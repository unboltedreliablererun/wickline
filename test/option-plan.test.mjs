// The sums and signs of an option plan (public/js/option-plan.js), against the server's own Black-Scholes (lib/options.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alertOf, cleanPlan, cleanPlans, lowOf, outcomes, pastMoves, signs, sums, valueAt, versusFor, volatilityOf } from '../public/js/option-plan.js';
import { blackScholes } from '../lib/options.mjs';
import { dayOf, unixOf } from '../public/js/event-moves.js';

const now = unixOf('2027-01-04') + 15 * 3600, near = (a, b, e = 0.01) => assert.ok(Math.abs(a - b) < e, `${a} is not ${b}`);
const plan = (x = {}) => cleanPlan({ id: 'a', symbol: 'nvda', type: 'C', strike: 140, expiry: '2027-12-17', premium: 20, count: 1, money: 4000, low: 117, ...x });
const days = (c, from = '2025-01-01') => c.map((v, i) => ({ d: dayOf(unixOf(from) + i * 86400), c: v }));

test('a plan is made safe, and nothing needed can be missing', () => {
  const p = plan(); assert.equal(p.symbol, 'NVDA'); assert.equal(p.versus, 'SMH'); assert.equal(versusFor('KO'), 'QQQ'); assert.equal(versusFor('ETH-USD'), 'BTC-USD');
  for (const x of [{ strike: 0 }, { premium: '' }, { expiry: '2027-02-30' }, { symbol: '<b>' }, { id: '' }]) assert.equal(plan(x), null, JSON.stringify(x));
  assert.equal(plan({ type: 'x', count: -5, loss: 900 }).loss, 100); assert.equal(cleanPlans('x'), null); assert.equal(cleanPlans([p, p, null]).length, 1);
});

test('the value agrees with the option chain\'s', () => {
  for (const [type, S, K, d, iv] of [['C', 135, 140, 347, 0.5], ['P', 135, 120, 100, 0.6], ['C', 50000, 60000, 180, 0.45]]) near(valueAt({ type, strike: K, price: S, days: d, iv }), blackScholes({ type, S, K, T: d / 365, r: 0.04, iv }).price, S * 1e-5);
  near(volatilityOf({ type: 'C', strike: 140, price: 135, days: 347, premium: valueAt({ type: 'C', strike: 140, price: 135, days: 347, iv: 0.5 }) }), 0.5, 1e-4);
  assert.equal(volatilityOf({ type: 'C', strike: 100, price: 135, days: 30, premium: 20 }), null);
  assert.equal(valueAt({ type: 'P', strike: 140, price: 135, days: 0 }), 5);
});

test('cost, break-even and what it needs', () => {
  const s = sums(plan(), 135, now); assert.equal(s.cost, 2000); assert.equal(s.share, 50); assert.equal(s.even, 160); near(s.need, 18.52); assert.ok(s.chance > 15 && s.chance < 45, `chance ${s.chance}`); assert.equal(s.days, 348);
  const put = sums(plan({ type: 'P', strike: 120, premium: 10 }), 135, now); assert.equal(put.even, 110); near(put.need, -18.52);
  assert.equal(sums(plan({ symbol: 'BTC', strike: 60000, premium: 5000, count: 0.1 }), 49000, now).cost, 500);
});

test('outcomes: nothing left under the strike, even at break-even', () => {
  const o = outcomes(plan(), 135, now), at = (m) => o.find((x) => x.move === m); assert.equal(at(-20).end, -100); near(o.find((x) => x.even).end, 0, 1); assert.ok(at(40).end > 100); assert.ok(at(0).half < 0 && at(0).half > at(-20).half);
});

test('how often it moved that much before', () => {
  const up = days(Array.from({ length: 400 }, (_, i) => 100 * 1.001 ** i)); assert.equal(pastMoves(up, 9, 100).all.hit, 100); assert.equal(pastMoves(up, 12, 100).all.hit, 0); assert.equal(pastMoves(up, -5, 100).all.hit, 0); assert.equal(pastMoves(up, 9, 100).all.n, 300); assert.equal(pastMoves(up, 9, 100).low.n, 0);
  assert.equal(pastMoves(up, 9, 1000).all.hit, null);
});

test('the signs, and one alert each time', () => {
  const fall = [...Array(60).fill(200), ...Array.from({ length: 40 }, (_, i) => 200 - i * 2)], ok = (p, c, v) => Object.fromEntries(signs(p, days(c), v && days(v)).map((x) => [x.id, x.ok]));
  assert.deepEqual(ok(plan(), fall, fall), { low: true, m50: false, versus: false, jump: true, cost: false });
  const good = [...Array(60).fill(120), ...Array.from({ length: 40 }, (_, i) => 120 + i)], cheap = plan({ money: 40000 });
  assert.deepEqual(ok(cheap, good, good), { low: true, m50: true, versus: true, jump: true, cost: true }); assert.equal(ok(cheap, [...good, 180, 170], good).jump, false); assert.equal(ok(cheap, good, null).versus, null);
  const p = { ...cheap, alert: true }; assert.equal(alertOf(p, signs(p, days(good), days(good))).key, 'signs'); assert.equal(alertOf(p, signs(p, days(fall), days(good))).key, ''); assert.equal(alertOf({ ...p, alert: false }, []), null);
  const b = { ...p, bought: true }; assert.equal(alertOf(b, [], 41).key, 'gain'); assert.equal(alertOf(b, [], 9).key, 'loss'); assert.equal(alertOf(b, [], 25).key, ''); assert.equal(alertOf(b, [], null), null);
  assert.equal(lowOf(days([50, ...Array(60).fill(90), 80])), 80);
});
