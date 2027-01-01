// The bot's orders on Binance's Demo Trading for USDⓈ-M futures: pretend money, Binance's own order handling.
//
//  - HOST is the only address in this file, and it's the demo's. A key of the real account doesn't work there,
//    and a demo key doesn't work anywhere else. lib/binance-live.mjs builds on this class for real money, with a
//    key and limits of its own; the read-only connection of the charts and the wallet is desktop/binance.mjs.
//  - The key is kept as the real one is: encrypted on disk, never given back to the page, never through the
//    built-in server.
//  - ROUTES is every request this file can make. Nothing here can move money out of the account.
//  - A position is never left without a stop order at Binance: when the stop can't be placed, the trade is undone.

import { createHmac } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, rmSync, mkdirSync } from 'node:fs';
import path from 'node:path';

export const HOST = 'https://demo-fapi.binance.com';
const ROUTES = new Set(['GET /fapi/v1/time', 'GET /fapi/v1/exchangeInfo', 'GET /fapi/v1/ticker/bookTicker', 'GET /fapi/v3/account', 'GET /fapi/v3/positionRisk',
  'GET /fapi/v1/positionSide/dual', 'POST /fapi/v1/positionSide/dual', 'POST /fapi/v1/leverage', 'POST /fapi/v1/marginType', 'GET /fapi/v1/order', 'POST /fapi/v1/order', 'GET /fapi/v1/userTrades',
  'GET /fapi/v1/income', 'GET /fapi/v1/algoOrder', 'POST /fapi/v1/algoOrder', 'DELETE /fapi/v1/algoOrder', 'GET /fapi/v1/openAlgoOrders']);
const OPEN = new Set(['/fapi/v1/time', '/fapi/v1/exchangeInfo', '/fapi/v1/ticker/bookTicker']); // public: sent without the key
const HOUR = 3600000, WEEK = 7 * 24 * HOUR;
const GAP = 2;           // %: how far the demo's price may be from the real one the signal came from
const MAX_LEVERAGE = 20, MAX_USDT = 1e6, FEE = 0.0005;
export const DOLLARS = new Set(['USDT', 'USDC', 'BFUSD', 'FDUSD']);
export const fail = (code, message) => Object.assign(new Error(message), { code });
export const num = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };

/** v cut to a multiple of the step, as text without rounding dust: cut(1.23456, '0.001') → "1.234". */
export function cut(v, step, up = false) {
  const s = Number(step), decimals = Math.max(0, (/\.(\d*?)0*$/.exec(Number(step).toFixed(12))?.[1] || '').length);
  return ((up ? Math.ceil(v / s - 1e-9) : Math.floor(v / s + 1e-9)) * s).toFixed(decimals);
}

export class DemoAccount {
  /** crypt: { available(), encrypt(text) → Buffer, decrypt(Buffer) → text }. */
  constructor({ file, crypt, fetchFn = (...a) => fetch(...a), now = Date.now, wait = (ms) => new Promise((r) => { setTimeout(r, ms); }) }) {
    Object.assign(this, { file, crypt, fetchFn, now, wait });
    this.keys = null;
    this.kept = false;
    this.offset = 0; // ms the demo's clock is ahead of this computer's
    this.waitUntil = 0;
    this.leverages = new Map();
    this.more = {}; // kept with the key
    try {
      const { key, secret, ...more } = JSON.parse(crypt.decrypt(Buffer.from(JSON.parse(readFileSync(file, 'utf8')).data, 'base64')));
      if (key && secret) { this.keys = { key, secret }; this.more = more; this.kept = true; }
    } catch { /* none saved, or not readable here */ }
  }

  // What differs for real money.
  get routes() { return ROUTES; }
  hostOf() { return HOST; }
  get text() { return { name: "Binance's demo", on: 'on the demo', account: 'demo account', key: "It must be made in Demo Trading (demo.binance.com): a key of the real account doesn't work here" }; }

  status() { return { connected: !!this.keys, key: this.keys ? `${this.keys.key.slice(0, 4)}…${this.keys.key.slice(-4)}` : null, kept: this.kept }; }

