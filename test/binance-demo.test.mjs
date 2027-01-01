// The bot's demo orders against a stand-in for Binance: fills, stops, lost answers, positions changed by hand.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DemoAccount, cut } from '../lib/binance-demo.mjs';
import { BotEngine, cleanConfig, newState } from '../public/js/bot-engine.js';
import { DemoBroker } from '../public/js/bot-demo.js';
import { Exchange, KEY, SECRET, clock } from './fake-binance.mjs';

clock.now = 1.8e12 - (1.8e12 % 14400000) + 5000;

const dir = mkdtempSync(path.join(tmpdir(), 'demo-')), file = path.join(dir, 'binance-demo.json');
const crypt = { available: () => true, encrypt: (s) => Buffer.from(s.split('').reverse().join('')), decrypt: (b) => b.toString().split('').reverse().join('') };
const BUY = [{ type: 'entry', id: 'Long', dir: 'long' }], SELL = [{ type: 'entry', id: 'Short', dir: 'short' }], OUT = [{ type: 'close', id: null }];
async function start(config = {}) {
  clock.now = Math.ceil(clock.now / 14400000) * 14400000 + 5000; // just after a candle's close
  const x = new Exchange(), account = new DemoAccount({ file, crypt, fetchFn: x.fetch, now: () => clock.now, wait: async () => {} });
  await account.connect({ key: KEY, secret: SECRET });
  const ask = async (name, arg) => (name === 'symbols' ? [...(await account.rules()).keys()] : account[name](arg || {}));
  const broker = new DemoBroker({ ask, now: () => clock.now }), w = { x, account, broker, orders: [], exits: [] };
  const bars = () => { const d = Math.floor(clock.now / 14400000) * 14400 - 14400; return Array.from({ length: 300 }, (_, k) => ({ time: d - (299 - k) * 14400, open: 100, high: 101, low: 99, close: 100, volume: 1 })).concat({ time: d + 14400, open: 100, high: 100, low: 100, close: x.real ?? 100, volume: 1 }); };
  const e = w.e = broker.engine = new BotEngine({ state: newState(cleanConfig({ coins: ['A'], source: 'list', btc: 'off', balance: 1000, size: 10, max: 10, ...config })), broker, candles: async () => bars(), run: async () => ({ equity: [100], next: { orders: w.orders, lots: w.lots || [], exits: w.exits } }), now: () => clock.now });
  e.state.started = clock.now;
  await broker.ready(e);
  w.signal = async (orders, lots = []) => { w.orders = orders; w.lots = lots; clock.now = Math.ceil(clock.now / 14400000) * 14400000 + 5000; await e.check('AUSDT'); };
  w.sync = async (n = 1) => { for (let i = 0; i < n; i++) { clock.now += 9000; await broker.sync(e); await new Promise((r) => { setTimeout(r, 2); }); } };
  return w;
}
const near = (a, b, d = 0.01) => assert.ok(Math.abs(a - b) <= d, `${a} is not ${b}`);

// numbers
assert.equal(cut(1.23456, '0.00100000'), '1.234');
assert.equal(cut(0.3, '0.1'), '0.3');
assert.equal(cut(1234.5, '10'), '1230');
assert.equal(cut(99.991, 0.01, true), '100.00');

