// The bot's orders with REAL money on Binance's USDⓈ-M futures. The orders themselves are the demo's
// (lib/binance-demo.mjs); this adds what real money needs, here in the app's own process, where a mistake in the
// page can't get around it:
//
//  - a key of its own that can read and trade futures and nothing else. One that can withdraw, transfer or trade
//    anything else is refused, when it is typed and again at every start.
//  - the user's limit: the most the bot's positions may be worth together. Kept, encrypted, with the key.
//  - 3x at most, a quarter of the limit per trade at most, and no more than 45 new trades in 4 hours.
//  - the account's own ways are left alone: Hedge Mode is reported, not switched off; positions the bot didn't open
//    are never touched, and don't count for the limit.

import { readFileSync, writeFileSync } from 'node:fs';
import { DemoAccount, fail, num, serve } from './binance-demo.mjs';

const FUTURES = 'https://fapi.binance.com', SPOT = 'https://api.binance.com', RIGHTS = '/sapi/v1/account/apiRestrictions';
export const MAX = Object.freeze({ leverage: 3, share: 0.25, trades: 45, hours: 4, limit: 100000 });
const FINE = new Set(['enableReading', 'enableFixReadOnly', 'enableFutures', 'ipRestrict']);
const POWERS = { enableWithdrawals: 'withdraw', enableInternalTransfer: 'transfer', permitsUniversalTransfer: 'transfer', enableSpotAndMarginTrading: 'trade spot', enableMargin: 'use margin', enableVanillaOptions: 'trade options', enablePortfolioMarginTrading: 'trade portfolio margin', enableFixApiTrade: 'trade (FIX)' };

export class LiveAccount extends DemoAccount {
  constructor(options) {
    super(options);
    this.bookFile = options.file.replace(/\.json$/, '-bot.json');
    this.book = { mine: {}, opened: [] }; // what the bot bought (+ long, − short), and when
    try { const b = JSON.parse(readFileSync(this.bookFile, 'utf8')); if (b.mine && Array.isArray(b.opened)) this.book = b; } catch { /* nothing yet */ }
  }

  get routes() { return (this.allowed ||= new Set([...super.routes, `GET ${RIGHTS}`])); }
  hostOf(url) { return url === RIGHTS ? SPOT : FUTURES; }
  get text() { return { name: 'Binance', on: 'on Binance Futures', account: 'futures account', key: 'Check that both parts are right, that the key may trade futures, and that it allows the IP address of this internet connection' }; }
  get tryCoins() { return ['XRPUSDT', 'DOGEUSDT', 'ADAUSDT']; } // small smallest orders
  get limit() { return num(this.more.limit); }
  status() { return { ...super.status(), limit: this.limit, ip: this.rights?.ip ?? null, until: this.rights?.until ?? null }; }

  checkLimit(v) {
    const limit = Math.round(num(v));
    if (!(limit >= 20 && limit <= MAX.limit)) throw fail('limit', `The limit must be between 20 and ${MAX.limit} USDT`);
    return limit;
  }

  async checkRights(keys = this.keys) {
    const r = await this.call('GET', RIGHTS, {}, keys), more = Object.keys(r).filter((k) => r[k] === true && !FINE.has(k));
    if (more.length) throw fail('rights', `This key can do more than trade futures (${[...new Set(more.map((k) => POWERS[k] || k))].join(', ')}). Turn that off at Binance: the bot only takes a key with "Enable Reading" and "Enable Futures"`);
    if (r.enableFutures !== true) throw fail('rights', 'This key can\'t trade futures. Turn on "Enable Futures" for it at Binance');
    this.rights = { ip: r.ipRestrict === true, until: num(r.tradingAuthorityExpirationTime) || null };
  }

  async connect({ key, secret, limit } = {}) {
    const most = this.checkLimit(limit), keys = { key: String(key || '').trim(), secret: String(secret || '').trim() };
    if (/^[A-Za-z0-9]{16,128}$/.test(keys.key) && /^[A-Za-z0-9]{16,128}$/.test(keys.secret)) await this.checkRights(keys); // else super says what's wrong
    const before = this.more;
    this.more = { limit: most };
    try { return await super.connect(keys); } catch (e) { this.more = before; throw e; }
  }

  disconnect() { this.more = {}; this.rights = null; return super.disconnect(); }

  /** Another limit, without typing the key again. */
  setLimit({ limit } = {}) {
    if (!this.keys) throw fail('none', 'No key is connected');
    this.more = { ...this.more, limit: this.checkLimit(limit) };
    this.keep();
    return this.status();
  }

  oneWay() { throw Object.assign(fail('mode', ''), { binance: null }); } // base text: the user switches it, not the app
  async prepare() { await this.checkRights(); return super.prepare(); }

  save() { try { writeFileSync(this.bookFile, JSON.stringify(this.book), { mode: 0o600 }); } catch { /* until the app closes */ } }
  booked(symbol, qty) {
    const v = num(this.book.mine[symbol]) + qty;
    if (Math.abs(v) > 1e-9) this.book.mine[symbol] = v; else delete this.book.mine[symbol];
    this.save();
  }

  /** What the bot's own positions are worth. One that was stopped or closed by hand is not there any more. */
  async worth() {
    const { positions } = await this.account();
    let sum = 0;
    for (const symbol of Object.keys(this.book.mine)) {
      const mine = this.book.mine[symbol], p = positions.find((x) => x.symbol === symbol), left = p && p.qty * mine > 0 ? Math.min(Math.abs(p.qty), Math.abs(mine)) : 0;
      if (!left) delete this.book.mine[symbol]; else { this.book.mine[symbol] = Math.sign(mine) * left; sum += left * p.mark; }
    }
    return sum;
  }

  async open(a = {}) {
    const usdt = num(a.usdt), now = this.now();
    if (!(this.limit > 0)) throw fail('limit', 'Set a limit first');
    if (num(a.leverage) > MAX.leverage) throw fail('limit', `real money is limited to ${MAX.leverage}x`);
    if (usdt > this.limit * MAX.share) throw fail('limit', `one trade may be a quarter of your limit at most, ${Math.floor(this.limit * MAX.share)} USDT`);
    this.book.opened = this.book.opened.filter((t) => now - t < MAX.hours * 3600000);
    if (this.book.opened.length >= MAX.trades) throw fail('limit', `${MAX.trades} new trades in ${MAX.hours} hours is the most the app allows`);
    const worth = await this.worth();
    if (worth + usdt > this.limit * 1.02) throw fail('limit', `your limit is ${this.limit} USDT and ${worth.toFixed(0)} is in use`);
    this.book.opened.push(now);
    this.save();
    const r = await super.open(a);
    this.booked(String(a.symbol), a.side === 'long' ? r.qty : -r.qty);
    return r;
  }

  async close(a = {}) {
    const r = await super.close(a);
    this.booked(String(a.symbol), a.side === 'long' ? -r.qty : r.qty);
    return r;
  }

}

export function setupLive(app) {
  return serve(app, 'live', LiveAccount, 'binance-live.json', ['status', 'connect', 'disconnect', 'setLimit', 'prepare', 'account', 'stops', 'fired', 'fills', 'funding', 'open', 'close', 'move', 'cancel', 'undo', 'trial']);
}
