// What the bot notes about the market at a signal. node test/bot-market.test.mjs
import assert from 'node:assert/strict';
import { aboveOf, lookAt, moodOf } from '../public/js/bot-market.js';

const F = 14400, bars = (n, f) => Array.from({ length: n }, (_, i) => ({ time: i * F, close: f(i) }));
{ // above the 50-candle average, only once there are 50
  const m = aboveOf(bars(60, (i) => 100 + i));
  assert.equal(m.size, 11);
  assert.equal(m.get(59 * F), 1);
  assert.equal(aboveOf(bars(60, (i) => 100 - i)).get(59 * F), 0);
}
{ // a calm rise with every coin up is greed, a crash with every coin down is fear
  const wave = (i) => 100 + 10 * Math.sin(i / 60) + Math.sin(i), up = bars(1000, (i) => (i < 900 ? wave(i) : wave(899) * 1.004 ** (i - 899))), down = bars(1000, (i) => (i < 980 ? wave(i) : wave(979) * (i % 2 ? 0.9 : 0.97) ** (i - 979)));
  const hi = moodOf(up, Array.from({ length: 30 }, () => aboveOf(up))), lo = moodOf(down, Array.from({ length: 30 }, () => aboveOf(down)));
  assert.ok(hi.mood > 75 && hi.above50 === 100, JSON.stringify(hi));
  assert.ok(lo.mood < 25 && lo.above50 === 0, JSON.stringify(lo));
  assert.equal(moodOf(up, []).mood, null); // too few coins: no mood
}
const AT = 1.8e12, asked = [];
const get = async (_, path) => {
  asked.push(path);
  if (path.includes('fundingRate')) return Array.from({ length: 9 }, () => ({ fundingRate: '0.00010000' }));
  if (path.includes('openInterestHist')) return Array.from({ length: 25 }, (_, i) => ({ sumOpenInterest: String(100 + i), sumOpenInterestValue: String(1e6 + i) }));
  if (path.includes('topLongShort')) return Array.from({ length: 25 }, (_, i) => ({ longShortRatio: String(1 + i / 24) }));
  if (path.includes('global')) throw new Error('400');
  if (path.includes('klines')) return Array.from({ length: 288 }, (_, i) => [0, 0, 0, 0, 0, 0, 0, i === 287 ? '10000' : '1000', 10, 0, i === 287 ? '9000' : '500', 0]);
  if (path.includes('aggTrades')) return Array.from({ length: 1000 }, (_, i) => ({ p: '10', q: i === 500 ? '900' : i === 600 ? '100' : '1', T: AT + i * 60, m: i === 600 }));
  if (path.includes('depth')) return { bids: Array.from({ length: 500 }, (_, i) => [String(100 - i / 100), i === 50 ? '99' : '1']), asks: Array.from({ length: 500 }, (_, i) => [String(100.01 + i / 100), '1']) };
  throw new Error(path);
};
{
  const x = await lookAt(get, 'ABCUSDT', AT, true);
  assert.deepEqual(x.missing, ['everyone']); // one that fails doesn't lose the others
  assert.deepEqual(x.funding, { last: 0.01, days3: 0.09 });
  assert.deepEqual(x.openInterest, { usdt: 1000024, day: 24, h4: 3.33 });
  assert.deepEqual(x.topTraders, { now: 2, day: 100 });
  assert.deepEqual([x.flow.buyDay, x.flow.busiestBuy, x.flow.busiest5m], [51.3, 90, 9.7]);
  assert.deepEqual([x.bigTrades.n, x.bigTrades.largest, x.bigTrades.largestSide, x.bigTrades.buy], [2, 9000, 'buy', 90]);
  assert.equal(x.book.bids.wall, 9851);
  assert.equal(x.book.asks.wallTimes, 1);
  assert.ok(JSON.stringify(x).length < 1100);
}
{ // hours later: nothing of now, and nothing after the candle
  asked.length = 0;
  const x = await lookAt(get, 'ABCUSDT', AT, false);
  assert.ok(!x.book && !x.bigTrades && !asked.some((p) => /depth|aggTrades/.test(p)));
  assert.ok(asked.every((p) => p.includes(`endTime=${AT}`) || p.includes(`endTime=${AT - 1}`)));
}
console.log('bot market: all ok');
