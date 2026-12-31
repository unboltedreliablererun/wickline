// What every setting of the bot does, and what happened with it in the past: the "?" buttons and the "How it will
// run" box of the bot's settings (bot.js). The figures are backtests of the bot itself, with fees and funding, at
// the tested settings with one setting changed. They are fixed numbers: nothing is calculated from the user's trades.

import { BOT_DEFAULTS, COST, FRAMES, btcFor } from './bot-engine.js';
import { TESTED } from './strategies.js';
import { locale } from './i18n.js';

// [option, % a year, largest drop %] × two periods: Jun 2020 - Dec 2022, Jan 2023 - Apr 2025.
// Each is the middle of 24 runs that left out a random tenth of the signals, so that one lucky trade doesn't decide.
const PAST = {
  size: [[1, 27, 11, 16, 8], [2, 56, 20, 32, 15], [5, 157, 39, 90, 32], [10, 292, 47, 90, 43], [20, 254, 60, 78, 52]],
  leverage: [[1, 157, 39, 90, 32], [2, 272, 63, 184, 51], [3, 250, 84, 274, 69], [5, -78, 100, 177, 94]],
  max: [[5, 54, 28, 25, 14], [10, 121, 35, 46, 23], [15, 134, 39, 65, 28], [20, 157, 39, 90, 32], [30, 156, 44, 96, 32]],
  safety: [[5, 30, 68, 45, 37], [10, 61, 67, 59, 36], [15, 64, 66, 75, 36], [25, 140, 41, 82, 33], [40, 154, 39, 88, 32]],
  target: [[0, 140, 42, 82, 33], [5, 18, 33, 34, 25], [10, 24, 34, 66, 25], [15, 55, 30, 113, 25], [20, 61, 32, 139, 23], [30, 83, 32, 100, 26], [50, 89, 29, 68, 32]],
  dayLoss: [[3, 50, 38, 44, 29], [5, 67, 44, 48, 31], [10, 148, 38, 64, 41], [15, 144, 47, 90, 32], [20, 132, 53, 90, 32], [30, 157, 39, 90, 32]],
  shorts: [[true, 157, 39, 90, 32], [false, 104, 63, 10, 56]],
  btc: [['off', 15, 48, 32, 42], ['strong', 140, 42, 82, 33], ['any', 154, 51, 54, 43], ['reverse', 141, 44, 104, 34]],
  order: [['list', 157, 39, 90, 32], ['month', 181, 37, 114, 29]],
  volume: [[15, 28, 23, 50, 22], [30, 52, 36, 64, 30], [50, 136, 36, 66, 34], [100, 157, 39, 90, 32], [150, 136, 38, 85, 35], [200, 134, 41, 66, 36]],
  gainers: [[30, 108, 50, 26, 53], [100, 135, 38, 48, 48]],
};
/** What each strategy does, in a sentence or two. */
const HOW = {
  'EMA 9/21 Both Ways': 'Buys when the 9-candle average crosses above the 21-candle average and goes short when it crosses below. One trade follows the other: it is always long or short.',
  'EMA Cross Strategy': 'Trades each cross of the 12 and 26 averages, long and short, with a 3% stop loss and a 6% take profit.',
  'RSI Mean Reversion': 'Buys when a coin recovers from oversold (RSI back above 30) and sells at RSI 60. Stop loss 8%.',
  'Breakout + Trailing Stop': 'Buys a new 20-candle high and follows the price with a 4% trailing stop.',
  'Supertrend + Time Stop': 'Buys when Supertrend turns up. Sells when it turns down, or after 30 candles.',
  'Golden Cross': 'Buys when the 50-candle average crosses above the 200, and holds until it crosses back. Few trades, held for weeks. A few very large winners pay for many losers.',
  'MACD + Trend Filter': 'Trades MACD crosses in the direction of the 200-candle average, with a 3% stop loss and a 6% take profit.',
  'Bollinger Mean Reversion': 'Buys when the price comes back into the lower Bollinger Band and sells at the middle line. Stop loss 5%.',
  'Turtle Breakout': 'Buys a new 20-candle high. Sells at a 10-candle low, or 2 ATR below the entry.',
  'RSI(2) Pullback': 'Buys a sharp dip in an uptrend and sells the first bounce. Many small wins, and no stop of its own: only the safety stop limits a bad one.',
  'Supertrend + ADX': 'Buys when Supertrend turns up and goes short when it turns down, but only if ADX is above 20, so the coin is really moving. It leaves when Supertrend turns back. There is no take profit: big winners are left to run.',
  'Parabolic SAR Flip': 'Always long or short, turning each time the price crosses the SAR dots.',
  'Stochastic Pullback': 'Buys when the Stochastic turns up from oversold in an uptrend and sells at overbought. Stop loss 4%.',
  'Squeeze Breakout': 'Waits for a very quiet market, then trades the first close outside the Bollinger Bands with a 3% trailing stop.',
  'Golden/Death Cross + ATR stop': 'Long on the 50/200 cross up and short on the cross down, with a stop 5 ATR away that follows the price.',
  'Donchian Trend': 'Buys a new 55-candle high and shorts a new 55-candle low. Leaves at the opposite 20-candle extreme.',
  'Momentum': 'Long while a coin is higher than 60 candles ago and above its 100-candle average, short when both point down.',
  'Keltner Breakout': 'Trades an unusually large move, a close outside a wide channel, and leaves at the middle line.',
  'Ichimoku Cloud Trend': 'Trades outside the Ichimoku cloud in the direction of the trend. Leaves at the base line.',
  'Dip in an Uptrend': 'Buys a sharp drop while the long trend is up and sells the bounce. Stop loss 10%.',
  'Pump Fade': 'Shorts the bounce after a coin rose 35% or more and fell back, in two parts at fib levels.',
};
/** Winners %, average win %, average loss %, usual days in a trade: 4H, the 100 most traded coins, with the strategy's own Bitcoin filter. */
const FEEL = { 'Supertrend + ADX': [41, 18, 9, 6.5], 'Supertrend + Time Stop': [43, 13, 8, 5], 'Golden Cross': [32, 65, 14, 19], 'Golden/Death Cross + ATR stop': [37, 28, 11, 10], 'Keltner Breakout': [34, 17, 8, 4.5] };

