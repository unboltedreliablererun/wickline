// "Good to know" in My plans: a company's figures from Yahoo's answer, and what is said about them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { breadth, peersOf, readFacts, stockFacts } from '../lib/stock-facts.mjs';
import { dearness, moneyOf, moved, plainName, planEvents, planNews, readings, reportSoon, snapshot } from '../public/js/option-context.js';
import { cleanAccount, fill, newAccount, place } from '../public/js/option-practice.js';

const DAY = 86400, NOW = Date.parse('2027-01-02T08:00:00Z') / 1000;
const answer = (x = {}) => ({ quoteSummary: { result: [{
  quoteType: { shortName: 'NVIDIA Corporation', quoteType: 'EQUITY' }, assetProfile: { sector: 'Technology', industry: 'Semiconductors' },
  calendarEvents: { earnings: { earningsDate: [NOW + 20 * DAY], isEarningsDateEstimate: false } },
  earningsHistory: { history: [[1.1, 1], [0.9, 1], [1.2, 1], [1.5, 1.2]].map(([a, e], i) => ({ quarter: NOW - (4 - i) * 90 * DAY, epsActual: a, epsEstimate: { raw: e } })) },
  financialData: { totalCash: 50e9, totalDebt: 10e9, ebitda: 90e9, freeCashflow: 60e9, revenueGrowth: 0.5, profitMargins: 0.5, financialCurrency: 'USD' }, ...x }] } });
const days = (f, n = 260) => Array.from({ length: n }, (_, i) => ({ d: new Date((NOW - (n - i) * DAY) * 1000).toISOString().slice(0, 10), c: f(i) }));
const plan = (x) => ({ symbol: 'NVDA', type: 'C', strike: 140, expiry: '2027-02-19', versus: 'SMH', alert: true, ...x });

test('reads Yahoo\'s answer, with plain and { raw } numbers, and does without what is missing', () => {
  const f = readFacts(answer(), NOW);
  assert.equal(f.report.t, NOW + 20 * DAY); assert.equal(f.report.sure, true); assert.equal(f.reports.length, 4); assert.equal(f.debt, 10e9); assert.equal(f.industry, 'Semiconductors');
  assert.equal(readFacts(answer({ calendarEvents: { earnings: { earningsDate: [NOW + DAY, NOW + 5 * DAY] } } }), NOW).report.sure, false);
  assert.equal(readFacts(answer({ calendarEvents: { earnings: { earningsDate: [NOW - 5 * DAY] } } }), NOW).report, null);
  const bare = readFacts({ quoteSummary: { result: [{ quoteType: { quoteType: 'ETF' } }] } }, NOW); assert.equal(bare.fund, true); assert.equal(bare.cash, null); assert.equal(readFacts({ quoteSummary: { result: null } }), null);
});

test('rivals and how many are above their average', () => {
  const rows = [['NVDA', 9, 'A'], ['AMD', 5, 'A'], ['MU', 7, 'A'], ['KO', 8, 'B'], ['X', 0, 'A']].map(([s, m, ind]) => ({ s, m, ind }));
  assert.deepEqual(peersOf(rows, 'NVDA'), ['MU', 'AMD']); assert.deepEqual(peersOf(rows, 'ZZZ'), []);
  const b = breadth(['MU', 'AMD', 'KO'], new Map([['MU', { regularMarketPrice: 5, fiftyDayAverage: 4 }], ['AMD', { regularMarketPrice: 3, fiftyDayAverage: 4 }]])); assert.equal(b.n, 2); assert.deepEqual(b.up, ['MU']); assert.deepEqual(b.down, ['AMD']);
});

test('one part that fails leaves the others, and answers are kept', async () => {
  let asked = 0, status = 500;
  const list = Array.from({ length: 6 }, (_, i) => ({ s: `S${i}`, m: 9 - i, ind: 'A' }));
  const get = stockFacts({ getYahooSession: async () => ({ cookie: 'c', crumb: 'x' }), quotes: async (s) => s.map((symbol) => ({ symbol, regularMarketPrice: 2, fiftyDayAverage: 1 })), list: async () => list, fetchImpl: async () => { asked++; return { ok: status === 200, status, json: async () => answer() }; } });
  const a = await get('S0'); assert.equal(a.facts, null); assert.match(a.problem, /500/); assert.equal(a.peers.n, 5); assert.equal(a.market.n, 6);
  status = 200; assert.equal((await get('S0')).facts.name, 'NVIDIA Corporation'); const n = asked; await get('S0'); assert.equal(asked, n);
});

test('cash and debt in words', () => {
  const m = (x) => moneyOf({ cash: 1e9, debt: 5e9, ebitda: 2e9, freeCash: 1e8, currency: 'USD', sector: 'Technology', ...x });
  assert.equal(m().level, 'light'); assert.equal(m({ ebitda: 5e8 }).level, 'heavy'); assert.equal(m({ ebitda: -1 }).level, 'heavy'); assert.equal(m({ debt: 5e8 }).level, 'net cash'); assert.equal(m({ debt: 5e8 }).tone, 'good');
  const burn = m({ debt: 5e8, freeCash: -2e9 }); assert.equal(burn.tone, 'bad'); assert.match(burn.say, /6 months/); assert.equal(m({ sector: 'Financial Services' }).tone, ''); assert.equal(moneyOf({ cash: null, debt: 1 }), null);
});

