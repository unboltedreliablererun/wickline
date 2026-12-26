// Pine Script starter scripts and the editor's Pine reference (in English, like the language itself).

export const PINE_TEMPLATES = [
  { label: 'Blank Pine script', code: `//@version=6
indicator("My indicator", overlay = true)

length = input.int(20, "Length", minval = 1)

plot(ta.sma(close, length), "SMA", color = color.blue)
` },
  { label: 'EMA cross signals', code: `//@version=6
// Two EMAs with a shaded gap and buy/sell markers where they cross.
indicator("EMA Cross Signals", overlay = true)

fastLength = input.int(9, "Fast EMA", minval = 1)
slowLength = input.int(21, "Slow EMA", minval = 1)

fast = ta.ema(close, fastLength)
slow = ta.ema(close, slowLength)

a = plot(fast, "Fast", color = color.aqua)
b = plot(slow, "Slow", color = color.orange)
fill(a, b, color = fast > slow ? color.new(color.green, 88) : color.new(color.red, 88))

plotshape(ta.crossover(fast, slow), "Buy", shape.triangleup, location.belowbar, color.green, text = "Buy")
plotshape(ta.crossunder(fast, slow), "Sell", shape.triangledown, location.abovebar, color.red, text = "Sell")
` },
  { label: 'RSI zones', code: `//@version=6
// RSI in its own pane; the line turns red when overbought and green when oversold.
indicator("RSI Zones", precision = 1)

length = input.int(14, "Length", minval = 2)
upper = input.int(70, "Overbought")
lower = input.int(30, "Oversold")

r = ta.rsi(close, length)
plot(r, "RSI", color = r > upper ? color.red : r < lower ? color.green : color.purple)

top = hline(upper, "Overbought")
bottom = hline(lower, "Oversold")
fill(top, bottom, color = color.new(color.purple, 92))
` },
  { label: 'Supertrend', code: `//@version=6
// Follows the trend with a line that trails price by a multiple of its average range.
indicator("Supertrend", overlay = true)

atrLength = input.int(10, "ATR length", minval = 1)
factor = input.float(3.0, "Factor", minval = 0.5, step = 0.5)

// direction is -1 in an uptrend and 1 in a downtrend
[line1, direction] = ta.supertrend(factor, atrLength)

plot(direction < 0 ? line1 : na, "Up", color = color.green, linewidth = 2, style = plot.style_linebr)
plot(direction > 0 ? line1 : na, "Down", color = color.red, linewidth = 2, style = plot.style_linebr)
` },
  { label: "Yesterday's high and low", code: `//@version=6
// The previous day's high and low, for charts under a day.
indicator("Previous Day High / Low", overlay = true)

[dayHigh, dayLow] = request.security(syminfo.tickerid, "D", [high[1], low[1]], lookahead = barmerge.lookahead_on)

plot(dayHigh, "Previous high", color = color.green, style = plot.style_stepline)
plot(dayLow, "Previous low", color = color.red, style = plot.style_stepline)
` },
  { label: 'EMA cross with stops', strategy: true, code: `//@version=6
// Long when the fast EMA crosses above the slow one, short when it crosses below,
// with a stop loss and a take profit on every trade. Results appear in the Strategy tester.
strategy("EMA Cross Strategy", overlay = true, initial_capital = 10000,
     default_qty_type = strategy.percent_of_equity, default_qty_value = 100,
     commission_type = strategy.commission.percent, commission_value = 0.1)

fastLength = input.int(12, "Fast EMA", minval = 1)
slowLength = input.int(26, "Slow EMA", minval = 1)
stopPct = input.float(3, "Stop loss %", minval = 0.1, step = 0.5) / 100
targetPct = input.float(6, "Take profit %", minval = 0.1, step = 0.5) / 100

fast = ta.ema(close, fastLength)
slow = ta.ema(close, slowLength)
plot(fast, "Fast", color = color.aqua)
plot(slow, "Slow", color = color.orange)

if ta.crossover(fast, slow)
    strategy.entry("Long", strategy.long)
if ta.crossunder(fast, slow)
    strategy.entry("Short", strategy.short)

price = strategy.position_avg_price
if strategy.position_size > 0
    strategy.exit("Exit long", "Long", stop = price * (1 - stopPct), limit = price * (1 + targetPct))
if strategy.position_size < 0
    strategy.exit("Exit short", "Short", stop = price * (1 + stopPct), limit = price * (1 - targetPct))
` },
];

const code = (s) => `<code>${s}</code>`;
export const PINE_DOCS = `
<h4>Pine Script</h4>
<p>Scripts that start with ${code('//@version=5')} or ${code('//@version=6')} run as Pine Script. Paste one in and press Ctrl+Enter.</p>
<pre>//@version=6
indicator("Name", overlay = true)
len = input.int(14, "Length", minval = 1)
plot(ta.sma(close, len), "SMA", color = color.blue)</pre>
<h4>What works</h4>
<p>${code('var')}, ${code(':=')}, ${code('[1]')} history, ${code('if')}, ${code('switch')}, ${code('for')}, ${code('while')}, your own functions, types, methods and enums, arrays and maps.</p>
<p>${code('input.*')} ${code('math.*')} ${code('str.*')} ${code('color.*')} ${code('array.*')} ${code('map.*')} and the date functions.</p>
<p><b>ta.</b> ${code('sma ema wma rma hma vwma swma alma linreg stdev variance dev median highest lowest highestbars lowestbars change mom roc rsi macd bb bbw kc kcw stoch cci cmo cog tsi mfi wpr tr atr dmi supertrend sar vwap obv accdist pvt crossover crossunder cross barssince valuewhen pivothigh pivotlow rising falling cum percentrank correlation')}</p>
<p>${code('plot plotshape plotchar plotarrow hline fill bgcolor')}, plus ${code('line')}, ${code('label')}, ${code('box')} and one ${code('table')}.</p>
<p>${code('request.security()')} for higher timeframes of the chart's own symbol.</p>
<h4>Strategies</h4>
<p>${code('strategy.entry')} (market orders), ${code('strategy.close')}, ${code('strategy.close_all')} and ${code('strategy.exit')} with stop, limit, profit, loss or trailing values.</p>
<h4>What doesn't</h4>
<p>Pine v4 and older, libraries (${code('import')}), other symbols, matrices, limit and stop entries, and partial exits stop with an error that names the line.</p>
<p>${code('barcolor')}, ${code('plotcandle')}, ${code('alertcondition')}, ${code('linefill')} and ${code('polyline')} are skipped with a note in the console. The rest of the script still runs.</p>
<p class="ed-note">Results can differ a little from TradingView: the price data, how far back the chart goes and the backtest's order rules aren't the same.</p>`;
