// The event log's figures (public/js/event-moves.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closeTime, closesOf, movesAfter, typical, bigMoves, toSymbol, labelOf, cleanLog, isDate, dayOf, unixOf, STARTERS, TYPES, SYMBOLS } from '../public/js/event-moves.js';

const DAY = 86400;
/** Daily closes from a start date; weekends left out unless every. */
const series = (from, closes, every = false) => { const out = []; let t = unixOf(from); for (const c of closes) { while (!every && [0, 6].includes(new Date(t * 1000).getUTCDay())) t += DAY; out.push({ d: dayOf(t), c }); t += DAY; } return out; };
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);

test('a close: New York\'s for stocks, in summer and winter and on short days; midnight UTC for coins', () => {
  assert.equal(closeTime('2025-07-01', 'NVDA'), Date.parse('2025-07-01T20:00:00Z') / 1000);
  assert.equal(closeTime('2025-01-15', '^GSPC'), Date.parse('2025-01-15T21:00:00Z') / 1000);
  assert.equal(closeTime('2025-11-28', 'NVDA'), Date.parse('2025-11-28T18:00:00Z') / 1000);
  assert.equal(closeTime('2025-01-15', 'BTC-USD'), Date.parse('2025-01-16T00:00:00Z') / 1000);
});

test('only finished days count', () => {
  const bars = ['2025-07-01', '2025-07-02'].map((d, i) => ({ time: unixOf(d), close: 100 + i }));
  assert.equal(closesOf(bars, 'NVDA', Date.parse('2025-07-02T19:00:00Z') / 1000).length, 1);
  assert.equal(closesOf(bars, 'NVDA', Date.parse('2025-07-02T20:00:00Z') / 1000).length, 2);
});

test('without a time: from the last close before the date, also over a weekend', () => {
  const c = series('2025-06-02', [100, 100, 100, 100, 100, 90, 95, 99, 101, 103, 110]); // Friday the 6th is the fifth, Monday the 9th closes at 90
  const m = movesAfter(c, 'NVDA', { date: '2025-06-07', t: null }, unixOf('2025-06-17')); // a Saturday
  near(m.d1, -10); near(m.w1, 3); near(m.low, -10); near(m.high, 10);
  assert.equal(m.back, 5); // Thursday the 12th
  assert.equal(m.m1, null); assert.equal(m.m3, null);
});

test('with a time: news after the close counts from that day\'s close, news before it from the day before', () => {
  const c = series('2025-04-01', [100, 110, 99, 90]);
  const at = (x) => movesAfter(c, 'NVDA', { date: '2025-04-02', t: Date.parse(x) / 1000 }, unixOf('2025-04-08'));
  near(at('2025-04-02T20:05:00Z').d1, -10);
  near(at('2025-04-02T15:00:00Z').d1, 10);
});

test('not lower at first, still lower, and no price from before', () => {
  assert.equal(movesAfter(series('2025-06-02', [100, 101, 102]), 'NVDA', { date: '2025-06-03', t: null }).back, 0);
  assert.equal(movesAfter(series('2025-06-02', [100, 91, 92]), 'NVDA', { date: '2025-06-03', t: null }).back, null);
  assert.equal(movesAfter(series('2025-06-02', [100, 91, 92]), 'NVDA', { date: '2001-09-11', t: null }), null);
  assert.equal(movesAfter(series('2025-06-02', [100, 91, 92]), 'NVDA', { date: '2026-06-03', t: null }), null);
});

test('what events have in common', () => {
  assert.deepEqual(typical([3, null, -1, 5, 1]), { n: 4, mid: 2, up: 3, min: -1, max: 5 });
  assert.equal(typical([null, NaN]), null);
});

test('big moves: unusual for that symbol, without an event near them', () => {
  const calm = Array.from({ length: 80 }, (_, i) => 100 + (i % 2)), c = [...calm, 130, 131];
  const s = series('2025-01-01', c, true), now = unixOf(s.at(-1).d) + 2 * DAY, day = s[80].d, prices = new Map([['BTC-USD', s]]);
  const found = bigMoves(prices, [], { now });
  assert.equal(found.length, 1); assert.equal(found[0].d, day); assert.ok(found[0].moves[0].pct > 25);
  assert.equal(bigMoves(prices, [{ date: dayOf(unixOf(day) - DAY) }], { now }).length, 0);
});

test('what is typed becomes a symbol', () => {
  assert.deepEqual(['btc', 'ETHUSDT', 'BINANCEF:SOLUSDT', 'nvda', 'gold', 'YAHOO:BRK-B', '^vix', 'BTC-USD', '<b>', ''].map(toSymbol), ['BTC-USD', 'ETH-USD', 'SOL-USD', 'NVDA', 'GC=F', 'BRK-B', '^VIX', 'BTC-USD', '', '']);
  assert.equal(labelOf('BTC-USD'), 'BTC'); assert.equal(labelOf('^GSPC'), 'S&P 500');
});

test('the events it starts with are valid, and a log from a file is made safe', () => {
  assert.equal(cleanLog({ items: STARTERS, symbols: SYMBOLS }).items.length, STARTERS.length);
  assert.ok(STARTERS.every((e) => isDate(e.date) && Object.hasOwn(TYPES, e.type)));
  assert.equal(cleanLog([]), null); assert.equal(cleanLog({}), null);
  const l = cleanLog({ items: [{ id: 'a', name: 'X', date: '2025-02-30' }, { id: 'b', name: ' War ', type: 'toString', date: '2025-02-03', link: 'javascript:alert(1)', symbol: 'btc', t: 'x' }, { id: 'b', name: 'twice', date: '2025-02-03' }], symbols: ['<x>', 'nvda', 'NVDA'] });
  assert.deepEqual(l, { items: [{ id: 'b', name: 'War', type: 'other', date: '2025-02-03', t: null, note: '', link: '', symbol: 'BTC-USD' }], symbols: ['NVDA'] });
});
