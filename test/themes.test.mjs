// The screener's "Big themes": links, unusual days and jumps from prices alone, a stock's place, and the headline for a day.
import test from 'node:test';
import assert from 'node:assert/strict';
import { jumpsOf, linkScores, movesOf, pulseOf, shocksOf } from '../lib/market-themes.mjs';
import { THEMES, fitsTheme, heardOf, jumpsNow, partsOf, placeAll, placeIn, standOf, themeNews, viewsOf, yearOf } from '../public/js/themes.js';
import { applyScreen } from '../public/js/screener.js';
import { pickStock, reasonKind, searchFor, shortName } from '../public/js/move-reasons.js';
import { bigNews } from '../public/js/stock-news.js';
import { typeOf } from '../public/js/event-moves.js';

const N = 200, AI = THEMES.find((t) => t.id === 'ai'), WAR = THEMES.find((t) => t.id === 'war');
/** A made-up market: 8 industries of 6 stocks; extra(s, ind, i) adds to a day's move. */
function market(extra = () => 0) {
  let seed = 3; const R = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5), mk = Array.from({ length: N }, () => R() * 0.02), S = new Map(), info = new Map();
  for (let g = 0; g < 8; g++) for (let k = 0; k < 6; k++) { const s = `G${g}S${k}`; let c = 100; info.set(s, { ind: `Ind ${g}`, sec: `Sec ${g % 3}` }); S.set(s, { times: Array.from({ length: N }, (_, i) => (20000 + i) * 86400 + 52200), closes: Array.from({ length: N }, (_, i) => (c *= Math.exp(mk[i] + R() * 0.02 + extra(s, g, i)))) }); }
  return { S, info, mk, R };
}

test('the link leaves the market out, needs enough days, and compares a leader with the others', () => {
  const { S, mk, R } = market(), ai = mk.map(() => R() * 0.02), M = [...S.keys()], add = (s, f, k = N) => { let c = 100; S.set(s, { times: Array.from({ length: k }, (_, i) => (20000 + N - k + i) * 86400 + 52200), closes: Array.from({ length: k }, (_, i) => (c *= Math.exp(f(N - k + i)))) }); };
  for (const s of AI.leaders) add(s, (i) => mk[i] + ai[i] + R() * 0.01 + (i > N - 22 ? 0.01 : 0));
  add('CAT', (i) => mk[i] + ai[i] * 0.7 + R() * 0.014); add('ANTI', (i) => mk[i] - ai[i]); add('NEW', (i) => ai[i], 50);
  const mv = movesOf(S), l = linkScores(mv, AI.leaders, M); assert.ok(l.get('CAT') > 50, l.get('CAT')); assert.ok(l.get('ANTI') < -60); assert.ok(l.get('NVDA') > 70 && l.get('NVDA') < 100); assert.equal(l.has('NEW'), false); assert.equal(linkScores(new Map(), AI.leaders, []).size, 0);
  const p = pulseOf(mv, AI.leaders, M); assert.ok(p.month > 10 && p.times > 2, JSON.stringify(p)); assert.equal(pulseOf(mv, ['X', 'Y', 'Z'], M), null);
});

test('a day on which several industries move is found, with a stock elsewhere that moved too', () => {
  const day = 190, { S, info } = market((s, g, i) => (i === day ? (g === 0 || g === 1 ? 0.06 : g === 2 ? -0.07 : s === 'G5S3' ? 0.12 : 0) : i === day + 1 && g === 0 ? 0.03 : 0)), x = shocksOf(movesOf(S), info);
  assert.equal(x.length, 1); assert.equal(x[0].d, new Date((20000 + day) * 86400000).toISOString().slice(0, 10)); assert.deepEqual(x[0].groups.map((g) => g.up), [true, true, false]); assert.equal(x[0].groups[2].g, 'Ind 2');
  assert.ok(x[0].stocks.G5S3[0] > 9); assert.equal(x[0].stocks.G4S1, undefined); assert.ok(x[0].stocks.G0S0[1] > 0); assert.equal(Object.keys(x[0].stocks).length, 19);
  const calm = market(); assert.deepEqual(shocksOf(movesOf(calm.S), calm.info), []); assert.deepEqual(shocksOf(new Map(), new Map()), []);
});

