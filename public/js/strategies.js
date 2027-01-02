// More strategies to start from (scripts.js, TEMPLATES): well-known rules that weren't in the list, for testing
// and for the bot (bot.js). Each trades both ways or has a stop, and only acts on closed candles.

export const MORE_STRATEGIES = [
  {
    label: 'WaveTrend + EMA 200',
    code: `// WaveTrend is a well-known community indicator (LazyBear's on TradingView; also in Wickline's community list):
// how far the price is from its average, compared with how far it usually is. This trades its crosses with its own
// signal line, but only in the direction of the 200 EMA. Written from the formula.
// In the tests it did best on 4H with only the largest coins. Without the 200 EMA it earned next to nothing.
strategy('WaveTrend + EMA 200', { commission: 0.1 });

const channel = input('Channel length', 10, { min: 1 });
const average = input('Average length', 21, { min: 1 });
const signalLength = input('Signal length', 4, { min: 1 });
const emaLength = input('Trend EMA', 200, { min: 2 });
const shorts = input('Also go short', true);

const mid = ta.ema(hlc3, channel);
const usual = ta.ema(hlc3.map((p, i) => Math.abs(p - mid[i])), channel);
const wave = ta.ema(hlc3.map((p, i) => (usual[i] ? (p - mid[i]) / (0.015 * usual[i]) : 0)), average);
const signal = ta.sma(wave, signalLength);
const trend = ta.ema(close, emaLength);
plot(trend, { title: 'Trend EMA', color: '#FFB300', width: 2 });

// 1: wave above its signal in an uptrend, -1: below it in a downtrend, 0: out.
const side = wave.map((w, i) => (w > signal[i] && close[i] > trend[i] ? 1 : w < signal[i] && close[i] < trend[i] ? -1 : 0));
strategy.entry('Long', 'long', side.map((s, i) => s === 1 && i > 0 && side[i - 1] !== 1));
if (shorts) strategy.entry('Short', 'short', side.map((s, i) => s === -1 && i > 0 && side[i - 1] !== -1));
strategy.close('Long', side.map((s, i) => s !== 1 && side[i - 1] === 1));
strategy.close('Short', side.map((s, i) => s !== -1 && side[i - 1] === -1));
`,
  },
  {
    label: 'Triple Supertrend + EMA 200',
    code: `// Three Supertrends, fast to slow, have to agree, and the price has to be on the same side of the 200 EMA.
// It leaves as soon as two of the three have turned: losers stay small, and a few long moves pay for them.
// In the tests it did best on 4H with only the largest coins.
strategy('Triple Supertrend + EMA 200', { commission: 0.1 });

const fast = input('Fast factor', 1, { min: 0.5, step: 0.5 });
const middle = input('Middle factor', 2, { min: 0.5, step: 0.5 });
const slow = input('Slow factor', 3, { min: 0.5, step: 0.5 });
const atrLength = input('ATR length of the fast one (the others: +1, +2)', 10, { min: 1 });
const emaLength = input('Trend EMA', 200, { min: 2 });
const shorts = input('Also go short', true);

const a = ta.supertrend(fast, atrLength), b = ta.supertrend(middle, atrLength + 1), c = ta.supertrend(slow, atrLength + 2);
const trend = ta.ema(close, emaLength);
for (const [s, title] of [[a, 'Fast'], [b, 'Middle'], [c, 'Slow']]) plot(s.value, { title: 'Supertrend ' + title, color: s.direction.map((d) => (d === 1 ? '#34B886' : '#EC5246')) });
plot(trend, { title: 'Trend EMA', color: '#FFB300', width: 2 });

// 3: all up, -3: all down. Only the candle on which the last one joins opens a trade.
const sum = a.direction.map((d, i) => d + b.direction[i] + c.direction[i]);
strategy.entry('Long', 'long', sum.map((v, i) => v === 3 && sum[i - 1] !== 3 && close[i] > trend[i]));
if (shorts) strategy.entry('Short', 'short', sum.map((v, i) => v === -3 && sum[i - 1] !== -3 && close[i] < trend[i]));
strategy.close('Long', sum.map((v) => v <= -1));
strategy.close('Short', sum.map((v) => v >= 1));
`,
  },
  {
    label: 'EMA 9/21 Both Ways',
    code: `// The best known pair of averages: long while the fast one is above the slow one, short while it is below.
// Many trades and many small losses in quiet markets; it lives off the long moves.
strategy('EMA 9/21 Both Ways', { commission: 0.1 });

const fastLength = input('Fast EMA', 9, { min: 1 });
const slowLength = input('Slow EMA', 21, { min: 2 });
const shorts = input('Also go short', true);

const fast = ta.ema(close, fastLength), slow = ta.ema(close, slowLength);
plot(fast, { title: 'Fast EMA', color: '#FFB300' });
plot(slow, { title: 'Slow EMA', color: '#4FA3F7', width: 2 });

const up = ta.crossover(fast, slow), down = ta.crossunder(fast, slow);
strategy.entry('Long', 'long', up);
if (shorts) strategy.entry('Short', 'short', down); else strategy.close('Long', down);
`,
  },
  {
    label: 'Golden/Death Cross + ATR stop',
    code: `// Golden Cross with two additions: it can also go short on the death cross, and every trade has a
// stop a few ATR away that follows the price, because the crossing back comes late.
strategy('Golden/Death Cross + ATR stop', { commission: 0.1 });

const fastLength = input('Fast SMA', 50, { min: 1 });
const slowLength = input('Slow SMA', 200, { min: 2 });
const atrMult = input('Stop distance (ATR)', 5, { min: 0.5, step: 0.5 });
const shorts = input('Also go short', true);

const fast = ta.sma(close, fastLength), slow = ta.sma(close, slowLength), atr = ta.atr(14);
plot(fast, { title: 'Fast SMA', color: '#FFB300' });
plot(slow, { title: 'Slow SMA', color: '#7E57C2', width: 2 });

const above = fast.map((f, i) => f > slow[i]), below = fast.map((f, i) => f < slow[i]);
const golden = above.map((x, i) => x && !above[i - 1]), death = below.map((x, i) => x && !below[i - 1]);
let best = null;
strategy.onBar((i, s) => {
  const p = s.position;
  if (golden[i]) { best = null; s.long('Long'); return; }
  if (death[i]) { best = null; if (shorts) s.short('Short'); else s.close(); return; }
  if (!p.side || !Number.isFinite(atr[i])) return;
  best = best == null ? close[i] : p.side === 'long' ? Math.max(best, close[i]) : Math.min(best, close[i]);
  if (p.side === 'long' ? close[i] < best - atrMult * atr[i] : close[i] > best + atrMult * atr[i]) { best = null; s.close(null, { comment: 'ATR stop' }); }
});
`,
  },
  {
    label: 'Donchian Trend (long/short)',
    code: `// The slower Turtle system both ways: buy a new 55-bar high, sell a new 55-bar low,
// leave at the opposite 20-bar extreme. Few trades, small losses, lives off the rare long trend.
strategy('Donchian Trend', { commission: 0.1 });

const enter = input('Entry breakout (bars)', 55, { min: 2 });
const leave = input('Exit breakout (bars)', 20, { min: 1 });
const shorts = input('Also go short', true);

const top = ta.shift(ta.highest(high, enter), 1), bottom = ta.shift(ta.lowest(low, enter), 1);
const exitLong = ta.shift(ta.lowest(low, leave), 1), exitShort = ta.shift(ta.highest(high, leave), 1);
plot(top, { title: 'Entry high', color: '#34B886', style: 'step' });
plot(bottom, { title: 'Entry low', color: '#EC5246', style: 'step' });

const up = close.map((c, i) => c > top[i]), down = close.map((c, i) => c < bottom[i]);
strategy.entry('Long', 'long', up.map((x, i) => x && !up[i - 1]));
if (shorts) strategy.entry('Short', 'short', down.map((x, i) => x && !down[i - 1]));
strategy.close('Long', close.map((c, i) => c < exitLong[i]));
strategy.close('Short', close.map((c, i) => c > exitShort[i]));
`,
  },
  {
    label: 'Momentum (time series)',
    code: `// Holds what has gone up over the lookback and is above its long average; short when both point down;
// out when they disagree. One of the best documented effects across markets, crypto included.
strategy('Momentum', { commission: 0.1 });

const lookback = input('Lookback (bars)', 60, { min: 5 });
const trendLength = input('Trend SMA', 100, { min: 5 });
const shorts = input('Also go short', true);

const past = ta.shift(close, lookback), trend = ta.sma(close, trendLength);
plot(trend, { title: 'Trend SMA', color: '#4FA3F7', width: 2 });

const up = close.map((c, i) => c > past[i] && c > trend[i]), down = close.map((c, i) => c < past[i] && c < trend[i]);
strategy.entry('Long', 'long', up.map((x, i) => x && !up[i - 1]));
if (shorts) strategy.entry('Short', 'short', down.map((x, i) => x && !down[i - 1]));
strategy.close('Long', close.map((c, i) => c < past[i] || c < trend[i]));
strategy.close('Short', close.map((c, i) => c > past[i] || c > trend[i]));
`,
  },
  {
    label: 'Keltner Breakout',
    code: `// Buys a close above an ATR channel around the EMA (a move larger than usual) and leaves at the EMA.
strategy('Keltner Breakout', { commission: 0.1 });

const length = input('EMA length', 50, { min: 2 });
const mult = input('Channel width (ATR)', 2.5, { min: 0.5, step: 0.25 });
const shorts = input('Also go short', true);

const mid = ta.ema(close, length), atr = ta.atr(20);
const upper = mid.map((m, i) => m + mult * atr[i]), lower = mid.map((m, i) => m - mult * atr[i]);
plot(mid, { title: 'EMA', color: '#FF9800' });
plot(upper, { title: 'Upper', color: '#34B886' });
plot(lower, { title: 'Lower', color: '#EC5246' });

strategy.entry('Long', 'long', ta.crossover(close, upper));
if (shorts) strategy.entry('Short', 'short', ta.crossunder(close, lower));
strategy.close('Long', close.map((c, i) => c < mid[i]));
strategy.close('Short', close.map((c, i) => c > mid[i]));
`,
  },
  {
    label: 'Ichimoku Cloud Trend',
    code: `// Long when the conversion line is above the base line and the price is above the cloud; short the other
// way round; out when the price closes back on the wrong side of the base line.
strategy('Ichimoku Cloud Trend', { commission: 0.1 });

const a = input('Conversion', 20, { min: 2 });
const b = input('Base', 60, { min: 2 });
const c3 = input('Span B', 120, { min: 2 });
const ahead = input('Displacement', 30, { min: 1 });
const shorts = input('Also go short', true);

const middle = (n) => { const h = ta.highest(high, n), l = ta.lowest(low, n); return h.map((x, i) => (x + l[i]) / 2); };
const conv = middle(a), base = middle(b);
const spanA = ta.shift(conv.map((x, i) => (x + base[i]) / 2), ahead), spanB = ta.shift(middle(c3), ahead);
plot(conv, { title: 'Conversion', color: '#4FA3F7' });
plot(base, { title: 'Base', color: '#EC5246' });
const pa = plot(spanA, { title: 'Span A', color: '#34B886' }), pb = plot(spanB, { title: 'Span B', color: '#B07CFF' });
fill(pa, pb);

const up = close.map((c, i) => conv[i] > base[i] && c > Math.max(spanA[i], spanB[i]));
const down = close.map((c, i) => conv[i] < base[i] && c < Math.min(spanA[i], spanB[i]));
strategy.entry('Long', 'long', up.map((x, i) => x && !up[i - 1]));
if (shorts) strategy.entry('Short', 'short', down.map((x, i) => x && !down[i - 1]));
strategy.close('Long', close.map((c, i) => c < base[i]));
strategy.close('Short', close.map((c, i) => c > base[i]));
`,
  },
  {
    label: 'Dip in an Uptrend',
    code: `// Buys a sharp drop only while the long trend is up, and sells the bounce. The opposite of trend
// following: many small wins, and a stop for the time the dip goes on.
strategy('Dip in an Uptrend', { commission: 0.1 });

const trendLength = input('Trend EMA', 200, { min: 10 });
const drop = input('Drop from the 10-bar high (ATR)', 3, { min: 0.5, step: 0.5 });
const stopLoss = input('Stop loss %', 10, { min: 0, step: 0.5 });
const maxBars = input('Leave after (bars)', 20, { min: 1 });

const trend = ta.ema(close, trendLength), top = ta.highest(high, 10), atr = ta.atr(14), exit = ta.sma(close, 10);
plot(trend, { title: 'Trend EMA', color: '#4FA3F7', width: 2 });
plot(exit, { title: 'Exit SMA', color: '#FF9800' });

strategy.onBar((i, s) => {
  if (!s.position.side) { if (close[i] > trend[i] && close[i] < top[i] - drop * atr[i]) s.long('Dip'); }
  else if (close[i] > exit[i] || s.position.barsInTrade >= maxBars) s.close();
});
strategy.exit({ stopLoss });
`,
  },
  {
    label: 'Pump Fade (fib, two entries)',
    rare: true, // waits for a big swing: none in the test's calm data
    code: `// After a big rise, shorts the bounce at two fib levels of the last swing: one part at the first, two parts
// at the second. Takes profit near the low, stops just past the high. Set Pyramiding to 2 in the tester.
strategy('Pump Fade', { commission: 0.1, pyramiding: 2, size: { percent: 33 } });

const swing = input('Swing (bars)', 105, { min: 10 });
const pump = input('Swing height at least %', 35, { min: 5 });
const first = input('First entry (fib)', 0.382, { min: 0, max: 1, step: 0.001 });
const second = input('Second entry (fib)', 0.618, { min: 0, max: 1, step: 0.001 });
const target = input('Target (fib)', 0.214, { min: -1, max: 1, step: 0.001 });
const past = input('Stop past the high %', 3, { min: 0, step: 0.5 });

const hh = ta.shift(ta.highest(high, swing), 1), ll = ta.shift(ta.lowest(low, swing), 1);
let set = null;
strategy.onBar((i, s) => {
  const p = s.position;
  if (!p.side) {
    set = null;
    const h = hh[i], l = ll[i];
    if (!(h > l * (1 + pump / 100))) return;
    // The high must come before the low: the price fell from the top and now bounces.
    let ih = i - 1, il = i - 1;
    for (let k = i - 1; k >= Math.max(0, i - swing); k--) { if (high[k] === h) ih = k; if (low[k] === l) il = k; }
    const at = (f) => l + f * (h - l);
    if (ih < il && close[i] >= at(first) && close[i - 1] < at(first) && close[i] < at(second)) { set = { two: at(second), out: at(target), stop: h * (1 + past / 100), added: false }; s.short('First', { qty: s.equity * 0.33 / close[i] }); }
    return;
  }
  if (!set) return;
  if (close[i] >= set.stop) s.close(null, { comment: 'Stop' });
  else if (close[i] <= set.out) s.close(null, { comment: 'Target' });
  else if (!set.added && close[i] >= set.two) { set.added = true; s.short('Second', { qty: s.equity * 0.66 / close[i] }); }
});
plot(hh, { title: 'Swing high', color: '#EC5246', style: 'step' });
plot(ll, { title: 'Swing low', color: '#34B886', style: 'step' });
`,
  },
];