const pc = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v)}%`;
const table = (head, rows) => `<table><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr>${rows.map(([mine, cells]) => `<tr${mine ? ' class="mine"' : ''}>${cells.map((c, i) => `<td>${c}${mine && !i ? ' <small>yours</small>' : ''}</td>`).join('')}</tr>`).join('')}</table>`;
const past = (key, now, name = (v) => v) => table(['', '2020–22, a year', 'Drop', '2023–25, a year', 'Drop'], PAST[key].map(([v, a, b, c, d]) => [v === now, [name(v), pc(a), pc(-b), pc(c), pc(-d)]]));
/** The tested option nearest to a number, when it isn't one of them. */
const between = (key, now) => { const l = PAST[key].map((r) => r[0]); return l.includes(now) ? '' : `<p>${now} itself wasn't tested; the nearest is ${l.reduce((a, b) => (Math.abs(b - now) < Math.abs(a - now) ? b : a))}.</p>`; };
const p = (...l) => l.filter(Boolean).map((x) => `<p>${x}</p>`).join('');
const money = (v) => `${v.toLocaleString(locale, { maximumFractionDigits: v < 100 ? 2 : 0 })} USDT`;
/** When this timeframe's candles close on this computer's clock. */
export function closes(tf, now = Date.now()) {
  const f = FRAMES[tf] * 1000;
  if (f < 14400000) return tf === '1h' ? 'every hour' : 'every 15 minutes';
  const first = Math.ceil(now / f) * f, l = Array.from({ length: 86400000 / f }, (_, i) => new Date(first + i * f)).sort((a, b) => a.getHours() - b.getHours() || a.getMinutes() - b.getMinutes());
  return `at ${l.map((d) => d.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })).join(', ')}`;
}