test('a single stock\'s jump, what its industry did, and today\'s from the live prices', () => {
  const { S, info } = market((s, g, i) => (i === 195 ? (s === 'G1S0' ? 0.22 : g === 1 ? 0.03 : 0) : 0)), j = jumpsOf(movesOf(S), info);
  assert.deepEqual(j.map((x) => x.s), ['G1S0']); assert.ok(j[0].pct > 20 && j[0].peers > 1.5);
  const rows = [{ s: 'G1S0', m: 5e9, c: 12 }, { s: 'MRNA', m: 2e10, c: 31, ind: 'Biotechnology' }, { s: 'TINY', m: 1e8, c: 90 }]; assert.deepEqual(jumpsNow({ jumps: [{ s: 'G1S0', d: '2026-12-31', pct: 20 }] }, rows, '2027-01-02').map((x) => x.s), ['MRNA', 'G1S0']);
});

test('no stock is twice in a theme; places, parts and order', () => {
  for (const t of THEMES) { const all = t.parts.flatMap((p) => Object.keys(p.stocks)); assert.equal(new Set(all).size, all.length, t.id); assert.ok(t.leaders.length >= 3 && t.leaders.every((s) => all.includes(s)) && t.about && t.parts.every((p) => p.why && Object.values(p.stocks).every(Boolean)), t.id); }
  assert.equal(placeIn(AI, { s: 'CAT' }).part, 'generators'); assert.equal(placeIn(AI, { s: 'NVDA' }).tech, true); assert.equal(placeIn(AI, { s: 'GLW' }).tech, false); assert.equal(placeIn(WAR, { s: 'DAL' }).hurt, true);
  assert.equal(placeIn(WAR, { s: 'X' }, 55).part, 'with'); assert.equal(placeIn(WAR, { s: 'X' }, -55).part, 'against'); assert.equal(placeIn(WAR, { s: 'X' }, 30), null);
  const data = { themes: { war: { pulse: { month: 12, times: 2.5 }, links: { FOO: 60 } }, ai: { pulse: { month: -1, times: -0.2 } } }, shocks: [{ d: '2026-12-18', n: 3, groups: [{ g: 'Oil', pct: 6, up: true }, { g: 'Airlines', pct: -5, up: false }], stocks: { XOM: [6, 2], DAL: [-5, 1], ODD: [9, 0] } }] }, v = viewsOf(data);
  assert.deepEqual(v.slice(0, 3).map((x) => x.id), ['day-2026-12-18', 'jumps', 'war']); assert.equal(viewsOf(null).length, THEMES.length + 1);
  const rows = [{ s: 'XOM', ind: 'Oil', r1m: 3, y1: 5 }, { s: 'DAL', ind: 'Airlines' }, { s: 'ODD', ind: 'Toys' }, { s: 'FOO', ind: 'Toys' }, { s: 'KO', ind: 'Drinks' }].map((r) => ({ m: 1e11, v: 1e7, p: 10, sig: [], ...r })), ids = (view, o = {}) => { placeAll(rows, view, data); return applyScreen(rows, { idea: 'chain', ...o }, ['s', 1]).map((r) => r.s); };
  assert.deepEqual(ids(v[2]), ['DAL', 'FOO', 'XOM']); assert.deepEqual(ids(v[0]), ['DAL', 'ODD', 'XOM']); assert.deepEqual(ids(v[0], { part: 'Airlines' }), ['DAL']); assert.deepEqual(partsOf(rows, v[0]).map((p) => [p.id, p.n, p.hurt]), [['Oil', 1, false], ['Airlines', 1, true], ['others', 1, false]]); assert.deepEqual(ids(v[1]), []);
});

