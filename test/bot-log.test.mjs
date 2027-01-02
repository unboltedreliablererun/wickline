// The bot's live log: which lines matter, what each choice shows, and that routine lines never push out the others.
import test from 'node:test';
import assert from 'node:assert/strict';
import { LOG_VIEWS, levelOf, trimLog, viewOf } from '../public/js/bot-log.js';

const L = { // as the bot writes them
  scan: [['scan', 'BTCUSDT checked: no signal']],
  ordinary: [['still', 'All read: 100 coins in 30s'], ['warn', 'Long BTCUSDT skipped, 20 positions are open already'], ['warn', 'ABCUSDT: too new, not enough candles'], ['warn', 'BTCUSDT: HTTP 500, trying again']],
  important: [['info', 'Started: Supertrend + ADX, 4H'], ['info', 'Stopped'], ['info', 'Added 100 USDT'], ['warn', 'BTCUSDT: long signal missed, the app wasn\'t running when it came'], ['warn', 'Left out, not on Binance Futures: X']],
  trade: [['open', 'Opened long BTCUSDT at 90000'], ['good', 'Closed long BTCUSDT at 95000 (Target)'], ['bad', 'Closed short ETHUSDT at 3100 (Stop)']],
  critical: [['bad', 'BTCUSDT could not be closed, trying again: x'], ['bad', 'The balance is down to 80 USDT, your total loss limit: everything is closed'], ['bad', 'Down 15% today: everything is closed'], ['bad', 'Long BTCUSDT not filled: no margin'],
    ['warn', 'BTCUSDT: the stop order could not be placed, trying again: x'], ['warn', 'BTCUSDT: the demo account holds more than the bot bought. The rest is left alone'], ['warn', 'BTCUSDT: an order without an answer had arrived after all, it was closed again'], ['warn', 'Can\'t compare with the demo account, trying again: x']],
};
const lines = (k) => L[k].map(([kind, text]) => ({ kind, text }));

test('how much each line matters', () => {
  for (const [k, n] of [['scan', 1], ['ordinary', 2], ['important', 3], ['trade', 3], ['critical', 4]]) for (const l of lines(k)) assert.equal(levelOf(l), n, l.text);
});

test('what each choice shows', () => {
  const shown = (v) => Object.keys(L).filter((k) => { const a = lines(k).map(LOG_VIEWS[v].show); assert.ok(a.every((x) => x === a[0])); return a[0]; });
  assert.deepEqual(shown('all'), Object.keys(L)); assert.deepEqual(shown('normal'), ['ordinary', 'important', 'trade', 'critical']); assert.deepEqual(shown('important'), ['important', 'trade', 'critical']);
  assert.deepEqual(shown('trades'), ['trade']); assert.deepEqual(shown('critical'), ['critical']);
});

test('the saved choice, also from the box there was before', () => {
  assert.equal(viewOf({}), 'all'); assert.equal(viewOf({ scans: false }), 'normal'); assert.equal(viewOf({ scans: false, show: 'critical' }), 'critical'); assert.equal(viewOf({ show: 'toString' }), 'all');
});

test('a thousand coin checks push no trade out', () => {
  const feed = [{ kind: 'open', text: 'Opened', n: 0 }];
  for (let n = 1; n <= 1000; n++) { feed.push({ kind: 'scan', text: '', n }); trimLog(feed, { important: 300, other: 400 }); }
  assert.equal(feed.length, 401); assert.equal(feed[0].n, 0); assert.equal(feed[1].n, 601); assert.equal(feed.at(-1).n, 1000);
  const log = Array.from({ length: 10 }, (_, n) => ({ kind: n % 2 ? 'open' : 'warn', text: 'skipped', n })); // newest first
  trimLog(log, { important: 2, other: 3, newest: true }); assert.deepEqual(log.map((l) => l.n), [0, 1, 2, 3, 4]);
});
