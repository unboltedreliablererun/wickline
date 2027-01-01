// A stand-in for Binance's futures, for the tests of the bot's orders: fills, stops, lost answers, the key's rights.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { HOST } from '../lib/binance-demo.mjs';

export const KEY = 'k'.repeat(40), SECRET = 's'.repeat(40);
export const clock = { now: 0 };

/** Binance's futures, as far as the bot uses them. */
export class Exchange {
  constructor(hosts = [HOST]) { Object.assign(this, { hosts, rights: { enableReading: true, enableFutures: true, ipRestrict: true }, price: { AUSDT: 100, BUSDT: 2 }, pos: {}, orders: [], algo: [], trades: [], income: [], wallet: 5000, dual: true, calls: [], lose: null, refuse: {}, late: 0, id: 1 }); }
  fill(symbol, side, qty, orderId) {
    const s = side === 'BUY' ? 1 : -1, p = this.pos[symbol] || { q: 0, e: 0 }, px = this.price[symbol], fee = px * qty * 0.0005;
    if (p.q * s >= 0) p.e = (p.e * Math.abs(p.q) + px * qty) / (Math.abs(p.q) + qty); else this.wallet += (px - p.e) * qty * Math.sign(p.q);
    p.q = Number((p.q + s * qty).toFixed(6)); this.pos[symbol] = p; this.wallet -= fee;
    this.trades.push({ symbol, side, qty: String(qty), price: String(px), commission: String(fee), commissionAsset: 'USDT', time: clock.now, orderId });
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
    assert.ok(this.hosts.includes(u.origin), `not a place to ask: ${u.origin}`);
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
      case 'GET /sapi/v1/account/apiRestrictions': return send(this.rights);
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
        return send(this.late ? { ...o, avgPrice: '0.00', cumQuote: '0' } : o);
      }
      case 'GET /fapi/v1/order': { const o = this.orders.find((x) => x.clientOrderId === q.origClientOrderId); if (o && this.late && --this.late) return send({ ...o, avgPrice: '0.00', cumQuote: '0' }); return o ? send(o) : no(-2013); }
      case 'GET /fapi/v1/userTrades': return send(this.late ? [] : this.trades.filter((x) => x.symbol === q.symbol && (!q.orderId || String(x.orderId) === q.orderId) && (!q.startTime || (x.time >= q.startTime && x.time <= q.endTime))));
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