test('how a stock stands now', () => {
  const s = (y1, h52, d50, d200 = d50) => standOf({ y1, h52, d50, d200 }, { median: 8, top: 30 });
  assert.equal(s(60, -3, 5), 'lead'); assert.equal(s(60, -41, -5), 'fall'); assert.equal(s(60, -25, -5), 'cool'); assert.equal(s(10, -35, 4), 'turn'); assert.equal(s(2, -8, 1), 'quiet'); assert.equal(s(15, -8, 1), 'even'); assert.equal(standOf({ y1: null, h52: -3 }), null);
  const y = yearOf(Array.from({ length: 101 }, (_, i) => ({ y1: i }))); assert.equal(y.median, 50); assert.equal(y.top, 80); assert.deepEqual(yearOf([]), {});
});

test('headlines: a drug result is its own kind, and a day\'s reason names the company', () => {
  const now = 1e9, big = (title) => bigNews([{ title, t: now - 10, link: '', source: 'x' }], 'MRNA', 'Moderna, Inc.', now)[0]?.id;
  assert.equal(big('Moderna cancer vaccine cuts risk of death in late-stage trial'), 'drug'); assert.equal(big('Moderna wins FDA approval for flu shot'), 'drug'); assert.equal(big('Moderna quarterly results beat estimates'), 'earnings'); assert.equal(big('Moderna wins $500 million government contract'), 'win'); assert.equal(typeOf('Moderna jumps on phase 3 results', 'MRNA'), 'tech');
  assert.equal(shortName('Moderna, Inc. Common Stock'), 'Moderna'); assert.equal(searchFor('MRNA', 'Moderna, Inc.'), '"Moderna" stock');
  const l = [{ title: 'Biotech stocks rally', outlets: 5 }, { title: 'Moderna falls after downgrade', outlets: 4 }, { title: 'Here\'s why Moderna stock soared on trial data', outlets: 2 }]; assert.equal(pickStock(l, 'MRNA', 'Moderna, Inc.', true), l[2]); assert.equal(reasonKind(l[2].title)[0], 'drug');
  assert.equal(themeNews([{ title: 'Lockheed wins missile contract', t: 2 }, { title: 'Airstrikes hit port', t: 3 }, { title: 'Price cuts at shops', t: 4 }], WAR).length, 2);
});

test('the tab\'s own filters and the order of the themes', () => {
  const view = { kind: 'theme' }, r = (x) => ({ s: 'CAT', n: 'Caterpillar Inc', link: 52, stand: 'fall', place: { part: 'generators', hurt: false }, ...x }), fits = (f, x, v = view) => fitsTheme(r(x), v, f);
  assert.ok(fits({}) && fits({ effect: 'up' }) && !fits({ effect: 'down' }) && fits({ stand: 'fall' }) && !fits({ stand: 'lead' }) && fits({ strong: true }) && !fits({ strong: true }, { link: 20 }) && fits({ strong: true }, { link: -60 }));
  assert.ok(fits({ q: 'cat' }) && fits({ q: 'pillar' }) && !fits({ q: 'deere' }) && fits({ from: 'list' }) && !fits({ from: 'found' }) && fits({ from: 'found' }, { place: { part: 'against', hurt: true } })); assert.ok(fits({ strong: true, from: 'found', stand: 'lead' }, { link: null }, { kind: 'jumps' }));
  assert.ok(heardOf({ demand: 1 }, view, { told: true }) && !heardOf({ demand: null }, view, { told: true }) && heardOf({}, view, { why: 'drug' }) && heardOf({ why: 'drug' }, { kind: 'jumps' }, { why: 'drug' }) && !heardOf({ why: 'deal' }, { kind: 'jumps' }, { why: 'drug' }));
  const d = { themes: { war: { pulse: { month: 5, times: 1 } }, oil: { pulse: { month: -9, times: -2 } } } }, first = (o) => viewsOf(d, o)[1].id; assert.deepEqual(['', 'best', 'worst', 'name'].map(first), ['oil', 'war', 'oil', 'ai']);
});