  async connect({ key, secret } = {}) {
    const next = { key: String(key || '').trim(), secret: String(secret || '').trim() };
    if (!/^[A-Za-z0-9]{16,128}$/.test(next.key) || !/^[A-Za-z0-9]{16,128}$/.test(next.secret)) throw fail('format', "That doesn't look like an API key and secret key");
    await this.call('GET', '/fapi/v3/account', {}, next);
    this.keys = next;
    this.leverages.clear();
    this.keep();
    return this.status();
  }

  keep() {
    const next = this.keys;
    this.kept = false;
    if (this.crypt.available()) {
      try {
        mkdirSync(path.dirname(this.file), { recursive: true });
        writeFileSync(`${this.file}.tmp`, JSON.stringify({ data: this.crypt.encrypt(JSON.stringify({ ...next, ...this.more })).toString('base64') }), { mode: 0o600 });
        renameSync(`${this.file}.tmp`, this.file);
        this.kept = true;
      } catch { /* kept until the app closes */ }
    }
  }

  disconnect() {
    this.keys = null;
    this.kept = false;
    for (const f of [this.file, `${this.file}.tmp`]) rmSync(f, { force: true });
    return this.status();
  }

  /** One request. An error's `binance` is Binance's own code; code 'unknown': no answer came, so an order may or may not have arrived. */
  async call(method, url, params = {}, keys = this.keys, retry = true) {
    if (!this.routes.has(`${method} ${url}`)) throw fail('route', 'Not a request this app makes');
    const signed = !OPEN.has(url);
    if (signed && !keys) throw fail('none', 'No key is connected');
    if (this.now() < this.waitUntil) throw fail('busy', 'Binance asked to slow down: trying again shortly');
    let q = new URLSearchParams(signed ? { ...params, recvWindow: '10000', timestamp: String(this.now() + this.offset) } : params).toString();
    if (signed) q += `&signature=${createHmac('sha256', keys.secret).update(q).digest('hex')}`;
    let r, body;
    try {
      r = await this.fetchFn(`${this.hostOf(url)}${url}${q ? `?${q}` : ''}`, { method, redirect: 'error', headers: signed ? { 'X-MBX-APIKEY': keys.key } : {}, signal: AbortSignal.timeout(12000) });
      body = await r.json().catch(() => null);
    } catch { throw fail(method === 'GET' ? 'network' : 'unknown', `Can't reach ${this.text.name}. Your network or internet provider may block it`); }
    if (r.ok && body != null) return body;
    const code = body?.code, more = (e) => Object.assign(e, { binance: code });
    if (r.status === 429 || r.status === 418) {
      this.waitUntil = this.now() + Math.min(3600, Number(r.headers?.get?.('Retry-After')) || 60) * 1000;
      throw fail('busy', 'Binance asked to slow down: trying again shortly');
    }
    if (code === -1021 && retry) {
      const t = await this.call('GET', '/fapi/v1/time').catch(() => null);
      if (t?.serverTime) this.offset = t.serverTime - this.now();
      return this.call(method, url, params, keys, false);
    }
    if ([-2015, -2014, -2008, -1022].includes(code) || r.status === 401) throw more(fail('auth', `${this.text.name} refused the key. ${this.text.key}`));
    if (r.status === 403 || r.status === 451) throw fail('blocked', 'Binance refuses connections from this network or country');
    if (method !== 'GET' && (r.status >= 500 || r.ok || code === -1006 || code === -1007)) throw more(fail('unknown', 'Binance gave no clear answer'));
    throw more(fail('api', String(body?.msg || `Binance answered with HTTP ${r.status}`).slice(0, 160)));
  }

