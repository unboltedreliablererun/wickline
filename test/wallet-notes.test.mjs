// The wallet's yearly MP2 reminder, and IBKR's holdings at live prices.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanMp2, reminderOf } from '../public/js/wallet-mp2.js';
import { atPrices, weekdaysSince } from '../public/js/wallet-ibkr.js';

const mp2 = (remind, a = {}) => cleanMp2({ accounts: [{ id: 'a', name: 'One', start: '2025-03', paid: { '2025-03': 500, '2026-02': 500 }, years: { 2025: { rate: 7.1 } }, ...a }], remind });
const at = (d) => new Date(`${d}T09:00:00`);

test('the reminder is made safe, and off until it is switched on', () => {
  assert.deepEqual(mp2(undefined).remind, { on: false, day: '03-01', told: null }); assert.deepEqual(mp2({ on: 1, day: '13-40', told: 'x' }).remind, { on: false, day: '03-01', told: null });
  assert.equal(reminderOf(mp2({ on: false, day: '02-15' }), at('2027-02-20')).say, false);
});

test('said from the chosen day on, once a week, until the rate is in', () => {
  const r = (told, d, a) => reminderOf(mp2({ on: true, day: '02-15', told }, a), at(d));
  assert.equal(r(null, '2027-02-14').say, false); assert.equal(r(null, '2027-02-14').next, '2027-02-15');
  assert.equal(r(null, '2027-02-15').say, true); assert.equal(r(null, '2027-02-15').year, 2026); assert.equal(r(null, '2027-06-01').say, true); // the PC was off that day
  assert.equal(r('2027-02-15', '2027-02-21').say, false); assert.equal(r('2027-02-15', '2027-02-22').say, true); assert.equal(r('2026-02-15', '2027-02-15').say, true);
  const done = r(null, '2027-02-20', { years: { 2026: { amount: 900 } } }); assert.equal(done.say, false); assert.equal(done.next, '2028-02-15');
});

test('only for years an account had savings in', () => {
  assert.equal(reminderOf(mp2({ on: true, day: '02-15' }, { start: '2027-01', paid: { '2027-01': 500 }, years: {} }), at('2027-03-01')).due, false);
  assert.equal(reminderOf(mp2({ on: true, day: '02-15' }, { start: '2020-01', paid: { '2020-01': 500 }, years: {} }), at('2027-03-01')).due, false); // matured in 2025
  assert.equal(reminderOf(cleanMp2({ accounts: [], remind: { on: true } }), at('2027-03-02')).say, false);
});

test('holdings at live prices; a split or a foreign stock stays as reported', () => {
  const p = (symbol, x) => ({ symbol, kind: 'STK', currency: 'USD', qty: 10, price: 100, value: 1000, gain: 50, ...x });
  const r = atPrices({ positions: [p('NVDA'), p('BRK B'), p('SPLIT'), p('SAP', { currency: 'EUR' }), p('OPT', { kind: 'OPT' })] }, new Map([['NVDA', 110], ['BRK-B', 95], ['SPLIT', 10], ['SAP', 120], ['OPT', 1]]));
  assert.equal(r.n, 2); assert.ok(Math.abs(r.change - 50) < 1e-9); assert.equal(Math.round(r.positions[0].value), 1100); assert.equal(Math.round(r.positions[0].gain), 150); assert.equal(r.positions[2].live, undefined);
});

test('weekdays a report is behind', () => {
  assert.equal(weekdaysSince('2026-12-31', at('2027-01-02')), 1); assert.equal(weekdaysSince('2026-12-31', at('2027-01-04')), 1); assert.equal(weekdaysSince('2026-12-24', at('2027-01-02')), 6);
});
