// My plans: moving and zooming the chart, and the order and filter of the lists.
import test from 'node:test';
import assert from 'node:assert/strict';
import { shifted, zoomed } from '../public/js/plan-chart.js';
import { PLAN_SORTS, cleanPlan, gainPct, inGroup, planGroups, sortPlans } from '../public/js/option-plan.js';

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`), p = (id, x) => cleanPlan({ id, symbol: 'NVDA', strike: 140, expiry: '2027-12-17', premium: 10, count: 1, ...x });

test('the prices shown never go under zero, and zooming keeps the price under the pointer', () => {
  assert.deepEqual(shifted([10, 20], 5), [15, 25]); const d = shifted([10, 20], -50); assert.ok(d[0] > 0); near(d[1] - d[0], 10);
  const [lo, hi] = zoomed([100, 200], 0.5, 0.25); near(hi - lo, 50); near(lo + (hi - lo) * 0.25, 125); assert.ok(zoomed([10, 20], 1000)[0] > 0 && zoomed([10, 20], 1000)[1] < 1000); assert.ok(zoomed([10, 20], 1e-9)[1] > zoomed([10, 20], 1e-9)[0]);
});

test('what a plan made since it was planned or opened', () => {
  near(gainPct(p('a'), 12, 135), 20); near(gainPct(p('a', { kind: 'covered', basis: 100, strike: 110 }), 5, 110), (5 + 10) / 90 * 100); near(gainPct(p('a', { kind: 'covered', strike: 150 }), 10, 120), 0); near(gainPct(p('a', { kind: 'secured', strike: 110 }), 5, 120), 5); assert.equal(gainPct(p('a'), null, 135), null); assert.equal(gainPct(p('a', { kind: 'covered', basis: 100 }), 5, null), null);
});

test('the orders; what has no figure goes last, and equal ones by expiry', () => {
  const l = [p('a', { expiry: '2027-06-18' }), p('b', { expiry: '2027-03-19', symbol: 'IREN' }), p('c', { bought: true }), p('d', { expiry: '2027-01-15', symbol: 'AMD' })], m = { a: { gain: -20, signs: 0.5 }, b: { gain: 30, signs: 1 }, c: { gain: 5, signs: null }, d: { gain: null, signs: 0 } }, ids = (by) => sortPlans(l, by, (x) => m[x.id]).map((x) => x.id).join('');
  assert.equal(ids('best'), 'bcad'); assert.equal(ids('worst'), 'acbd'); assert.equal(ids('held'), 'cdba'); assert.equal(ids('expiry'), 'dbac'); assert.equal(ids('signs'), 'badc'); assert.equal(ids('stock'), 'dbac'); assert.equal(ids('no such'), ids('held')); assert.ok(Object.keys(PLAN_SORTS).length === 6);
});

test('one stock or one industry', () => {
  const l = [p('a'), p('b', { symbol: 'AMD' }), p('c', { symbol: 'KO' })], ind = (s) => ({ NVDA: 'Semiconductors', AMD: 'Semiconductors' })[s] || '';
  assert.deepEqual(planGroups(l, ind), [['s:AMD', 'AMD'], ['s:KO', 'KO'], ['s:NVDA', 'NVDA'], ['i:Semiconductors', 'Semiconductors (2)']]); assert.deepEqual(planGroups([l[0]], ind), []);
  const on = (g) => l.filter((x) => inGroup(x, g, ind)).map((x) => x.id).join(''); assert.equal(on(''), 'abc'); assert.equal(on('s:KO'), 'c'); assert.equal(on('i:Semiconductors'), 'ab');
});
