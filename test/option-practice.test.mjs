// The practice account of "My plans": fills, fees, settling and what is refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FEE, cancel, cleanAccount, fill, inHours, mark, newAccount, pctOf, place, profitOf, record, refusal, settle, totals, trades } from '../public/js/option-practice.js';

const OPEN = Date.parse('2027-01-05T16:00:00Z'), SHUT = Date.parse('2027-01-02T16:00:00Z'); // Tuesday 11:00 and a Saturday in New York
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);
const order = (x) => ({ id: 'o1', side: 'buy', symbol: 'NVDA', type: 'C', strike: 140, expiry: '2027-12-17', count: 1, limit: 20.5, at: 1, gain: 100, loss: 50, alert: true, ...x });
const q = (x) => ({ bid: 19.5, ask: 20.5, spot: 135, state: 'REGULAR', ...x });
const bought = () => fill(place(newAccount(4000, 1), order()), 'o1', q(), OPEN);

test('market hours: from 20 minutes after the open to the close, New York time, summer and winter', () => {
  assert.equal(inHours(OPEN), true); assert.equal(inHours(SHUT), false);
  assert.equal(inHours(Date.parse('2027-01-05T14:49:00Z')), false); assert.equal(inHours(Date.parse('2027-01-05T14:50:00Z')), true); assert.equal(inHours(Date.parse('2027-01-05T21:00:00Z')), false);
  assert.equal(inHours(Date.parse('2027-07-06T13:50:00Z')), true); assert.equal(inHours(Date.parse('2027-07-06T20:00:00Z')), false);
  assert.equal(trades(q({ state: 'CLOSED' }), OPEN), false); // a holiday
});

test('buys at the ask, sells at the bid, with a fee each way', () => {
  const waiting = place(newAccount(4000, 1), order());
  near(totals(waiting).held, 2050 + FEE); near(totals(waiting).total, 4000);
  assert.equal(fill(waiting, 'o1', q(), SHUT), null); assert.equal(fill(waiting, 'o1', q({ ask: 20.6 }), OPEN), null); assert.equal(fill(waiting, 'o1', q({ ask: null }), OPEN), null);
  assert.equal(fill(waiting, 'o1', q({ ask: 20 }), OPEN).open[0].paid, 20); // never more than the ask
  const a = bought(), t = totals(a);
  assert.equal(a.orders.length, 0); near(t.cash, 4000 - 2050 - FEE); near(t.worth, 1950); near(t.result, -100 - FEE);
  const selling = place(a, order({ id: 's1', side: 'sell', of: 'o1', limit: 30 }));
  assert.equal(fill(selling, 's1', q({ bid: 29 }), OPEN), null); assert.equal(fill(selling, 's1', q({ bid: 0 }), OPEN), null);
  const z = fill(selling, 's1', q({ bid: 31, ask: 32, spot: 150 }), OPEN);
  assert.equal(z.open.length, 0); near(profitOf(z.closed[0]), 3100 - 2050 - 2 * FEE); near(totals(z).total, 4000 + 1050 - 2 * FEE);
  const r = record(z); assert.equal(r.n, 1); assert.equal(r.won, 100); near(r.fees, 2 * FEE); near(r.pct, pctOf(z.closed[0])); near(r.stock, (150 / 135 - 1) * 100);
});

test('sells a part, and keeps the rest', () => {
  const a = fill(place(newAccount(9000, 1), order({ count: 3 })), 'o1', q(), OPEN), z = fill(place(a, order({ id: 's', side: 'sell', of: 'o1', count: 2, limit: 1 })), 's', q(), OPEN);
  assert.equal(z.open[0].count, 1); assert.equal(z.closed[0].count, 2); near(totals(z).total, 9000 - 300 - 5 * FEE);
});

test('refuses what the money or the position does not allow', () => {
  const a = newAccount(4000, 1);
  assert.equal(refusal(a, order()), ''); assert.match(refusal(a, order({ count: 2 })), /free/); assert.match(refusal(a, order({ count: 1.5 })), /whole/); assert.match(refusal(a, order({ limit: 0 })), /limit/);
  assert.match(refusal(place(a, order()), order({ id: 'o2' })), /free/); assert.equal(refusal(cancel(place(a, order()), 'o1'), order()), ''); // money held for a waiting order
  const b = bought(), sell = order({ id: 's', side: 'sell', of: 'o1' });
  assert.equal(refusal(b, sell), ''); assert.match(refusal(place(b, sell), { ...sell, id: 's2' }), /0 at most/); assert.match(refusal(b, { ...sell, of: 'zz' }), /no longer/);
});

test('an expired option settles at the expiry day\'s close, once that is known', () => {
  const a = place(bought(), order({ id: 's', side: 'sell', of: 'o1', limit: 99 })), after = Date.parse('2027-12-18T00:00:00Z'), to = (d, c) => () => [{ d: '2027-12-16', c: 500 }, { d, c }];
  assert.equal(settle(a, to('2027-12-17', 170), OPEN), a); assert.equal(settle(a, () => undefined, after).open.length, 1); assert.equal(settle(a, () => [{ d: '2027-12-16', c: 170 }], after).open.length, 1);
  const won = settle(a, to('2027-12-17', 170), after); assert.equal(won.orders.length, 0); near(won.closed[0].got, 30); near(profitOf(won.closed[0]), 3000 - 2050 - FEE);
  const lost = settle(a, to('2027-12-17', 130), after); near(pctOf(lost.closed[0]), -100); near(totals(lost).total, 4000 - 2050 - FEE);
});

test('marks: a bid of 0 counts, no quotes at all keep the last one', () => {
  const a = bought();
  assert.equal(mark(a, 'o1', { bid: 0, ask: 0.05 }).open[0].mark, 0); assert.equal(mark(a, 'o1', { bid: null, ask: null, last: 3 }).open[0].mark, 19.5);
});

test('an account from storage or a file is made safe', () => {
  for (const x of [null, 1, [], {}, { start: -5 }]) assert.equal(cleanAccount(x), null);
  const a = bought(); assert.deepEqual(cleanAccount(JSON.parse(JSON.stringify(a))), a);
  const b = cleanAccount({ start: 100, orders: [order({ side: 'sell', of: 'gone' }), 5], open: [{ ...a.open[0], paid: 'x' }, a.open[0], a.open[0]], closed: [{}] });
  assert.equal(b.orders.length, 0); assert.equal(b.open.length, 1); assert.equal(b.closed.length, 0);
});
