// The two strategies for a few large coins, Triple Supertrend and WaveTrend, and the bot's 5-coin settings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ema, sma, supertrend } from '../public/js/indicators.js';
import { FEW_COINS, cleanConfig, problemOf } from '../public/js/bot-engine.js';
import { guideFor, plan } from '../public/js/bot-guide.js';
import { MORE_STRATEGIES } from '../public/js/strategies.js';

test('the 5-coin settings name a strategy of the app, are safe, and are described', () => {
  const c = cleanConfig(FEW_COINS); for (const [k, v] of Object.entries(FEW_COINS)) assert.equal(c[k], v, k);
  assert.equal(problemOf(c), null); assert.ok(MORE_STRATEGIES.some((s) => s.code.includes(`strategy('${FEW_COINS.strategy}'`)));
  assert.match(plan(c, 1000), /\+36% with 17%/); assert.doesNotMatch(plan({ ...c, top: 9 }, 1000), /\+36% with 17%/); assert.match(guideFor('strategy', c, 1000), /8 coins <small>yours/); assert.doesNotMatch(guideFor('strategy', c, 1000), /undefined|NaN|not for your choice/);
});

let got; globalThis.self = { postMessage: (m) => { got = m; } }; globalThis.postMessage = (m) => { got = m; };
let seed = 5, c = 100; const R = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5), bars = Array.from({ length: 1500 }, (_, i) => { const o = c; c *= Math.exp(R() * 0.03 + Math.sin(i / 90) * 0.004); return { time: i * 14400, open: o, high: Math.max(o, c) * 1.004, low: Math.min(o, c) * 0.996, close: c, volume: 1 }; });
async function tradesOf(label) {
  await import('../public/js/script-worker.js');
  self.onmessage({ data: { id: 1, code: MORE_STRATEGIES.find((s) => s.label === label).code, data: Object.fromEntries(['time', 'open', 'high', 'low', 'close', 'volume'].map((k) => [k, Float64Array.from(bars, (b) => b[k])])), inputs: {}, ctx: { tfSec: 14400, tzOffset: 0, noPlots: true, strategy: { commission: 0, slippage: 0 } } } });
  assert.ok(got.ok, got.error); const l = got.result.strategy.trades; assert.ok(l.length > 8 && l.some((t) => t.side === 'long') && l.some((t) => t.side === 'short'), String(l.length)); return l;
}
const e200 = ema(bars.map((b) => b.close), 200);

test('Triple Supertrend: all three agree to get in, two against to get out', async () => {
  const trades = await tradesOf('Triple Supertrend + EMA 200'), d = [[1, 10], [2, 11], [3, 12]].map(([f, n]) => supertrend(bars, f, n).direction), sum = bars.map((_, i) => d[0][i] + d[1][i] + d[2][i]);
  for (const t of trades) { const g = t.side === 'long' ? 1 : -1, i = t.entryIndex - 1; assert.equal(sum[i], 3 * g); assert.notEqual(sum[i - 1], 3 * g); assert.ok(g * (bars[i].close - e200[i]) > 0); if (t.exitIndex != null) { assert.ok(g * sum[t.exitIndex - 1] <= -1); for (let k = i; k < t.exitIndex - 1; k++) assert.ok(g * sum[k] > -1); } }
});

test('WaveTrend: in exactly while its wave is beyond its signal on the trend\'s side', async () => {
  const trades = await tradesOf('WaveTrend + EMA 200'), p = bars.map((b) => (b.high + b.low + b.close) / 3), m = ema(p, 10), u = ema(p.map((x, i) => Math.abs(x - m[i])), 10), w = ema(p.map((x, i) => (u[i] ? (x - m[i]) / (0.015 * u[i]) : 0)), 21), q = sma(w, 4);
  const side = w.map((x, i) => (x > q[i] && bars[i].close > e200[i] ? 1 : x < q[i] && bars[i].close < e200[i] ? -1 : 0)), held = bars.map(() => 0);
  for (const t of trades) for (let k = t.entryIndex; k < (t.exitIndex ?? bars.length); k++) held[k] = t.side === 'long' ? 1 : -1;
  for (let k = 300; k < bars.length; k++) assert.equal(held[k], side[k - 1], String(k));
});