/** The question marks: title and text for a setting, with the option chosen now marked. eq: the bot's balance. */
export const GUIDE = {
  strategy: (c) => { const f = FEEL[c.strategy], t = TESTED[c.strategy]; return ['Strategy', p(HOW[c.strategy] || 'Your own script. It wasn\'t tested here: try it in the Strategy tester first.',
    f && `In the tests about <b>${f[0]} of 100</b> trades won. An average winner made ${f[1]}%, an average loser lost ${f[2]}%, and half of the trades lasted more than ${f[3]} days (4H).`) + (t ? table(['2023–25, no Bitcoin filter', 'A year', 'Drop'], ['1h', '4h', '1d'].map((x, i) => [x === c.tf, [x.toUpperCase(), pc(t[i][0]), pc(-t[i][1])]])) : '')]; },
  tf: (c) => { const t = TESTED[c.strategy]; return ['Timeframe', p(`The bot looks for trades once per candle, when it closes: <b>${closes(c.tf)}</b>. The PC must be awake then.`, 'Shorter candles mean more trades, more fees and more false signals. Looking more often than the candle closes made results worse, too.',
    c.tf === '15m' && '<b>15M lost money</b> with Supertrend + ADX, and so did the quick 5M and 15M rules that were tried.') + (t ? table([c.strategy.replace(/</g, '&lt;'), 'A year', 'Drop'], ['1h', '4h', '1d'].map((x, i) => [x === c.tf, [x.toUpperCase(), pc(t[i][0]), pc(-t[i][1])]])) : '')]; },
  balance: () => ['Starting balance', p('The money the bot starts with. Trade sizes follow the balance as it grows or shrinks. After the first trade this is fixed: use Add funds for more.')],
  size: (c, eq) => ['Margin per trade', p(`Each trade puts in ${c.size}% of the balance: now about <b>${money(eq * c.size / 100)}</b>. If a trade loses 9%, an average loser, that costs about ${money(eq * c.size / 100 * 0.09 * c.leverage)}.`, 'More per trade raises the ups and the downs. Above 5% the second period earned no more, but fell further.') + past('size', c.size, (v) => `${v}%`) + between('size', c.size)],
  leverage: (c, eq) => ['Leverage', p(`At ${c.leverage}x a trade is worth about <b>${money(eq * c.size / 100 * c.leverage)}</b>. ${c.leverage > 1 ? `Every gain and loss counts ${c.leverage} times.` : 'Gains and losses are those of the coin itself.'}`, 'At 2x the largest drop was more than half of the money, and at 5x the account was wiped out in the first period.') + past('leverage', c.leverage, (v) => `${v}x`) + between('leverage', c.leverage)],
  max: (c) => ['Coins open at once', p(`At most ${c.max} coins at a time; further signals are skipped. With ${c.size}% each, up to ${Math.min(100, Math.round(c.max * c.size))}% of the money is in use.`, 'More places catch more of the few big winners. At 5% per trade, there is little free money left for more than 20.') + past('max', c.max) + between('max', c.max)],
  safety: (c) => ['Safety stop', p(`Closes a trade when the price has moved ${c.safety}% against it. It is for sudden crashes: ordinary losers are closed by the strategy earlier, at about 9% on average.`, 'A tight stop looks safer but wasn\'t: it threw out trades that later won, and the drops grew.') + past('safety', c.safety, (v) => `${v}%`) + between('safety', c.safety)],
  target: (c, eq) => ['Take profit', p(c.target > 0 ? `Closes a trade when the price has moved ${c.target}% its way: about <b>+${money(eq * c.size / 100 * c.leverage * c.target / 100)}</b>. The strategy can still close it earlier.` : 'Off: winners run until the strategy closes them. Fill in a percentage to close them there.',
    'A near target wins often but earns little: a few very large winners make most of the profit, and it sells those early. 20 to 30% had smaller drops in both periods, but earned less in the first.', 'It also counts for trades that are open now: one that is past it already is closed. Wickline must be running to act on it; unlike the safety stop, it doesn\'t wait at Binance.') + past('target', c.target, (v) => (v ? `${v}%` : 'Off')) + between('target', c.target)],
  dayLoss: (c) => ['Stop for the day', p(`If the balance falls ${c.dayLoss}% within one day, everything is closed and nothing new is opened until midnight on this PC.`, 'In the tests this didn\'t raise profit. A tight limit sells at a low and misses the recovery; 10% was reached about 3 times a year, 15% about 3 times in 5 years. It is a brake for a day when something is really wrong.') + past('dayLoss', c.dayLoss, (v) => `${v}%`) + between('dayLoss', c.dayLoss)],
  floor: (c, eq) => ['Total loss limit', p(c.floor > 0 ? `If the balance, open trades included, falls to <b>${money(c.floor)}</b>, everything is closed and the bot stops until you start it again. That is ${Math.round((1 - c.floor / eq) * 100)}% below the balance now.` : 'Off. Fill in an amount, and when the balance falls to it, everything is closed and the bot stops until you start it again.',
    'A sudden move can go past it, so the end can be a little lower.', 'How far 12-month stretches in the tests fell below their start. Nearly all of them ended the year higher, so a close limit mostly stops a bot that would have recovered:') + table(['Fell below the start by', 'Of all 12-month stretches'], [['10%', '46%'], ['20%', '15%'], ['30%', '2%'], ['40%', '0%']].map((r) => [false, r])) + p('Real drops are usually deeper than tested ones.')],
  source: (c) => { const v = c.source === 'gainers' ? 'gainers' : 'volume'; return ['Coins', p({ volume: `The ${c.top} coins with the most trading in the last 24 hours. They cost the least to trade.`, gainers: `The ${c.top} coins that rose most in 24 hours. In the tests these had deeper drops than the most traded ones.`, all: 'Every USDT coin on Binance Futures, also small ones with little trading. In the tests not better than the 100 most traded.', list: `Only your ${c.coins.length} coins. Few coins means few signals: the profit of this kind of strategy comes from the rare big winner.` }[c.source]) + (c.source === 'list' || c.source === 'all' ? past('volume', null, (x) => `${x} most traded`) : past(v, c.top, (x) => (v === 'gainers' ? `${x} top gainers` : `${x} most traded`)))]; },
  order: (c) => ['Which trades go first', p('Only matters when there are more signals than free places.', c.order === 'month' ? 'The bot first reads all coins, then opens: 1. coins that moved <b>20 to 35% in the last 30 days</b>, in the trade\'s direction; 2. the others; 3. trades against a move of more than 20%. Trades open a minute or two later than with the other choice.' : 'The coins at the top of the list go first: with "Most traded", the largest.', 'The month order was better in both periods, but it was found by trying many rules, so expect less from it than the table shows.') + past('order', c.order, (v) => (v === 'list' ? 'As listed' : 'Last month\'s move'))],
  btc: (c) => ['Bitcoin filter', p({ off: 'Off: trades are taken whatever Bitcoin does.', strong: 'Skips longs while Bitcoin is 8% or more below its 200-candle average, and shorts while it is 8% or more above.', any: 'Only longs while Bitcoin is above its 200-candle average, and only shorts while it is below. About 40% fewer trades.', reverse: 'Does the opposite of a signal that is strongly against Bitcoin (8% or more): it buys instead of going short while Bitcoin is strong, and goes short instead of buying while it is weak. The trade ends when the strategy\'s own would, or at the safety stop.' }[c.btc], c.btc === 'reverse' && 'In the tests about 70 of 100 reversed trades won, by 12% on average, but a loser cost 16%. Reversed longs did well; <b>reversed shorts lost money in 2023–25</b>.', btcFor(c.strategy) === 'off' ? 'It didn\'t reliably help this strategy.' : c.btc === 'reverse' ? 'Close to skipping them, and only tested with Supertrend + ADX.' : btcFor(c.strategy) === c.btc ? 'This is the choice that worked best for this strategy.' : 'Another choice worked better for this strategy: see the table.') + (c.strategy === 'Supertrend + ADX' ? past('btc', c.btc, (v) => ({ off: 'Off', strong: 'Skip', any: 'Only with it', reverse: 'Reverse' })[v]) : '')],
  shorts: (c) => ['Going short', p(c.shorts ? 'On: the bot also earns when a coin falls.' : 'Off: only trades that earn when a coin rises.', 'Without shorts the bot had nothing to earn with in a falling market.') + past('shorts', c.shorts, (v) => (v ? 'Long and short' : 'Long only'))],
  join: () => ['Join running trades', p('On: at the start, the bot also gets into trades the strategy is in already. That fills the places at once, but at a later price than the strategy paid. Off: it waits for fresh signals, which can take days to fill up. The tests only used fresh signals.')],
};
/** Settings whose figures belong to another strategy or timeframe say so. */
const tested = (c) => c.strategy === BOT_DEFAULTS.strategy && c.tf === BOT_DEFAULTS.tf;
export function guideFor(key, c, eq) {
  const [title, html] = GUIDE[key](c, eq), figures = html.includes('2020–22');
  return `<b>${title}</b>${html}${figures ? `<p class="fine">${tested(c) ? '' : '<b>These figures are for Supertrend + ADX on 4H, not for your choice.</b> '}Tests with this one setting changed and the others as tested. Real results are usually worse.</p>` : html.includes('<table') ? '<p class="fine">Tested on Binance Futures coins with fees and funding, no leverage. Real results are usually worse.</p>' : ''}`;
}

