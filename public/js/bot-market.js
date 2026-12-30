// What the market looked like at each signal of the bot: sentiment, how others are positioned, and unusually large
// orders. Only written into the bot's journal for the review file, never used for a trade. Read after the round of
// a candle is done, so it delays nothing. Everything here is Binance's public data: no key, no account.

const HOUR = 3600000, BIG = 10; // a big trade: ten times the median of the coin's recent ones
const r = (v, d = 2) => (Number.isFinite(v) ? Number(v.toFixed(d)) : null);
const sum = (l, f) => l.reduce((a, x) => a + f(x), 0);
const change = (l, key) => (l.length > 1 && l[0][key] > 0 ? r((l.at(-1)[key] / l[0][key] - 1) * 100) : null);
/** Where the last value stands among its own history, 0 to 100. */
const rank = (l) => { const h = l.filter(Number.isFinite), v = l.at(-1); return h.length >= 300 && Number.isFinite(v) ? (h.filter((x) => x <= v).length / h.length) * 100 : null; };

/** For breadth: which candles of a coin closed above their 50-candle average. Map time → 0/1. */
export function aboveOf(bars, n = 50) {
  const m = new Map();
  let s = 0;
  bars.forEach((b, i) => { s += b.close; if (i >= n) s -= bars[i - n].close; if (i >= n - 1) m.set(b.time, b.close > s / n ? 1 : 0); });
  return m;
}

/** The market's mood at a candle, 0 (fear) to 100 (greed): the mean place, within about five months, of Bitcoin's
 *  30-day move, its distance to the 30-day high, its calm, and the share of coins above their average. 4H candles. */
export function moodOf(btc, above) {
  const c = btc.map((b) => b.close), move = c.map((v, i) => (i >= 180 ? v / c[i - 180] : NaN)), high = c.map((v, i) => (i >= 179 ? v / Math.max(...c.slice(i - 179, i + 1)) : NaN));
  const ret = c.map((v, i) => (i ? v / c[i - 1] - 1 : NaN)), rough = c.map((_, i) => { if (i < 42) return NaN; const l = ret.slice(i - 41, i + 1), m = sum(l, (x) => x) / 42; return Math.sqrt(sum(l, (x) => (x - m) ** 2) / 41); });
  const wide = btc.map((b) => { let n = 0, up = 0; for (const m of above) { const v = m.get(b.time); if (v != null) { n++; up += v; } } return n >= 20 ? (up / n) * 100 : NaN; });
  const calm = rank(rough), parts = [rank(move), rank(high), calm == null ? null : 100 - calm, rank(wide)];
  return { mood: parts.every((x) => x != null) ? r(sum(parts, (x) => x) / 4, 0) : null, parts: parts.map((x) => r(x, 0)), above50: r(wide.at(-1), 0), btcFromHigh: r((high.at(-1) - 1) * 100) };
}

/** One coin at the close of its candle (at, ms). now: the order book and the last trades too, which have no past. */
export async function lookAt(get, symbol, at, now) {
  const s = `symbol=${encodeURIComponent(symbol)}`, data = (name) => `/futures/data/${name}?${s}&period=1h&limit=25&endTime=${at}`, missing = [];
  const part = async (name, path, make) => { try { const v = make(await get('BINANCEF', path)); if (v == null) missing.push(name); return v; } catch { missing.push(name); return null; } };
  const ratio = (l) => (l.length ? { now: r(+l.at(-1).longShortRatio, 3), day: change(l, 'longShortRatio') } : null);
  const out = {
    funding: await part('funding', `/fapi/v1/fundingRate?${s}&startTime=${at - 72 * HOUR}&endTime=${at}&limit=100`, (l) => (l.length ? { last: r(+l.at(-1).fundingRate * 100, 4), days3: r(sum(l, (x) => +x.fundingRate) * 100, 4) } : null)),
    openInterest: await part('openInterest', data('openInterestHist'), (l) => (l.length ? { usdt: r(+l.at(-1).sumOpenInterestValue, 0), day: change(l, 'sumOpenInterest'), h4: change(l.slice(-5), 'sumOpenInterest') } : null)),
    topTraders: await part('topTraders', data('topLongShortPositionRatio'), ratio),
    everyone: await part('everyone', data('globalLongShortAccountRatio'), ratio),
    // Who was in a hurry, and how large the trades were: 5-minute candles of the last day.
    flow: await part('flow', `/fapi/v1/klines?${s}&interval=5m&limit=288&endTime=${at - 1}`, (l) => {
      const v = (x) => sum(x, (k) => +k[7]), buy = (x) => r((sum(x, (k) => +k[10]) / v(x)) * 100, 1), size = (x) => v(x) / sum(x, (k) => +k[8]);
      if (l.length < 60 || !(v(l) > 0)) return null;
      const h4 = l.slice(-48), typical = size(l), top = h4.reduce((a, k) => (+k[7] > +a[7] ? k : a));
      return { buyDay: buy(l), buy4h: buy(h4), buy1h: buy(l.slice(-12)), tradeSize: r(typical, 0), tradeSize4h: r(size(h4) / typical), busiest5m: r(+top[7] / (v(l) / l.length), 1), busiestBuy: buy([top]) };
    }),
  };
  if (now) {
    out.bigTrades = await part('bigTrades', `/fapi/v1/aggTrades?${s}&limit=1000`, (l) => {
      const v = l.map((x) => +x.p * +x.q), typical = [...v].sort((a, b) => a - b)[v.length >> 1];
      if (v.length < 50) return null;
      const big = l.map((x, i) => ({ v: v[i], buy: !x.m })).filter((x) => x.v >= typical * BIG), all = sum(big, (x) => x.v), top = big.reduce((a, x) => (x.v > a.v ? x : a), { v: 0 });
      return { minutes: r((l.at(-1).T - l[0].T) / 60000, 1), typical: r(typical, 0), n: big.length, share: r((all / sum(v, (x) => x)) * 100, 1), buy: all ? r((sum(big, (x) => (x.buy ? x.v : 0)) / all) * 100, 1) : null, largest: r(top.v, 0), largestSide: top.v ? (top.buy ? 'buy' : 'sell') : null };
    });
    out.book = await part('book', `/fapi/v1/depth?${s}&limit=500`, (b) => {
      const bid = +b.bids[0]?.[0], ask = +b.asks[0]?.[0], mid = (bid + ask) / 2, side = (l) => { const x = l.map(([p, q]) => ({ gap: Math.abs(+p / mid - 1) * 100, v: p * q })).filter((o) => o.gap <= 2), top = x.reduce((a, o) => (o.v > a.v ? o : a), { v: 0 }); return { usdt: r(sum(x, (o) => o.v), 0), reach: r(x.at(-1)?.gap), wall: r(top.v, 0), wallAt: r(top.gap), wallTimes: r(top.v / (sum(x, (o) => o.v) / x.length), 1) }; };
      return mid > 0 ? { spread: r((ask / bid - 1) * 100, 3), bids: side(b.bids), asks: side(b.asks) } : null;
    });
  }
  return missing.length ? { ...out, missing } : out;
}