// the key: refused, kept encrypted, never shown
{
  const x = new Exchange(), a = new DemoAccount({ file: path.join(dir, 'other.json'), crypt, fetchFn: x.fetch, now: () => clock.now });
  await assert.rejects(a.connect({ key: 'a'.repeat(40), secret: SECRET }), /Demo Trading/);
  assert.equal(a.status().connected, false);
  await assert.rejects(a.call('POST', '/fapi/v1/transfer'), /Not a request/);
}
// open, hold, close on the signal: the bot's balance moves as the account's
{
  const w = await start();
  assert.ok(!readFileSync(file, 'utf8').includes(SECRET) && !JSON.stringify(w.account.status()).includes(SECRET));
  assert.equal(w.x.dual, false);
  await w.signal(BUY);
  assert.equal(w.x.pos.AUSDT.q, 1);
  assert.equal(w.x.stops.length, 1);
  assert.equal(w.x.stops[0].triggerPrice, 75);
  await w.sync(3);
  assert.equal(w.e.state.positions.length, 1);
  w.x.set('AUSDT', 110);
  await w.sync();
  near(w.e.equity, 1009.95);
  await w.signal(OUT);
  assert.equal(w.x.pos.AUSDT.q, 0);
  assert.equal(w.x.stops.length, 0);
  near(w.e.state.balance - 1000, w.x.wallet - 5000, 1e-6);
  assert.equal(w.e.state.trades[0].why, 'Signal');
}
// the test order leaves nothing behind
{
  const w = await start(), r = await w.account.trial();
  assert.equal(r.symbol, 'AUSDT');
  assert.ok(r.usdt >= 20 && r.stop === 75 && w.x.pos.AUSDT.q === 0 && w.x.stops.length === 0);
}
// the stop goes off at Binance, also while the app is closed
{
  const w = await start();
  await w.signal(BUY);
  await w.sync();
  w.x.set('AUSDT', 74);
  clock.now += 5 * 3600000;
  await w.sync(3);
  assert.equal(w.e.state.positions.length, 0);
  assert.equal(w.e.state.trades[0].why, 'Safety stop');
  near(w.e.state.trades[0].out, 74);
  near(w.e.state.balance - 1000, w.x.wallet - 5000, 1e-6);
}
// closed by hand at Binance; then a part of it
{
  const w = await start();
  await w.signal(BUY);
  await w.sync();
  w.x.set('AUSDT', 120);
  w.x.fill('AUSDT', 'SELL', 0.4, 900);
  await w.sync(3);
  near(w.e.state.positions[0].qty, 0.6, 1e-9);
  assert.equal(w.e.state.trades[0].why, 'Closed at Binance');
  await w.sync(8);
  assert.equal(w.x.stops.length, 1);
  near(w.x.stops[0].quantity, 0.6, 1e-9);
  w.x.fill('AUSDT', 'SELL', 0.6, 901);
  await w.sync(3);
  assert.equal(w.e.state.positions.length, 0);
  near(w.e.state.balance - 1000, w.x.wallet - 5000, 1e-6);
  await w.sync(8);
  assert.equal(w.x.stops.length, 0, 'the stop left over is taken away');
}
// answers that get lost
{
  const w = await start();
  w.x.lose = 'POST /fapi/v1/order'; // the order arrived all the same
  await w.signal(BUY);
  assert.equal(w.e.state.positions.length, 1);
  assert.equal(w.x.pos.AUSDT.q, 1, 'bought once');
  w.x.lose = 'POST /fapi/v1/order';
  await w.signal(OUT);
  assert.equal(w.x.pos.AUSDT.q, 0);
  assert.equal(w.e.state.trades.length, 1);
}
// the whole connection goes away in the middle of an opening order: what was bought is sold again
{
  const w = await start(), fetchNow = w.account.fetchFn;
  let down = false;
  w.account.fetchFn = async (u, o) => { if (down) throw new Error('down'); const r = await fetchNow(u, o); if (o.method === 'POST' && u.includes('/v1/order?')) { down = true; throw new Error('down'); } return r; };
  await w.signal(BUY);
  assert.equal(w.e.state.positions.length, 0);
  assert.equal(w.x.pos.AUSDT.q, 1);
  w.account.fetchFn = fetchNow;
  await w.sync(2);
  assert.equal(w.x.pos.AUSDT.q, 0);
  assert.equal(w.e.state.pending.length, 0);
}
// a close that fails is tried again
{
  const w = await start();
  await w.signal(BUY);
  w.x.refuse['POST /fapi/v1/order'] = -1000;
  await w.signal(OUT);
  assert.equal(w.e.state.positions.length, 1);
  await w.sync(2);
  w.x.refuse = {};
  await w.sync(2);
  assert.equal(w.e.state.positions.length, 0);
  assert.equal(w.e.state.trades[0].why, 'Signal');
  assert.equal(w.e.state.log.filter((l) => /could not be closed/.test(l.text)).length, 1);
}
// no stop order possible: no position
{
  const w = await start();
  w.x.refuse['POST /fapi/v1/algoOrder'] = -4000;
  await w.signal(BUY);
  assert.equal(w.x.pos.AUSDT.q, 0);
  assert.equal(w.e.state.positions.length, 0);
}
// a stop somebody deleted comes back; a trailing stop follows
{
  const w = await start();
  w.exits = [{ from: null, trailing: 5 }];
  await w.signal(BUY);
  await w.sync();
  near(w.x.stops[0].triggerPrice, 95);
  w.x.set('AUSDT', 120);
  await w.sync(2);
  assert.equal(w.x.stops.length, 1);
  near(w.x.stops[0].triggerPrice, 114);
  w.x.stops[0].algoStatus = 'CANCELED';
  await w.sync(9);
  assert.equal(w.x.stops.length, 1);
  w.x.set('AUSDT', 113);
  await w.sync(3);
  assert.equal(w.e.state.trades[0].why, 'Trailing stop');
}
// short, then the other way round
{
  const w = await start();
  await w.signal(SELL);
  assert.equal(w.x.pos.AUSDT.q, -1);
  assert.equal(w.x.stops[0].triggerPrice, 125);
  await w.signal(BUY);
  assert.ok(w.x.pos.AUSDT.q > 0.99 && w.e.state.positions.length === 1 && w.x.stops.length === 1);
}
// what is refused: somebody's own position, a price that is off, an order too small, too little money
{
  const w = await start();
  w.x.fill('AUSDT', 'BUY', 3, 1);
  await w.signal(BUY);
  assert.match(w.e.state.log[0].text, /isn't the bot's/);
  assert.equal(w.x.pos.AUSDT.q, 3);
  await w.sync(9);
  assert.equal(w.x.pos.AUSDT.q, 3, 'and it is left alone');
  const v = await start();
  v.x.real = 90;
  await v.signal(BUY);
  assert.match(v.e.state.log[0].text, /away from the one of the signal/);
  const s = await start({ size: 1 });
  await s.signal(BUY);
  assert.match(s.e.state.log[0].text, /smallest order/);
  await assert.rejects(start({ balance: 9000 }), /5000 USDT free/);
}
// the fill's price comes late, or never: the position still gets its stop, and is never undone for it
for (const late of [2, 99]) {
  const w = await start();
  w.x.late = late;
  await w.signal(BUY);
  w.x.late = 0;
  near(w.e.state.positions[0].price, 100, 1e-9);
  near(w.x.stops[0].triggerPrice, 75, 1e-9);
  w.x.late = late;
  await w.signal(OUT);
  assert.ok(Number.isFinite(w.e.state.balance) && !w.x.stops.length);
}
// price steps too coarse for a stop: nothing is bought
{
  const x = new Exchange(), a = new DemoAccount({ file: path.join(dir, 'steps.json'), crypt, fetchFn: x.fetch, now: () => clock.now, wait: async () => {} });
  await a.connect({ key: KEY, secret: SECRET });
  for (const price of [0.012, 0.05]) {
    x.price.BUSDT = price;
    await assert.rejects(a.open({ symbol: 'BUSDT', side: 'long', usdt: 9, price, leverage: 1, stop: 25, have: 0, id: 'steps1' }), /smallest order|too coarse/);
    await assert.rejects(a.open({ symbol: 'BUSDT', side: 'long', usdt: 21, price: price, leverage: 1, stop: 25, have: 0, id: 'steps2' }), /smallest order|too coarse/);
  }
  x.price.BUSDT = 0.03;
  await assert.rejects(a.open({ symbol: 'BUSDT', side: 'long', usdt: 25, price: 0.03, leverage: 1, stop: 25, have: 0, id: 'steps3' }), /too coarse/);
  assert.equal(x.orders.length, 0);
}
// funding of the bot's own coins
{
  const w = await start();
  await w.signal(BUY);
  clock.now += 3600000;
  w.x.income.push({ symbol: 'AUSDT', time: clock.now - 1000, income: '-0.5', asset: 'USDT' }, { symbol: 'BUSDT', time: clock.now - 1000, income: '-7', asset: 'USDT' });
  const before = w.e.state.balance;
  await w.sync(80);
  near(w.e.state.balance - before, -0.5, 1e-9);
  await w.signal(OUT);
  near(w.e.state.trades[0].fund, -0.5, 1e-9);
}
rmSync(dir, { recursive: true, force: true });
console.log('ok: the bot on the demo');