/** "How it will run": the whole of the settings in plain words. */
export function plan(c, eq) {
  const coins = c.source === 'list' ? `your ${c.coins.length} coins` : c.source === 'all' ? 'all coins' : `the ${c.top} ${c.source === 'gainers' ? 'top gainers' : 'most traded coins'}`, each = eq * c.size / 100 * c.leverage;
  const same = ['strategy', 'tf', 'source', 'top', 'btc', 'size', 'leverage', 'max', 'safety', 'target', 'shorts'].filter((k) => c[k] !== BOT_DEFAULTS[k]), f = FEEL[c.strategy], r = PAST.order.find((x) => x[0] === c.order), day = c.dayLoss < 15;
  return `<ul><li><b>Looks</b> at ${coins} ${closes(c.tf)}, when the ${c.tf.toUpperCase()} candle closes.</li>
    <li><b>Opens</b> ${c.shorts ? 'longs and shorts' : 'longs only'} of about ${money(each)}, at most ${c.max} at a time${c.btc === 'off' ? '' : c.btc === 'any' ? ', only in Bitcoin\'s direction' : c.btc === 'reverse' ? ', and the opposite of signals strongly against Bitcoin' : ', but not strongly against Bitcoin'}.</li>
    <li><b>Closes</b> when the strategy says so, at a candle close, or at any time at ${c.safety}% against it${c.target > 0 ? ` or ${c.target}% in profit` : ''}.</li>
    <li><b>Stops</b> for the day after losing ${c.dayLoss}%${c.floor > 0 ? `, and completely at a balance of ${money(c.floor)}` : ''}.</li>
    <li><b>Costs</b> about ${money(each * (COST.commission + COST.slippage) * 2 / 100)} per trade in fees and price.</li></ul>
    ${same.length ? '<p>This combination wasn\'t tested as a whole. The question marks show what each setting did.</p>' : `<p><b>In the past:</b> ${pc(r[1])} a year with a largest drop of ${r[2]}% in 2020–22, and ${pc(r[3])} with ${r[4]}% in 2023–25${day ? '. That is without a daily loss limit; yours made the second period worse' : ''}. ${f[0]} of 100 trades won, and losing streaks of about 28 trades happened. Plan with half of this or less: good past results are partly luck, and the market changes.</p>`}`;
}