  // --- what the demo trades ---------------------------------------------------------------------
  /** symbol → { step, min, max, notional, tick } of the perpetual contracts that trade now. */
  async rules() {
    if (this.info && this.now() - this.info.t < HOUR) return this.info.map;
    const { symbols = [] } = await this.call('GET', '/fapi/v1/exchangeInfo'), map = new Map();
    for (const s of symbols) {
      if (s.status !== 'TRADING' || s.contractType !== 'PERPETUAL') continue;
      const f = Object.fromEntries((s.filters || []).map((x) => [x.filterType, x])), lot = f.LOT_SIZE || {}, market = f.MARKET_LOT_SIZE || {};
      const step = Math.max(num(lot.stepSize), num(market.stepSize));
      if (!(step > 0)) continue;
      map.set(s.symbol, { step, min: Math.max(num(lot.minQty), num(market.minQty)), max: num(market.maxQty) || num(lot.maxQty) || Infinity, notional: num(f.MIN_NOTIONAL?.notional), tick: num(f.PRICE_FILTER?.tickSize) || 1e-8 });
    }
    this.info = { t: this.now(), map };
    return map;
  }

  async rule(symbol) {
    const r = (await this.rules()).get(String(symbol));
    if (!r) throw fail('symbol', `${String(symbol).slice(0, 40)} isn't ${this.text.on}`);
    return r;
  }

  // --- the account ------------------------------------------------------------------------------
  /** The account holds a long and a short of one coin apart: the bot needs them together. */
  oneWay() { return this.call('POST', '/fapi/v1/positionSide/dual', { dualSidePosition: 'false' }); }

  /** Ready for the bot: one position per coin (long and short net out). → { wallet, available } */
  async prepare() {
    const { dualSidePosition } = await this.call('GET', '/fapi/v1/positionSide/dual');
    if (dualSidePosition === true || dualSidePosition === 'true') {
      try { await this.oneWay(); } catch (e) {
        if (e.binance !== -4059) throw fail('mode', `The ${this.text.account} is in Hedge Mode. Close its positions and orders, or switch it to One-way Mode in the futures preferences`);
      }
    }
    const a = await this.account();
    return { wallet: a.wallet, available: a.available };
  }

  async account() {
    const [a, list] = await Promise.all([this.call('GET', '/fapi/v3/account'), this.call('GET', '/fapi/v3/positionRisk')]);
    return { wallet: num(a.totalWalletBalance), available: num(a.availableBalance),
      positions: list.filter((p) => num(p.positionAmt)).map((p) => ({ symbol: p.symbol, qty: num(p.positionAmt), entry: num(p.entryPrice), mark: num(p.markPrice), pnl: num(p.unRealizedProfit), liq: num(p.liquidationPrice) || null })) };
  }

  /** The stop orders waiting at Binance: [{ id, name, symbol, trigger }]. */
  async stops() {
    const r = await this.call('GET', '/fapi/v1/openAlgoOrders'), list = Array.isArray(r) ? r : r.orders || [];
    return list.map((o) => ({ id: String(o.algoId), name: String(o.clientAlgoId || ''), symbol: o.symbol, trigger: num(o.triggerPrice) }));
  }

  /** Whether a stop order went off. */
  async fired({ id }) {
    const o = await this.call('GET', '/fapi/v1/algoOrder', { algoId: String(id) });
    return /TRIGGER|FINISH/i.test(String(o.algoStatus));
  }

  /** What closed a position: the fills on one side in the last `ago` ms (the clocks may differ), as { price, qty, fee }; null when there are none. */
  async fills({ symbol, side, ago }) {
    const all = [], now = this.now() + this.offset;
    for (let from = now - Math.min(Math.max(num(ago), 0), 12 * WEEK); from < now; from += WEEK) all.push(...await this.call('GET', '/fapi/v1/userTrades', { symbol: String(symbol), startTime: String(Math.floor(from)), endTime: String(Math.floor(Math.min(now + 5000, from + WEEK - 1))), limit: '1000' }));
    return this.sum(all.filter((t) => t.side === (side === 'long' ? 'SELL' : 'BUY')));
  }

  sum(trades) {
    const qty = trades.reduce((s, t) => s + num(t.qty), 0), cost = trades.reduce((s, t) => s + num(t.qty) * num(t.price), 0);
    return qty > 0 ? { price: cost / qty, qty, fee: trades.reduce((s, t) => s + (DOLLARS.has(t.commissionAsset) ? num(t.commission) : num(t.qty) * num(t.price) * FEE), 0) } : null;
  }

