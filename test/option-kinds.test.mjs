// The option strategies: what each makes and loses in a plan, and the practice account with sold options and shares.
import test from 'node:test';
import assert from 'node:assert/strict';
import { KINDS, kindOf } from '../public/js/option-kinds.js';
import { alertOf, cleanPlan, evenAt, resultAt, signs, sums } from '../public/js/option-plan.js';
import { FEE, cleanAccount, fill, mark, moneyOf, newAccount, pctOf, place, profitOf, refusal, settle, totals } from '../public/js/option-practice.js';

const NOW = Date.parse('2027-01-05T16:00:00Z'), near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} is not ${b}`);
const plan = (kind, x) => cleanPlan({ id: 'a', symbol: 'IREN', kind, strike: 15, expiry: '2027-02-05', premium: 0.5, count: 1, money: 4000, basis: 12, ...x });

test('plans from before keep their strategy, and a wrong type is put right', () => {
  assert.equal(kindOf({ type: 'P' }), 'put'); assert.equal(kindOf({ type: 'C' }), 'call'); assert.equal(kindOf({ kind: 'toString' }), 'call');
  assert.equal(plan('covered', { type: 'P' }).type, 'C'); assert.equal(plan('secured').basis, 0); assert.equal(plan('covered').gain, 50); assert.equal(plan('covered', { loss: 300 }).loss, 300); assert.equal(plan('call').gain, 100);
});

test('each strategy at expiry, by hand, and its break-even and limits', () => {
  const at = (kind, price, x) => resultAt(plan(kind, x), price, 0, 0.9).gain;
  near(at('call', 20), 450); near(at('put', 10), 450); near(at('covered', 20), 350); near(at('covered', 10), -150); near(at('secured', 20), 50); near(at('secured', 10), -450); near(at('protect', 20, { strike: 11 }), 750); near(at('protect', 5, { strike: 11 }), -150);
  for (const k of Object.keys(KINDS)) { const p = plan(k, k === 'protect' ? { strike: 11 } : {}), s = sums(p, 12, NOW / 1000); near(resultAt(p, s.even, 0, 0.9).gain, 0); near(evenAt(p, 0, 0.9), s.even, 1e-3); if (s.most != null) near(Math.max(at(k, 0.0001), at(k, 1000)), s.most, 0.02); near(-Math.min(at(k, 0.0001, { strike: p.strike }), at(k, 1000, { strike: p.strike }), at(k, p.strike, { strike: p.strike })), s.least, 0.02); }
  const c = sums(plan('covered'), 12, NOW / 1000); near(c.cost, 1150); near(c.income, 0.5 / 12 * 100); assert.ok(c.chance > 50 && c.past < 50); assert.equal(sums(plan('covered', { basis: 30 }), 12, NOW / 1000).chance, 0); near(sums(plan('covered', { basis: 0 }), 12, NOW / 1000).even, 11.5);
});

test('what to check before selling, and the alerts of a sold one', () => {
  const closes = [{ d: '2027-01-04', c: 12 }], ok = (p, m) => Object.fromEntries(signs(p, closes, m).map((x) => [x.id, x.ok]));
  assert.equal(ok(plan('covered'), {}).report, null); assert.deepEqual(signs(plan('protect'), closes), []);
  const good = signs(plan('covered', { expiry: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10) }), closes, { report: false, dear: 'normal' }); assert.ok(good.every((x) => x.ok)); assert.equal(alertOf(plan('covered', { alert: true }), good).key, 'signs');
  assert.equal(ok(plan('covered', { basis: 16 })).keep, false); assert.equal(ok(plan('secured', { strike: 50 })).money, false); assert.equal(ok(plan('secured', { strike: 50 })).room, false); assert.equal(ok(plan('secured', { strike: 10 }), { report: true, dear: 'cheap' }).report, false);
  const held = plan('covered', { alert: true, bought: true }), say = (v, price) => alertOf(held, [], v, price).key; assert.equal(say(0.2, 12), 'gain'); assert.equal(say(1.1, 14), 'loss'); assert.equal(say(0.6, 15.5), 'strike'); assert.equal(say(0.6, 14), '');
  assert.equal(alertOf(plan('secured', { alert: true, bought: true, strike: 10 }), [], 0.6, 9.5).key, 'strike');
});

const order = (kind, x) => ({ id: 'o', side: 'buy', symbol: 'IREN', kind, strike: 15, expiry: '2027-02-05', count: 1, limit: 0.5, at: 1, spot: 12, ...x }), q = (x) => ({ bid: 0.5, ask: 0.6, spot: 12, state: 'REGULAR', ...x });
const open = (kind, x) => fill(place(newAccount(4000, 1), order(kind, x)), 'o', q(), NOW);

test('practice: a covered call buys shares, sells at the bid and is bought back at the ask', () => {
  const a = open('covered'), t = totals(a); assert.equal(a.open[0].paid, 0.5); near(t.cash, 4000 - 1200 + 50 - FEE); near(t.total, 4000 - 10 - FEE); near(moneyOf(a.open[0]), 1150 + FEE);
  assert.equal(fill(place(newAccount(4000, 1), order('covered', { limit: 0.55 })), 'o', q(), NOW), null); assert.equal(fill(place(newAccount(4000, 1), order('covered')), 'o', q({ spot: null }), NOW), null);
  const back = place(a, order('covered', { id: 'c', side: 'sell', of: 'o', limit: 0.3 })); assert.equal(fill(back, 'c', q({ ask: 0.4 }), NOW), null);
  const z = fill(back, 'c', q({ bid: 0.1, ask: 0.2, spot: 13 }), NOW); near(profitOf(z.closed[0]), 30 + 100 - 2 * FEE); near(totals(z).total, 4000 + 130 - 2 * FEE); near(totals(z).cash, totals(z).total);
  near(totals(mark(a, 'o', q({ ask: 1, spot: 14 }))).total, 4000 + 200 - 50 - FEE);
});

test('practice: a cash-secured put sets the cash aside', () => {
  const a = open('secured', { strike: 10 }), t = totals(a); near(t.cash, 4050 - FEE); near(t.aside, 1000); near(t.free, 3050 - FEE); near(t.worth, -60);
  assert.match(refusal(a, order('secured', { id: 'x', strike: 40 })), /free/); assert.equal(refusal(a, order('secured', { id: 'x', strike: 20 })), ''); assert.match(refusal(newAccount(4000, 1), order('covered', { spot: 60 })), /free/); assert.match(refusal(newAccount(4000, 1), order('covered', { spot: null })), /price/);
});

test('practice: at expiry the strike decides', () => {
  const after = Date.parse('2027-02-06T00:00:00Z'), end = (a, c) => settle(a, () => [{ d: '2027-02-05', c }], after).closed[0];
  near(profitOf(end(open('covered'), 20)), 350 - FEE); near(profitOf(end(open('covered'), 10)), -150 - FEE); near(profitOf(end(open('secured', { strike: 10 }), 12)), 50 - FEE); near(profitOf(end(open('secured', { strike: 10 }), 8)), -150 - FEE); assert.ok(pctOf(end(open('covered'), 20)) > 30);
  const p = fill(place(newAccount(4000, 1), order('protect', { strike: 11, limit: 0.6 })), 'o', q(), NOW); near(profitOf(end(p, 5)), -160 - FEE);
});

test('kept and read back as it was; shares without a price are left out', () => {
  for (const k of ['covered', 'secured', 'protect']) { const a = open(k, { strike: 11, limit: k === 'protect' ? 0.6 : 0.5 }); assert.deepEqual(cleanAccount(JSON.parse(JSON.stringify(a))), a); }
  const a = open('covered'); assert.equal(cleanAccount({ ...a, open: [{ ...a.open[0], spot: null }] }).open.length, 0);
});
