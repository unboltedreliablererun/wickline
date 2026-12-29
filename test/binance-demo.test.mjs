// The bot's demo orders against a stand-in for Binance: fills, stops, lost answers, positions changed by hand.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHmac } from 'node:crypto';
import { DemoAccount, HOST, cut } from '../lib/binance-demo.mjs';
import { BotEngine, cleanConfig, newState } from '../public/js/bot-engine.js';
import { DemoBroker } from '../public/js/bot-demo.js';

const KEY = 'k'.repeat(40), SECRET = 's'.repeat(40);
let T = 1.8e12 - (1.8e12 % 14400000) + 5000;

/** Binance's demo, as far as the bot uses it. */
class Exchange {
  constructor() { Object.assign(this, { price: { AUSDT: 100, BUSDT: 2 }, pos: {}, orders: [], algo: [], trades: [], income: [], wallet: 5000, dual: true, calls: [], lose: null, refuse: {}, id: 1 }); }
  fill(symbol, side, qty, orderId) {
    const s = side === 'BUY' ? 1 : -1, p = this.pos[symbol] || { q: 0, e: 0 }, px = this.price[symbol], fee = px * qty * 0.0005;
    if (p.q * s >= 0) p.e = (p.e * Math.abs(p.q) + px * qty) / (Math.abs(p.q) + qty); else this.wallet += (px - p.e) * qty * Math.sign(p.q);
    p.q = Number((p.q + s * qty).toFixed(6)); this.pos[symbol] = p; this.wallet -= fee;
    this.trades.push({ symbol, side, qty: String(qty), price: String(px), commission: String(fee), commissionAsset: 'USDT', time: T, orderId });
  }
  set(symbol, price) {
    this.price[symbol] = price;
    for (const a of this.algo.filter((x) => x.symbol === symbol && x.algoStatus === 'NEW')) {
      if (a.side === 'SELL' ? price > a.triggerPrice : price < a.triggerPrice) continue;
      const p = this.pos[symbol]?.q || 0, q = Math.min(Math.abs(p), a.quantity);
      a.algoStatus = 'TRIGGERED';
      if (q && Math.sign(p) === (a.side === 'SELL' ? 1 : -1)) this.fill(symbol, a.side, q, this.id++);
    }
  }
  fetch = async (address, { method, headers }) => {
    const u = new URL(address), q = Object.fromEntries(u.searchParams), route = `${method} ${u.pathname}`;
    assert.equal(u.origin, HOST, 'only the demo is ever asked');
    this.calls.push(route);
    const send = (body, status = 200) => ({ ok: status < 400, status, headers: new Headers(), json: async () => body }), no = (code, msg = 'no') => send({ code, msg }, 400);
    if (q.signature) {
      const [plain] = u.search.slice(1).split('&signature=');
      if (headers['X-MBX-APIKEY'] !== KEY || createHmac('sha256', SECRET).update(plain).digest('hex') !== q.signature) return no(-2015);
    }
    if (this.refuse[route]) return no(this.refuse[route], 'refused');
    const answer = this.answer(route, q, send, no), lost = this.lose === route;
    if (lost) { this.lose = null; throw new Error('connection lost'); }
    return answer;
  };
  answer(route, q, send, no) {
    const market = { filterType: 'MARKET_LOT_SIZE', stepSize: '0.001', minQty: '0.001', maxQty: '1000' };
    switch (route) {
      case 'GET /fapi/v1/exchangeInfo': return send({ symbols: Object.keys(this.price).map((symbol) => ({ symbol, status: 'TRADING', contractType: 'PERPETUAL', filters: [{ filterType: 'LOT_SIZE', stepSize: '0.001', minQty: '0.001', maxQty: '1000' }, market, { filterType: 'PRICE_FILTER', tickSize: '0.0100' }, { filterType: 'MIN_NOTIONAL', notional: '20' }] })) });
      case 'GET /fapi/v1/ticker/bookTicker': return send({ askPrice: String(this.price[q.symbol]), bidPrice: String(this.price[q.symbol]) });
      case 'GET /fapi/v3/account': return send({ totalWalletBalance: String(this.wallet), availableBalance: String(this.wallet) });
      case 'GET /fapi/v3/positionRisk': return send(Object.entries(this.pos).filter(([s, p]) => p.q && (!q.symbol || q.symbol === s)).map(([symbol, p]) => ({ symbol, positionAmt: String(p.q), entryPrice: String(p.e), markPrice: String(this.price[symbol]), unRealizedProfit: '0' })));
      case 'GET /fapi/v1/positionSide/dual': return send({ dualSidePosition: this.dual });
      case 'POST /fapi/v1/positionSide/dual': this.dual = false; return send({ code: 200 });
      case 'POST /fapi/v1/leverage': case 'POST /fapi/v1/marginType': return send({ code: 200 });
      case 'POST /fapi/v1/order': {
        const p = this.pos[q.symbol]?.q || 0;
        let qty = Number(q.quantity);
        if (q.reduceOnly) { if (!p || Math.sign(p) === (q.side === 'BUY' ? 1 : -1)) return no(-2022); qty = Math.min(qty, Math.abs(p)); }
        const o = { orderId: this.id++, clientOrderId: q.newClientOrderId, symbol: q.symbol, status: 'FILLED', executedQty: String(qty), avgPrice: String(this.price[q.symbol]) };
        this.orders.push(o); this.fill(q.symbol, q.side, qty, o.orderId);
        return send(o);
      }
      case 'GET /fapi/v1/order': { const o = this.orders.find((x) => x.clientOrderId === q.origClientOrderId); return o ? send(o) : no(-2013); }
      case 'GET /fapi/v1/userTrades': return send(this.trades.filter((x) => x.symbol === q.symbol && (!q.orderId || String(x.orderId) === q.orderId) && (!q.startTime || (x.time >= q.startTime && x.time <= q.endTime))));
      case 'GET /fapi/v1/income': return send(this.income.filter((x) => x.time >= q.startTime));
      case 'POST /fapi/v1/algoOrder': {
        assert.equal(q.reduceOnly, 'true');
        const at = Number(q.triggerPrice), px = this.price[q.symbol];
        if (q.side === 'SELL' ? px <= at : px >= at) return no(-2021);
        const a = { algoId: this.id++, clientAlgoId: q.clientAlgoId, symbol: q.symbol, side: q.side, quantity: Number(q.quantity), triggerPrice: at, algoStatus: 'NEW' };
        this.algo.push(a);
        return send(a);
      }
      case 'DELETE /fapi/v1/algoOrder': { const a = this.algo.find((x) => String(x.algoId) === q.algoId && x.algoStatus === 'NEW'); if (!a) return no(-2011); a.algoStatus = 'CANCELED'; return send({ code: 200 }); }
      case 'GET /fapi/v1/algoOrder': return send(this.algo.find((x) => String(x.algoId) === q.algoId));
      case 'GET /fapi/v1/openAlgoOrders': return send(this.algo.filter((x) => x.algoStatus === 'NEW'));
      default: throw new Error(`Not expected: ${route}`);
    }
  }
  get stops() { return this.algo.filter((x) => x.algoStatus === 'NEW'); }
}

