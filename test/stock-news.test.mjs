// Big news about single stocks (public/js/stock-news.js) and the jump that hasn't held (lib/screener.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { kindOf, names, bigNews, newsTag } from '../public/js/stock-news.js';
import { fallFacts, markFallen } from '../lib/screener.mjs';
import { jumpTag } from '../public/js/screener.js';

test('what kind of news a headline is', () => {
  const t = { 'Nvidia brings back Jensen Huang as CEO': 'leader', 'Intel names new chief executive': 'leader', 'AMD to acquire AI startup for $5 billion': 'deal', 'Apple announces $110 billion share buyback': 'buyback', 'DOJ opens antitrust probe into Nvidia': 'probe',
    'Nvidia beats estimates, raises guidance': 'earnings', 'Goldman downgrades Intel to sell': 'rating' };
  for (const [title, id] of Object.entries(t)) assert.equal(kindOf(title)?.[0], id, title);
  for (const x of ['Should you buy Nvidia before earnings?', '3 stocks to buy now', 'Nvidia shares edge higher', 'What to expect from Micron results']) assert.equal(kindOf(x), null, x);
});

test('whose news it is', () => {
  assert.ok(names('Nvidia brings back its CEO', 'NVDA', 'NVIDIA Corporation')); assert.ok(names('NVDA: new chief', 'NVDA', '')); assert.ok(names('Advanced Micro Devices names CFO', 'AMD', 'Advanced Micro Devices, Inc.'));
  assert.ok(!names('Intel names CEO', 'NVDA', 'NVIDIA Corporation')); assert.ok(!names('Metal prices jump', 'META', 'Meta Platforms, Inc.')); assert.ok(!names('All eyes on F', 'F', 'Ford Motor Company'));
});

test('only the last 7 days, newest first, and the tag names the most reported one', () => {
  const now = 1_800_000_000, s = (title, days, n) => ({ title, t: now - days * 86400, source: 'Reuters', link: title, sources: Array(n).fill({}) });
  const list = bigNews([s('Nvidia names new CEO', 2, 9), s('Nvidia upgraded to buy', 1, 1), s('Nvidia names new CFO', 9, 9), s('Intel names new CEO', 1, 9)], 'NVDA', 'NVIDIA Corp', now);
  assert.deepEqual(list.map((x) => x.id), ['rating', 'leader']); assert.ok(newsTag(list).includes('News: CEO or leadership')); assert.equal(newsTag([]), '');
});

test('a jump of 8% or more stays until five closes in a row hold it', () => {
  const calm = Array.from({ length: 90 }, () => 100), at = (...tail) => fallFacts([...calm, ...tail]).jump;
  assert.equal(at(101), null);
  assert.deepEqual(at(110, 109), { ago: 1, pct: 10, held: false });
  assert.equal(at(110, 111, 112, 110, 113).held, false); assert.equal(at(110, 111, 112, 110, 113, 114).held, true);
  assert.equal(at(110, 111, 105, 111, 112, 113, 114, 115).held, true);
  assert.equal(at(110, ...Array(45).fill(100)), null);
  const r = { s: 'X', h52: -40, d50: -3, ind: 'Chips', facts: fallFacts([...calm, 110, 104]) }; markFallen([r]);
  assert.deepEqual(r.fall.jump, { ago: 1, pct: 10 });
  assert.ok(jumpTag(r, [], []).includes('Jumped +10%, not held')); assert.ok(jumpTag(r, [{ title: 'X names CEO', t: Date.now() / 1000 - 86400 }], []).includes('Jumped on news +10%')); assert.equal(jumpTag({ fall: {} }, [], []), '');
});
