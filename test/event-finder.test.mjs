// Finding events by itself: the headlines (lib/news.mjs foundStories) and the choices (public/js/event-finder.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { foundStories } from '../lib/news.mjs';
import { pieces, pickTopic } from '../public/js/event-finder.js';
import { pickDay } from '../public/js/move-reasons.js';
import { typeOf, wasBig, bigFor, askFor, WATCH, TYPES, cleanLog, bigMoves, dayOf, unixOf } from '../public/js/event-moves.js';
import { activeEvent } from '../public/js/screener-events.js';

const at = (s) => Date.parse(s) / 1000;
const item = (title, source, when, i) => `<item><title>${title} - ${source}</title><link>https://news.google.com/rss/articles/${i}</link><pubDate>${new Date(when).toUTCString()}</pubDate><source url="https://x.com">${source}</source></item>`;

test('a Google News answer: outlets off the titles, the same story together, the most reported first, only the dates asked for', () => {
  const xml = `<rss><channel>${[item('US bombs targets in Iran after attack on base', 'Reuters', '2027-01-01T10:00:00Z', 1), item('US bombs targets in Iran, oil jumps after attack', 'CNBC', '2027-01-01T12:00:00Z', 2), item('Iran says US bombs hit targets after attack', 'BBC', '2027-01-01T13:00:00Z', 3),
    item('Local bakery opens a second shop downtown', 'The Town Post', '2027-01-01T11:00:00Z', 4), item('US bombs targets in Iran after attack, old', 'AP', '2026-11-01T10:00:00Z', 5)].join('')}</channel></rss>`;
  const s = foundStories(xml, { from: at('2026-12-31T00:00:00Z'), to: at('2027-01-02T00:00:00Z'), now: at('2027-01-02T06:00:00Z') });
  assert.equal(s.length, 2); assert.equal(s[0].outlets, 3); assert.ok(!s[0].title.includes(' - ')); assert.equal(dayOf(s[0].first), '2027-01-01'); assert.equal(s[0].others.length, 2);
  assert.equal(pickTopic('war', s, at('2027-01-02T06:00:00Z')).length, 1);
  assert.equal(pickTopic('bank', s, at('2027-01-02T06:00:00Z')).length, 0);
  assert.equal(pickDay(s, true), s[0]); assert.equal(pickDay([], true), null);
  const day = [{ title: 'Bitcoin slides below $50,000', outlets: 9 }, { title: 'Bitcoin jumps on ETF news', outlets: 3 }, { title: 'Crypto bill passes', outlets: 1 }];
  assert.equal(pickDay(day, true), day[1]); assert.equal(pickDay(day, false), day[0]); assert.equal(pickDay(day.slice(0, 1), true), null);
});

test('what a headline is about', () => {
  const t = { 'Nvidia brings back Jensen Huang as CEO': 'leader', 'Board ousts chief executive': 'leader', 'US declares war on Iran': 'war', 'Russia launches drone attack on Kyiv': 'war', 'Trump announces new tariffs on China': 'trade', 'Trade war worries hit stocks as tariffs rise': 'trade', 'Fed signals rate cuts': 'bank', 'Bitcoin slides below $50,000': 'crypto',
    'Gasoline falls to lowest in three years': 'energy', 'Google unveils new quantum chip': 'tech', 'Price war among carmakers deepens': 'other' };
  for (const [title, type] of Object.entries(t)) assert.equal(typeOf(title), type, title);
  assert.equal(typeOf('Shares jump on strong demand', 'NVDA'), 'company'); assert.equal(typeOf('Prices jump', 'RB=F'), 'energy'); assert.equal(typeOf('Prices jump', '^GSPC'), 'other');
});

test('big enough: 5% for stocks, coins and gas, less for an index, or twice that in a week', () => {
  assert.deepEqual(['NVDA', 'BTC-USD', 'RB=F', '^GSPC', '^VIX'].map(bigFor), [5, 5, 5, 1.5, 5]);
  assert.ok(wasBig([['NVDA', { d1: -5.2, w1: 0 }]])); assert.ok(wasBig([['^GSPC', { d1: 1.6, w1: null }]])); assert.ok(wasBig([['BTC-USD', { d1: 1, w1: -11 }]]));
  assert.ok(!wasBig([['BTC-USD', { d1: 4, w1: 8 }], ['^GSPC', null]]));
  assert.ok(WATCH.every((s) => askFor(s).length > 3)); assert.equal(askFor('ADA-USD'), 'ADA crypto'); assert.equal(askFor('KO'), 'KO stock'); assert.ok(TYPES.energy && TYPES.tech);
});

test('a symbol has to reach its own size', () => {
  const s = Array.from({ length: 80 }, (_, i) => ({ d: dayOf(unixOf('2026-01-01') + i * 86400), c: 100 + (i % 2) * 0.1 })); s.push({ d: dayOf(unixOf(s.at(-1).d) + 86400), c: 104 });
  const now = unixOf(s.at(-1).d) + 86400, run = (k) => bigMoves(new Map([[k, s]]), [], { now, least: bigFor }).length;
  assert.equal(run('NVDA'), 0); assert.equal(run('^GSPC'), 1);
});

test('pieces cover the time once, newest first', () => {
  const p = pieces(0, 25 * 86400, 10); assert.deepEqual(p.map(([a, b]) => [a / 86400, b / 86400]), [[15, 25], [5, 15], [0, 5]]);
});

test('found events keep their mark; the menu\'s latest event is one about everything', () => {
  const l = cleanLog({ items: [{ id: 'auto-2026-12-30-war', name: 'X', type: 'war', date: '2026-12-30', auto: true }, { id: 'b', name: 'Y', date: '2026-12-31', auto: 'yes', symbol: 'nvda' }], symbols: ['NVDA'], gone: ['auto-1', 5] });
  assert.equal(l.items[0].auto, true); assert.ok(!('auto' in l.items[1])); assert.deepEqual(l.gone, ['auto-1']);
  assert.equal(activeEvent([l.items[1], l.items[0]], '', 'all', unixOf('2027-01-01')).id, 'auto-2026-12-30-war');
});