test('how dear an option is against the real moves', () => {
  const c = days((i) => 100 * (1 + (i % 2) * 0.02)), v = moved(c, 63); assert.ok(v > 0.3 && v < 0.33);
  assert.equal(dearness(0.5, c).level, 'dear'); assert.equal(dearness(0.32, c).level, 'normal'); assert.equal(dearness(0.2, c).level, 'cheap'); assert.equal(dearness(0.5, c.slice(0, 10)), null);
});

test('the rows, and what a practice trade keeps of them', () => {
  const x = { data: { facts: readFacts(answer(), NOW), peers: { n: 10, above: 2, up: [], down: [] }, market: { n: 100, above: 25, up: [], down: [] } }, iv: 0.5, closes: days((i) => 100 * (1 + (i % 2) * 0.02)), versus: days(() => 100), vix: days((i) => 15 + i / 20) };
  const r = Object.fromEntries(readings(plan(), x, NOW).map((y) => [y.id, y]));
  assert.match(r.report.say, /in 20 days/); assert.match(r.report.say, /drop right after/); assert.equal(r.report.tone, 'bad'); assert.match(r.beats.say, /3 of 4.*25% better/); assert.match(r.peers.say, /whole industry is weak/); assert.match(r.market.say, /^25 of every 100/); assert.match(r.fear.say, /^28/);
  const low = { closes: days((i) => (i < 200 ? 100 : 60)) }, has = (k) => readings(plan({ kind: k }), low, NOW).some((y) => y.id === 'fallen'); assert.equal(has('covered'), true); assert.equal(has('call'), false);
  assert.match(readings(plan({ expiry: '2027-12-17' }), x, NOW)[0].say, /Before this option expires\.$/); assert.equal(readings(plan(), {}, NOW).length, 0);
  const seen = snapshot(plan(), x, [{ ok: true }, { ok: false }], [{ id: 'debt' }], [], NOW); assert.equal(seen.signs, '1 of 2'); assert.equal(seen.peers, 20); assert.equal(seen.news, 'debt'); assert.equal(seen.priced, 'dear');
  const a = fill(place(newAccount(9000, 1), { id: 'o', side: 'buy', symbol: 'NVDA', type: 'C', strike: 140, expiry: '2027-12-17', count: 1, limit: 20, at: 1, seen: { ...seen, bad: {}, long: 'x'.repeat(200) } }), 'o', { bid: 19, ask: 20, state: 'REGULAR' }, Date.parse('2027-01-05T16:00:00Z'));
  assert.deepEqual(cleanAccount(a).open[0].seen, seen);
});

test('told once, a week before a report that falls before the expiry', () => {
  const f = (d) => ({ report: { t: NOW + d * DAY, sure: true } }), s = reportSoon(plan(), f(6), NOW); assert.match(s.text, /NVDA reports/);
  assert.equal(reportSoon(plan(), f(9), NOW), null); assert.equal(reportSoon(plan({ alert: false }), f(6), NOW), null); assert.equal(reportSoon(plan({ expiry: '2027-01-05' }), f(6), NOW), null); assert.equal(reportSoon(plan({ report: s.day }), f(5), NOW), null); assert.ok(reportSoon(plan({ report: '2026-10-05' }), f(5), NOW));
});

test('news of the kinds that matter, about this company; and the log\'s events', () => {
  const s = (title, d = 1, outlets = 1) => ({ title, t: NOW - d * DAY, outlets, link: 'https://x', source: 'R' });
  const l = planNews([s('Nvidia unveils a breakthrough chip', 2, 5), s('Nvidia sells $5 billion of convertible notes', 3), s('3 reasons to buy Nvidia stock'), s('Nvidia beats estimates as revenue jumps', 9, 8), s('Apple launches a phone'), s('Nvidia unveils a robot', 40)], 'NVDA', 'NVIDIA', NOW);
  assert.deepEqual(l.map((x) => x.id), ['tech', 'debt', 'earnings']);
  const e = (date, type, symbol = '') => ({ id: date + type, name: type, date, type, symbol, t: null }); assert.deepEqual(planEvents([e('2026-12-30', 'war'), e('2026-12-01', 'war'), e('2026-11-20', 'company', 'NVDA'), e('2026-12-30', 'company', 'AMD')], 'NVDA', NOW).map((x) => x.type), ['company', 'war']);
  for (const [a, b] of [['NVIDIA Corporation', 'NVIDIA'], ['IREN Limited', 'IREN'], ['Advanced Micro Devices, Inc.', 'Advanced Micro Devices'], ['Taiwan Semiconductor Manufacturi', 'Taiwan Semiconductor Manufacturi']]) assert.equal(plainName(a), b);
});