  async funding({ since }) {
    const rows = await this.call('GET', '/fapi/v1/income', { incomeType: 'FUNDING_FEE', startTime: String(Math.floor(num(since))), limit: '1000' });
    return rows.filter((r) => DOLLARS.has(r.asset)).map((r) => ({ symbol: r.symbol, t: num(r.time), v: num(r.income) }));
  }

  // --- orders -----------------------------------------------------------------------------------
  /** A market order to its end: { price, qty, fee }. id names it, so that an order without an answer can be found again. */
  async market({ symbol, buy, qty, reduce, id }) {
    let o = null;
    try {
      o = await this.call('POST', '/fapi/v1/order', { symbol, side: buy ? 'BUY' : 'SELL', type: 'MARKET', quantity: qty, newOrderRespType: 'RESULT', newClientOrderId: id, ...(reduce ? { reduceOnly: 'true' } : {}) });
    } catch (e) {
      if (e.binance === -2022) throw fail('gone', 'Binance has no such position any more');
      if (e.code !== 'unknown') throw e;
    }
    for (let k = 0; !o || !/FILLED|EXPIRED|CANCELED|REJECTED/.test(o.status) || o.status === 'PARTIALLY_FILLED'; k++) {
      if (k === 4) { if (num(o?.executedQty) > 0) break; throw fail('unknown', 'Binance gave no clear answer about the order'); }
      await this.wait(1000);
      const found = await this.call('GET', '/fapi/v1/order', { symbol, origClientOrderId: id }).catch((e) => e);
      if (found.status && !(found instanceof Error)) o = found;
      else if (found.binance === -2013 && k >= 2 && !o) throw fail('unsent', "The order didn't reach Binance");
    }
    const done = num(o.executedQty);
    if (!(done > 0)) throw fail('unfilled', 'Nobody to trade with at the moment');
    const trades = async () => this.sum(await this.call('GET', '/fapi/v1/userTrades', { symbol, orderId: String(o.orderId) }).catch(() => []));
    let seen = await trades(), price = num(o.avgPrice) || num(o.cumQuote) / done || seen?.price;
    // The answer can come before Binance knows the price of the fill: without it there is no stop and no result.
    for (let k = 0; k < 3 && !(price > 0); k++) {
      await this.wait(1000);
      o = { ...o, ...await this.call('GET', '/fapi/v1/order', { symbol, origClientOrderId: id }).catch(() => ({})) };
      seen = await trades();
      price = num(o.avgPrice) || num(o.cumQuote) / done || seen?.price;
    }
    if (!(price > 0)) { const b = await this.call('GET', '/fapi/v1/ticker/bookTicker', { symbol }); price = num(buy ? b.askPrice : b.bidPrice); }
    return { price, qty: done, fee: seen && Math.abs(seen.qty / done - 1) < 0.001 ? seen.fee : price * done * FEE };
  }

  /** A stop order for a part of a position; it can only make it smaller. → { id, trigger } */
  async place({ symbol, side, qty, trigger, id }) {
    const rule = await this.rule(symbol), at = cut(num(trigger), rule.tick, side !== 'long');
    if (!(Number(at) > 0)) throw fail('stop', `no stop price can be made of ${num(trigger)} in steps of ${rule.tick}`);
    try {
      const o = await this.call('POST', '/fapi/v1/algoOrder', { algoType: 'CONDITIONAL', symbol, side: side === 'long' ? 'SELL' : 'BUY', type: 'STOP_MARKET', quantity: cut(num(qty), rule.step), triggerPrice: at, workingType: 'MARK_PRICE', reduceOnly: 'true', clientAlgoId: id });
      if (o.algoId == null) throw fail('unknown', 'Binance gave no clear answer about the stop order');
      return { id: String(o.algoId), trigger: Number(at) };
    } catch (e) { throw e.binance === -2021 ? fail('passed', 'The price is past the stop already') : e; }
  }

  cancel({ id }) { return this.call('DELETE', '/fapi/v1/algoOrder', { algoId: String(id) }).then(() => true, (e) => { if (e.code === 'api') return false; throw e; }); }