/**
 * How each strategy did with its ordinary settings on 274 Binance futures coins, the same amount in each, January 2023
 * to May 2025, with 0.05% fee, 0.05% slippage and funding, no leverage: [[% a year, largest drop %] for 1H, 4H, 1D].
 */
export const TESTED = {
  'EMA 9/21 Both Ways': [[-58, 90], [40, 30], [18, 52]],
  'EMA Cross Strategy': [[-36, 68], [2, 16], [-3, 12]],
  'RSI Mean Reversion': [[-16, 49], [-11, 38], [2, 24]],
  'Breakout + Trailing Stop': [[-32, 70], [-14, 42], [0, 10]],
  'Supertrend + Time Stop': [[-26, 59], [23, 30], [31, 39]],
  'Golden Cross': [[16, 51], [20, 47], [-12, 55]],
  'MACD + Trend Filter': [[-40, 75], [-7, 19], [-4, 8]],
  'Bollinger Mean Reversion': [[-44, 77], [-23, 53], [-12, 28]],
  'Turtle Breakout': [[-31, 71], [13, 34], [11, 43]],
  'RSI(2) Pullback': [[3, 17], [2, 24], [1, 11]],
  'Supertrend + ADX': [[-51, 84], [22, 25], [8, 41]],
  'Parabolic SAR Flip': [[-86, 99], [-17, 65], [6, 40]],
  'Stochastic Pullback': [[-23, 51], [-5, 24], [-1, 5]],
  'Squeeze Breakout': [[-14, 44], [-2, 21], [-1, 6]],
  'Golden/Death Cross + ATR stop': [[13, 25], [18, 35], [-3, 30]],
  'Donchian Trend': [[-23, 65], [4, 34], [7, 37]],
  'Momentum': [[-50, 86], [9, 37], [14, 33]],
  'Keltner Breakout': [[-25, 62], [16, 26], [6, 38]],
  'Ichimoku Cloud Trend': [[-11, 54], [-4, 33], [11, 25]],
  'Dip in an Uptrend': [[9, 11], [-3, 21], [-2, 11]],
  'Pump Fade': [[-2, 26], [3, 22], [-12, 32]],
};