const dir = mkdtempSync(path.join(tmpdir(), 'demo-')), file = path.join(dir, 'binance-demo.json');
const crypt = { available: () => true, encrypt: (s) => Buffer.from(s.split('').reverse().join('')), decrypt: (b) => b.toString().split('').reverse().join('') };
const BUY = [{ type: 'entry', id: 'Long', dir: 'long' }], SELL = [{ type: 'entry', id: 'Short', dir: 'short' }], OUT = [{ type: 'close', id: null }];
async function start(config = {}) {
  T = Math.ceil(T / 14400000) * 14400000 + 5000; // just after a candle's close
  const x = new Exchange(), account = new DemoAccount({ file, crypt, fetchFn: x.fetch, now: () => T, wait: async () => {} });
  await account.connect({ key: KEY, secret: SECRET });
  const ask = async (name, arg) => (name === 'symbols' ? [...(await account.rules()).keys()] : account[name](arg || {}));
  const broker = new DemoBroker({ ask, now: () => T }), w = { x, account, broker, orders: [], exits: [] };
  const bars = () => { const d = Math.floor(T / 14400000) * 14400 - 14400; return Array.from({ length: 300 }, (_, k) => ({ time: d - (299 - k) * 14400, open: 100, high: 101, low: 99, close: 100, volume: 1 })).concat({ time: d + 14400, open: 100, high: 100, low: 100, close: x.real ?? 100, volume: 1 }); };
  const e = w.e = broker.engine = new BotEngine({ state: newState(cleanConfig({ coins: ['A'], source: 'list', btc: 'off', balance: 1000, size: 10, max: 10, ...config })), broker, candles: async () => bars(), run: async () => ({ equity: [100], next: { orders: w.orders, lots: w.lots || [], exits: w.exits } }), now: () => T });
  e.state.started = T;
  await broker.ready(e);
  w.signal = async (orders, lots = []) => { w.orders = orders; w.lots = lots; T = Math.ceil(T / 14400000) * 14400000 + 5000; await e.check('AUSDT'); };
  w.sync = async (n = 1) => { for (let i = 0; i < n; i++) { T += 9000; await broker.sync(e); await new Promise((r) => { setTimeout(r, 2); }); } };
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
  const x = new Exchange(), a = new DemoAccount({ file: path.join(dir, 'other.json'), crypt, fetchFn: x.fetch, now: () => T });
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
  T += 5 * 3600000;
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
  assert.match(v.e.state.log[0].text, /away from the real one/);
  const s = await start({ size: 1 });
  await s.signal(BUY);
  assert.match(s.e.state.log[0].text, /smallest order/);
  await assert.rejects(start({ balance: 9000 }), /5000 USDT free/);
}
// funding of the bot's own coins
{
  const w = await start();
  await w.signal(BUY);
  T += 3600000;
  w.x.income.push({ symbol: 'AUSDT', time: T - 1000, income: '-0.5', asset: 'USDT' }, { symbol: 'BUSDT', time: T - 1000, income: '-7', asset: 'USDT' });
  const before = w.e.state.balance;
  await w.sync(80);
  near(w.e.state.balance - before, -0.5, 1e-9);
  await w.signal(OUT);
  near(w.e.state.trades[0].fund, -0.5, 1e-9);
}
rmSync(dir, { recursive: true, force: true });
console.log('ok: the bot on the demo');