  /**
   * Opens a position or adds to it, with its stop. usdt: its size; price: the real market's, for comparison;
   * have: what the bot holds of the coin already (+ long, − short); stop: % from the entry; id: the bot's name for it.
   */
  async open(a = {}) {
    const symbol = String(a.symbol), long = a.side === 'long', usdt = num(a.usdt), leverage = Math.round(num(a.leverage)), id = String(a.id), stop = num(a.stop);
    if (!['long', 'short'].includes(a.side) || !(usdt > 0 && usdt <= MAX_USDT) || !(leverage >= 1 && leverage <= MAX_LEVERAGE) || !/^[a-z0-9]{4,28}$/.test(id) || !(stop > 0 && stop < 100)) throw fail('order', 'Not an order this app makes');
    const rule = await this.rule(symbol), book = await this.call('GET', '/fapi/v1/ticker/bookTicker', { symbol }), price = num(long ? book.askPrice : book.bidPrice), away = (price / num(a.price) - 1) * 100;
    if (!(price > 0)) throw fail('unfilled', 'nobody trades it at the moment');
    if (!(Math.abs(away) <= GAP)) throw fail('gap', `the price ${this.text.on} is ${Math.abs(away).toFixed(1)}% away from the one of the signal`);
    const qty = cut(Math.min(usdt / price, rule.max), rule.step);
    if (Number(qty) < rule.min || Number(qty) * price < rule.notional || !(Number(qty) > 0)) throw fail('small', `${usdt.toFixed(0)} USDT is under Binance's smallest order of ${Math.ceil(Math.max(rule.notional, rule.min * price, rule.step * price))} USDT`);
    // Before anything is bought: a coin whose price steps are too coarse for the stop would have to be sold again at once.
    const wish = price * (1 + (long ? -1 : 1) * stop / 100), could = Number(cut(wish, rule.tick, !long));
    if (!(could > 0) || Math.abs(could - wish) > Math.abs(price - wish) * 0.2) throw fail('stop', `its price steps of ${rule.tick} ${this.text.on} are too coarse for a stop at ${stop}%`);
    const now = (await this.call('GET', '/fapi/v3/positionRisk', { symbol })).reduce((s, p) => s + num(p.positionAmt), 0);
    if (Math.abs(now - num(a.have)) > rule.step * 0.5) throw fail('foreign', "the account has a position in this coin that isn't the bot's");
    // Its own margin for each position, so that a loss can't reach the rest. Accounts that can't (-4168) keep the shared one.
    if (!now) await this.call('POST', '/fapi/v1/marginType', { symbol, marginType: 'ISOLATED' }).catch((e) => { if (e.code !== 'api' && e.code !== 'unknown') throw e; });
    if (this.leverages.get(symbol) !== leverage) { await this.call('POST', '/fapi/v1/leverage', { symbol, leverage: String(leverage) }); this.leverages.set(symbol, leverage); }
    const fill = await this.market({ symbol, buy: long, qty, id: `${id}o` });
    const trigger = fill.price * (1 + (long ? -1 : 1) * stop / 100);
    for (let k = 0; ; k++) {
      try { return { ...fill, stop: await this.place({ symbol, side: a.side, qty: fill.qty, trigger, id: `${id}s${k}` }) }; } catch (e) {
        if (k === 0 && e.code !== 'passed') { await this.wait(1000); continue; }
        await this.market({ symbol, buy: !long, qty: cut(fill.qty, rule.step), reduce: true, id: `${id}u` }).catch((x) => { if (x.code !== 'gone') throw fail('unknown', `the stop order was refused (${e.message}) and the position could not be closed (${x.message})`); });
        throw fail('undone', `opened and closed again at once, its stop order was refused: ${e.message}`);
      }
    }
  }

  get tryCoins() { return ['ETHUSDT', 'BTCUSDT']; }

  /** One smallest order with its stop, closed again at once: shows that everything works. → { symbol, entry, stop, exit, left } */
  async trial() {
    const rules = await this.rules(), symbol = [...this.tryCoins, ...rules.keys()].find((s) => rules.has(s)), rule = await this.rule(symbol), id = `wltry${this.now().toString(36)}`;
    await this.prepare();
    const price = num((await this.call('GET', '/fapi/v1/ticker/bookTicker', { symbol })).askPrice), usdt = Math.max(rule.notional * 1.05, rule.min * price) + rule.step * price;
    const o = await this.open({ symbol, side: 'long', usdt, price, leverage: 1, stop: 25, have: 0, id });
    const seen = (await this.stops()).some((x) => x.id === o.stop.id), r = await this.close({ symbol, side: 'long', qty: o.qty, id: `${id}c`, stop: o.stop.id });
    const left = (await this.stops()).some((x) => x.id === o.stop.id);
    if (!seen || left) throw fail('stop', seen ? 'The order worked, but its stop order could not be taken away again' : 'The order worked, but its stop order is not in Binance\'s list');
    return { symbol, usdt: o.qty * o.price, entry: o.price, stop: o.stop.trigger, exit: r.price };
  }

  /** Closes a part of a position, then takes its stop order away. */
  async close({ symbol, side, qty, id, stop } = {}) {
    if (!['long', 'short'].includes(side) || !/^[a-z0-9]{4,30}$/.test(String(id))) throw fail('order', 'Not an order this app makes');
    const rule = await this.rule(symbol), r = await this.market({ symbol, buy: side === 'short', qty: cut(num(qty), rule.step), reduce: true, id: String(id) });
    if (stop) await this.cancel({ id: stop }).catch(() => {}); // it can only reduce: the bot clears it later
    return r;
  }

  /** Moves a stop: the new one first, so that there's always one. */
  async move({ symbol, side, qty, trigger, id, old } = {}) {
    if (!['long', 'short'].includes(side) || !/^[a-z0-9]{4,34}$/.test(String(id))) throw fail('order', 'Not an order this app makes');
    const r = await this.place({ symbol, side, qty, trigger, id: String(id) });
    if (old) await this.cancel({ id: old }).catch(() => {});
    return r;
  }

  /** After an opening order without an answer: closes what it bought, if it arrived. → whether it had */
  async undo({ symbol, side, id } = {}) {
    let o;
    try { o = await this.call('GET', '/fapi/v1/order', { symbol: String(symbol), origClientOrderId: `${id}o` }); } catch (e) { if (e.binance === -2013) return false; throw e; }
    if (!(num(o.executedQty) > 0)) { if (/NEW|PARTIALLY/.test(o.status)) throw fail('unknown', 'The order is still open'); return false; }
    const rule = await this.rule(symbol);
    try { await this.market({ symbol, buy: side === 'short', qty: cut(num(o.executedQty), rule.step), reduce: true, id: `${id}v` }); } catch (e) { if (e.code !== 'gone') throw e; }
    return true;
  }
}

const CALLS = ['status', 'connect', 'disconnect', 'prepare', 'account', 'stops', 'fired', 'fills', 'funding', 'open', 'close', 'move', 'cancel', 'undo', 'trial'];
export function setupDemo(app) { return serve(app, 'demo', DemoAccount, 'binance-demo.json', CALLS); }

/** Connects the page's calls to an account, the same way as setupBinance (desktop/binance.mjs). */
export function serve({ ipcMain, isAppUrl, safeStorage, dir }, prefix, Account, file, calls = CALLS) {
  const account = new Account({
    file: path.join(dir, file),
    crypt: {
      available: () => { try { return safeStorage.isEncryptionAvailable() && safeStorage.getSelectedStorageBackend?.() !== 'basic_text'; } catch { return false; } },
      encrypt: (s) => safeStorage.encryptString(s),
      decrypt: (b) => safeStorage.decryptString(b),
    },
  });
  const handle = (name, fn) => ipcMain.handle(`${prefix}:${name}`, async (e, arg) => {
    if (!isAppUrl(e.senderFrame?.url || '')) return { error: 'Not allowed', code: 'other' };
    try { return { ok: await fn(arg || {}) }; } catch (err) { return { error: err.code ? err.message : `Something went wrong with the ${account.text.account}`, code: err.code || 'other' }; }
  });
  for (const name of calls) handle(name, (arg) => account[name](arg));
  handle('symbols', async () => [...(await account.rules()).keys()]);
  return account;
}
