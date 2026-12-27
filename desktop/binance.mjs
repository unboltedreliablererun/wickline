// The user's own Binance account, read only: open futures positions, balances, past trades, and the
// wallet page (what is held where, and the profit of each day).
//
//  - The key lives in this process. It's never given back to the page, never goes through the built-in
//    server (other websites can reach that one) and is sent only to Binance, to sign the requests.
//  - On disk it's encrypted by the operating system for this user account (Electron's safeStorage: DPAPI
//    on Windows, the Keychain on a Mac). Where that isn't available it's kept in memory until the app closes.
//  - A key that can trade, transfer or withdraw is refused, and only the GET requests in PATHS exist here:
//    there is no code that places, changes or cancels anything.

import { createHash, createHmac } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, rmSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const SPOT = ['https://api.binance.com', 'https://api-gcp.binance.com', 'https://api1.binance.com', 'https://api2.binance.com'];
const FUTURES = ['https://fapi.binance.com'];
/** Every request this file can make. */
const PATHS = Object.freeze({
  restrictions: [SPOT, '/sapi/v1/account/apiRestrictions'],
  spotAccount: [SPOT, '/api/v3/account'],
  spotTrades: [SPOT, '/api/v3/myTrades'],
  futuresAccount: [FUTURES, '/fapi/v3/account'],
  futuresPositions: [FUTURES, '/fapi/v3/positionRisk'],
  futuresOrders: [FUTURES, '/fapi/v1/openOrders'],
  futuresTriggers: [FUTURES, '/fapi/v1/openAlgoOrders'], // stop and take-profit orders: Binance lists them apart
  futuresTrades: [FUTURES, '/fapi/v1/userTrades'],
  futuresIncome: [FUTURES, '/fapi/v1/income'],
  wallets: [SPOT, '/sapi/v1/asset/wallet/balance'],
  earnFlexible: [SPOT, '/sapi/v1/simple-earn/flexible/position'],
  earnLocked: [SPOT, '/sapi/v1/simple-earn/locked/position'],
  flexibleRewards: [SPOT, '/sapi/v1/simple-earn/flexible/history/rewardsRecord'],
  lockedRewards: [SPOT, '/sapi/v1/simple-earn/locked/history/rewardsRecord'],
  snapshots: [SPOT, '/sapi/v1/accountSnapshot'],
});
const TIME = new Map([[SPOT, '/api/v3/time'], [FUTURES, '/fapi/v1/time']]);
// What a key may be able to do and still count as read only; any other permission that is on, known here or not, refuses it.
const HARMLESS = new Set(['enableReading', 'enableFixReadOnly']);
const POWERS = { enableWithdrawals: 'withdraw', enableInternalTransfer: 'transfer', permitsUniversalTransfer: 'transfer', enableSpotAndMarginTrading: 'trade spot',
  enableMargin: 'use margin', enableFutures: 'trade futures', enableVanillaOptions: 'trade options', enablePortfolioMarginTrading: 'trade portfolio margin', enableFixApiTrade: 'trade (FIX)' };

const DAY = 86400000;
const WEEK = 7 * DAY;
const INCOME_DAYS = 89;       // Binance lists futures income of the last 3 months
const SPOT_DAYS = 30;         // and the daily balances of the last month
// What counts as a day's profit. Everything else in the list (transfers between wallets, conversions) is no profit.
const INCOME = { REALIZED_PNL: 'pnl', INSURANCE_CLEAR: 'pnl', FUNDING_FEE: 'funding', COMMISSION: 'fees', COMMISSION_REBATE: 'fees', API_REBATE: 'fees', REFERRAL_KICKBACK: 'fees' };
const DOLLARS = new Set(['USDT', 'USDC', 'FDUSD', 'BUSD', 'TUSD', 'USDP', 'DAI', 'USD1', 'BFUSD', 'USD', 'LDUSDT', 'RWUSD']);
const pad = (n) => String(n).padStart(2, '0');
/** A moment's day on this computer's calendar: "2026-12-27". */
export const dayOf = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const startOfDay = (ms, back = 0) => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - back).getTime(); };
const WEEKS = 13;             // futures trades go back about 90 days, a week per request (Binance's limit)
const SYMBOL = /^(BINANCE|BINANCEF):([\p{L}\p{N}_]{2,40})$/u;
const fail = (code, message) => Object.assign(new Error(message), { code });
const num = (v) => { const x = Number(v); return Number.isFinite(x) ? x : null; };

export class BinanceAccount {
  /** crypt: { available(), encrypt(text) → Buffer, decrypt(Buffer) → text }. */
  constructor({ file, crypt, fetchFn = (...a) => fetch(...a), now = Date.now }) {
    Object.assign(this, { file, crypt, fetchFn, now });
    this.keys = null;
    this.kept = false;
    this.lost = false; // a saved key this computer or user can't decrypt
    this.reset();
    this.load();
  }

  reset() {
    this.gen = (this.gen || 0) + 1; // answers for an earlier key are dropped
    this.offset = new Map(); // hosts → ms Binance's clock is ahead of this computer's
    this.waitUntil = 0;
    this.trades = new Map(); this.realized = new Map();
    this.spot = null;
    this.held = null;
    this.prices = null;
    this.earned = null;
    this.spotEarned = null;
    this.kept30 = {};        // what changes slowly: { snapshots, rewards, closes }
    this.id = null;
  }

  load() {
    let saved;
    try { saved = JSON.parse(readFileSync(this.file, 'utf8')).data; } catch { return; } // none saved
    try {
      const { key, secret } = JSON.parse(this.crypt.decrypt(Buffer.from(saved, 'base64')));
      if (key && secret) { this.keys = { key, secret }; this.kept = true; }
    } catch { this.lost = true; }
  }

  save() {
    this.kept = false;
    if (!this.crypt.available()) return;
    try {
      const data = this.crypt.encrypt(JSON.stringify(this.keys)).toString('base64');
      mkdirSync(path.dirname(this.file), { recursive: true });
      writeFileSync(`${this.file}.tmp`, JSON.stringify({ data }), { mode: 0o600 });
      renameSync(`${this.file}.tmp`, this.file);
      this.kept = true;
    } catch { /* kept in memory only: the settings say so */ }
  }

  /** What the page may know: never the secret, and only the ends of the key. */
  status() {
    return { connected: !!this.keys, key: this.keys ? `${this.keys.key.slice(0, 4)}…${this.keys.key.slice(-4)}` : null, kept: this.kept, lost: this.lost };
  }

  async connect({ key, secret } = {}) {
    const next = { key: String(key || '').trim(), secret: String(secret || '').trim() };
    if (!/^[A-Za-z0-9]{16,128}$/.test(next.key) || !/^[A-Za-z0-9]{16,128}$/.test(next.secret)) throw fail('format', "That doesn't look like a Binance API key and secret key");
    const r = await this.get('restrictions', {}, next);
    const powers = [...new Set(Object.keys(r || {}).filter((k) => r[k] === true && /^(enable|permits)/.test(k) && !HARMLESS.has(k)).map((k) => POWERS[k] || `use "${k.slice(0, 40)}"`))];
    if (powers.length) throw fail('powers', `This key can also ${powers.join(', ')}. Turn everything off except "Enable Reading" in Binance, then connect it again`);
    if (r?.enableReading !== true) throw fail('powers', 'This key can\'t read the account: turn on "Enable Reading" in Binance');
    this.reset();
    this.keys = next;
    this.lost = false;
    this.save();
    return this.status();
  }

  disconnect() {
    this.keys = null;
    this.kept = false;
    this.lost = false;
    this.past = null;
    this.reset();
    const history = this.historyFile();
    for (const f of [this.file, `${this.file}.tmp`, history, `${history}.tmp`]) rmSync(f, { force: true });
    return this.status();
  }

  /** One signed GET of PATHS. Messages never hold the address: it carries the signature. */
  async get(name, params = {}, keys = this.keys, retry = true) {
    if (!keys) throw fail('none', 'No key is connected');
    if (this.now() < this.waitUntil) throw fail('busy', 'Binance asked to slow down: trying again shortly');
    const [hosts, url] = PATHS[name];
    let last = null;
    for (const host of hosts) {
      const q = new URLSearchParams({ ...params, recvWindow: '10000', timestamp: String(this.now() + (this.offset.get(hosts) || 0)) }).toString();
      const signature = createHmac('sha256', keys.secret).update(q).digest('hex');
      let r, body;
      try {
        r = await this.fetchFn(`${host}${url}?${q}&signature=${signature}`, { method: 'GET', redirect: 'error', headers: { 'X-MBX-APIKEY': keys.key }, signal: AbortSignal.timeout(12000) });
        body = await r.json().catch(() => null);
      } catch { last = fail('network', "Can't reach Binance. Your network or internet provider may block it"); continue; }
      if (r.ok && body != null) return body;
      if (r.status === 429 || r.status === 418) {
        this.waitUntil = this.now() + Math.min(3600, Number(r.headers?.get?.('Retry-After')) || 60) * 1000;
        throw fail('busy', 'Binance asked to slow down: trying again shortly');
      }
      const code = body?.code;
      if (code === -1021 && retry) { await this.syncClock(hosts); return this.get(name, params, keys, false); }
      if (code === -1021) throw fail('clock', "This computer's clock is wrong: set it to update automatically");
      if (code === -1121) throw fail('symbol', 'Binance has no such symbol');
      if (code === -2015 || code === -2014 || code === -2008 || code === -1022 || r.status === 401) throw fail('auth', 'Binance refused the key (wrong key or secret, a limit on IP addresses, or no access to this market)');
      if (r.status === 403 || r.status === 451) { last = fail('blocked', 'Binance refuses connections from this network or country'); continue; }
      throw fail('api', String(body?.msg || `Binance answered with HTTP ${r.status}`).slice(0, 160));
    }
    throw last;
  }

  async syncClock(hosts) {
    try {
      const r = await this.fetchFn(`${hosts[0]}${TIME.get(hosts)}`, { signal: AbortSignal.timeout(8000) });
      const { serverTime } = await r.json();
      if (Number.isFinite(serverTime)) this.offset.set(hosts, serverTime - this.now());
    } catch { /* the retry says what's wrong */ }
  }

  /** { futures: { positions, wallet, pnl } | { error }, spot: { balances } | { error } }. Spot is read once a minute. */
  async overview() {
    const gen = this.gen, wrap = (p) => p.catch((e) => ({ error: e.message, code: e.code }));
    const futures = wrap(Promise.all([this.get('futuresPositions'), this.get('futuresAccount')]).then(async ([list, acc]) => {
      const open = (Array.isArray(list) ? list : []).filter((p) => num(p.positionAmt)), isolated = (p) => num(p.isolatedMargin) > 0 || num(p.isolatedWallet) > 0;
      // How near the cross positions are to liquidation: what they need at least, of what the account has for them.
      const need = (num(acc.totalMaintMargin) || 0) - open.filter(isolated).reduce((s, p) => s + (num(p.maintMargin) || 0), 0), have = (num(acc.totalCrossWalletBalance) || 0) + (num(acc.totalCrossUnPnl) || 0);
      const positions = await Promise.all(open.map(async (p) => {
        const margin = num(p.positionInitialMargin) || num(p.initialMargin) || null, size = Math.abs(num(p.notional) || num(p.positionAmt) * num(p.markPrice)), alone = isolated(p);
        const ratio = alone ? (num(p.maintMargin) || 0) / num(p.isolatedMargin) : have > 0 ? need / have : null;
        return { p, margin, leverage: margin ? Math.max(1, Math.round(size / margin)) : null, isolated: alone, ratio: ratio > 0 && Number.isFinite(ratio) ? ratio * 100 : null, realized: await this.realizedOf(p).catch(() => null) };
      }));
      return {
      wallet: num(acc.totalWalletBalance), pnl: num(acc.totalUnrealizedProfit),
      positions: positions.map(({ p, ...more }) => ({
        symbol: `BINANCEF:${p.symbol}`, side: num(p.positionAmt) > 0 ? 'long' : 'short', qty: Math.abs(num(p.positionAmt)),
        entry: num(p.entryPrice), mark: num(p.markPrice), pnl: num(p.unRealizedProfit), liq: num(p.liquidationPrice) || null, ...more,
      })),
      };
    }));
    if (!this.spot || this.now() - this.spot.t > 60000) {
      this.spot = { t: this.now(), p: wrap(this.get('spotAccount', { omitZeroBalances: 'true' }).then((a) => ({
        balances: (a.balances || []).map((b) => ({ asset: String(b.asset), qty: (num(b.free) || 0) + (num(b.locked) || 0) })).filter((b) => b.qty > 0),
      }))) };
    }
    const orders = wrap(this.openOrders());
    const out = { futures: await futures, spot: await this.spot.p, orders: await orders };
    if (gen !== this.gen) throw fail('none', 'The key was changed');
    return out;
  }

  /**
   * What an open position has earned or cost so far, in dollars: closed parts, fees and funding since it was opened.
   * null when that can't be told: its trades weren't read yet (they are for a coin on a chart), or it's older than those.
   */
  async realizedOf(p) {
    const have = this.trades.get(`BINANCEF:${p.symbol}`);
    if (!have || have.upTo == null) return null;
    const side = p.positionSide || 'BOTH';
    let left = num(p.positionAmt), since = null;
    const sign = Math.sign(left), none = Math.abs(left) * 1e-6;
    for (const t of [...have.list.values()].filter((x) => (x.ps || 'BOTH') === side).sort((a, b) => b.t - a.t || b.id - a.id)) {
      left -= t.side === 'buy' ? t.qty : -t.qty;
      if (left * sign <= none) { since = t.t * 1000; break; }
    }
    if (since == null) return null;
    const key = `${p.symbol}|${side}`, id = `${since}|${p.positionAmt}`, old = this.realized.get(key);
    if (old?.id === id && this.now() - old.t < 60000) return old.v;
    const rows = await this.get('futuresIncome', { symbol: p.symbol, startTime: String(since), limit: '1000' });
    if (!Array.isArray(rows) || rows.length >= 1000) return null;
    const list = rows.filter((r) => INCOME[r.incomeType]), usd = list.some((r) => !DOLLARS.has(r.asset)) ? await this.priceList() : () => 1;
    const v = list.reduce((s, r) => s + (num(r.income) || 0) * (DOLLARS.has(r.asset) ? 1 : usd(r.asset) || 0), 0);
    this.realized.set(key, { t: this.now(), id, v });
    return v;
  }

  /** The futures orders still waiting: { list: [{ symbol, side, kind, price, trigger, qty, close, reduce, t }], problem }. */
  async openOrders() {
    const [plain, triggers] = await Promise.allSettled([this.get('futuresOrders'), this.get('futuresTriggers')]);
    if (plain.status === 'rejected') throw plain.reason;
    const rows = (x) => (Array.isArray(x) ? x : Array.isArray(x?.orders) ? x.orders : []);
    const seen = new Set(), list = [];
    for (const o of [...rows(plain.value), ...(triggers.status === 'fulfilled' ? rows(triggers.value) : [])]) {
      const id = String(o.algoId ?? o.orderId ?? list.length), symbol = String(o.symbol || '');
      if (!symbol || seen.has(id)) continue;
      seen.add(id);
      list.push({
        symbol: `BINANCEF:${symbol}`, side: o.side === 'BUY' ? 'buy' : 'sell', kind: String(o.orderType || o.origType || o.type || 'ORDER').toLowerCase().replace(/_/g, ' ').slice(0, 30),
        price: num(o.price) || null, trigger: num(o.triggerPrice) || num(o.stopPrice) || num(o.activatePrice) || null,
        qty: Math.max(0, (num(o.quantity ?? o.origQty) || 0) - (num(o.executedQty) || 0)), close: o.closePosition === true || o.closePosition === 'true', reduce: o.reduceOnly === true || o.reduceOnly === 'true',
        t: Math.floor((num(o.createTime ?? o.time) || 0) / 1000),
      });
    }
    return { list: list.sort((a, b) => b.t - a.t), problem: triggers.status === 'rejected' ? triggers.reason.message : null };
  }

  /** The account's trades of one symbol, oldest first: [{ id, t (s), side, price, qty, pnl? }]. Only new ones are asked for the next time. */
  async tradesOf(full) {
    const m = SYMBOL.exec(String(full));
    if (!m) throw fail('symbol', 'Not a Binance symbol');
    const gen = this.gen, have = this.trades.get(full);
    if (have?.busy) return have.busy;
    const entry = have || { list: new Map(), upTo: null };
    entry.busy = (m[1] === 'BINANCEF' ? this.futuresTrades(m[2], entry) : this.spotTrades(m[2], entry)).then(() => {
      if (gen !== this.gen) throw fail('none', 'The key was changed');
      this.trades.set(full, entry);
      return [...entry.list.values()].sort((a, b) => a.t - b.t || a.id - b.id);
    }).finally(() => { entry.busy = null; });
    if (gen === this.gen) this.trades.set(full, entry);
    return entry.busy;
  }

  async spotTrades(symbol, entry) {
    for (let k = 0; k < 5; k++) {
      const rows = await this.get('spotTrades', { symbol, limit: '1000', ...(entry.upTo == null ? {} : { fromId: String(entry.upTo + 1) }) });
      const first = entry.upTo == null; // the newest 1,000
      for (const r of rows) {
        entry.list.set(r.id, { id: r.id, t: Math.floor(r.time / 1000), side: r.isBuyer ? 'buy' : 'sell', price: num(r.price), qty: num(r.qty) });
        entry.upTo = Math.max(entry.upTo ?? 0, r.id);
      }
      if (first || rows.length < 1000) return;
    }
  }

  async futuresTrades(symbol, entry) {
    const end = this.now();
    let from = entry.upTo == null ? end - WEEKS * WEEK : entry.upTo;
    while (from < end) {
      const to = Math.min(end, from + WEEK - 1);
      const rows = await this.get('futuresTrades', { symbol, limit: '1000', startTime: String(Math.floor(from)), endTime: String(Math.floor(to)) });
      for (const r of rows) {
        entry.list.set(r.id, { id: r.id, t: Math.floor(r.time / 1000), side: r.side === 'BUY' ? 'buy' : 'sell', price: num(r.price), qty: num(r.qty), pnl: num(r.realizedPnl), ps: r.positionSide || 'BOTH' });
      }
      const last = rows.length >= 1000 ? Math.max(...rows.map((r) => r.time)) : null;
      from = last != null && last > from ? last : to + 1; // a full page: the rest of the week from its last trade on
    }
    entry.upTo = end - 60000; // a minute again next time: a trade can be listed late
  }

  // --- the wallet page --------------------------------------------------------------------------
  /** Everything held, in dollars, read at most once a minute. A part Binance refuses is named in `problems`, the rest still shows. */
  async wallet() {
    if (!this.keys) throw fail('none', 'No key is connected');
    if (this.held && this.now() - this.held.t < 60000) return this.held.p;
    const held = { t: this.now(), p: this.readWallet() };
    this.held = held;
    held.p.catch(() => { if (this.held === held) this.held = null; });
    return held.p;
  }

  async readWallet() {
    const gen = this.gen, problems = [];
    const part = (name, p) => p.catch((e) => { problems.push({ part: name, message: e.code ? e.message : 'Unexpected answer' }); return null; });
    const usd = await this.priceList();
    const [spot, futures, flexible, locked, wallets] = await Promise.all([
      part('Spot', this.get('spotAccount', { omitZeroBalances: 'true' })), part('Futures', this.get('futuresAccount')),
      part('Earn (flexible)', this.allRows('earnFlexible')), part('Earn (locked)', this.allRows('earnLocked')), part('Wallet totals', this.get('wallets')),
    ]);
    if (!spot && !futures && !wallets) throw fail('api', problems[0].message);
    const coins = new Map();
    const add = (asset, place, qty) => {
      if (!qty) return;
      const c = coins.get(asset) || { asset, spot: 0, earn: 0, futures: 0 };
      c[place] += qty;
      coins.set(asset, c);
    };
    for (const { asset, qty, receipt } of this.balancesOf(spot, usd)) { if (!receipt) add(asset, 'spot', qty); else if (!flexible) add(asset, 'earn', qty); }
    const earn = [
      ...(flexible || []).map((r) => ({ asset: String(r.asset), qty: num(r.totalAmount) || 0, apr: num(r.latestAnnualPercentageRate), kind: 'flexible', until: null, since: null })),
      ...(locked || []).map((r) => ({ asset: String(r.asset), qty: num(r.amount) || 0, apr: num(r.apy ?? r.APY), kind: 'locked', until: num(r.redeemDate ?? r.deliverDate) || null, since: num(r.purchaseTime) || null })),
    ].filter((r) => r.qty > 0);
    for (const r of earn) add(r.asset, 'earn', r.qty);
    for (const a of futures?.assets || []) add(String(a.asset), 'futures', num(a.marginBalance ?? a.walletBalance) || 0);
    const list = [...coins.values()].map((c) => { const price = usd(c.asset), qty = c.spot + c.earn + c.futures; return { ...c, qty, price, value: price == null ? null : qty * price }; })
      .sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
    const btc = usd('BTC'), sum = (f) => list.reduce((s, c) => s + f(c) * (c.price || 0), 0);
    let places = (Array.isArray(wallets) ? wallets : []).map((w) => ({ name: String(w.walletName), value: (num(w.balance) || 0) * (btc || 0) })).filter((w) => Math.abs(w.value) >= 0.01);
    const whole = !!wallets && btc != null;
    if (!whole) places = [{ name: 'Spot', value: sum((c) => c.spot) }, { name: 'Earn', value: sum((c) => c.earn) }, { name: 'USDⓈ-M Futures', value: sum((c) => c.futures) }].filter((w) => w.value);
    places.sort((a, b) => b.value - a.value);
    if (gen !== this.gen) throw fail('none', 'The key was changed');
    const total = places.reduce((s, w) => s + w.value, 0);
    if (spot?.uid || !this.id) this.id = this.idOf(spot);
    // Each day's last seen total, for the balance line. Only complete ones: a missing part would look like a loss.
    if (whole && total > 0) { const h = this.history(); h.balance[dayOf(this.now())] = Math.round(total * 100) / 100; this.saveHistory(); }
    // And what was held, for the days Binance's own daily balances no longer reach.
    if (spot && flexible && locked) {
      const s = this.spotHistory();
      s.held[dayOf(this.now())] = Object.fromEntries(list.filter((c) => c.spot + c.earn > 0 && (c.spot + c.earn) * (c.price || 0) >= 1 && !DOLLARS.has(c.asset)).map((c) => [c.asset, c.spot + c.earn]));
      for (const d of Object.keys(s.held).sort().slice(0, -60)) delete s.held[d];
      this.saveHistory();
    }
    return { t: this.now(), total, whole, places, coins: list, earn, problems };
  }

  /** A list of balances: [{ asset, qty, receipt }]. LDBNB is BNB in flexible Earn (LDO is a coin of its own: it has a price). */
  balancesOf(account, usd) {
    return (account?.balances || []).map((b) => {
      const asset = String(b.asset), qty = (num(b.free) || 0) + (num(b.locked) || 0), inner = asset.slice(2);
      const receipt = asset.startsWith('LD') && !!inner && (asset === 'LDUSDT' || usd(asset) == null) && usd(inner) != null;
      return { asset: receipt ? inner : asset, qty, receipt };
    }).filter((b) => b.qty > 0);
  }

  /** Every page of a list that comes 100 rows at a time. */
  async allRows(name, more = {}) {
    const out = [];
    for (let current = 1; current <= 20; current++) {
      const r = await this.get(name, { ...more, current: String(current), size: '100' });
      out.push(...(r.rows || []));
      if ((r.rows || []).length < 100 || out.length >= num(r.total)) break;
    }
    return out;
  }

  /** Public market data, without the key; null when no host answers. */
  async publicGet(url) {
    for (const host of SPOT) {
      try {
        const r = await this.fetchFn(`${host}${url}`, { signal: AbortSignal.timeout(12000) });
        if (r.ok) return await r.json();
        if (r.status === 400) return null; // no such pair: another host says the same
      } catch { /* the next host */ }
    }
    return null;
  }

  /** asset → its price in dollars, or null. From the public price list: no key is sent. */
  async priceList() {
    if (!this.prices || this.now() - this.prices.t > 60000) {
      const list = await this.publicGet('/api/v3/ticker/price');
      if (!Array.isArray(list)) throw fail('network', "Can't reach Binance. Your network or internet provider may block it");
      this.prices = { t: this.now(), map: new Map(list.map((p) => [p.symbol, num(p.price)])) };
    }
    const m = this.prices.map;
    return (asset) => {
      if (asset === 'USDT') return 1;
      for (const q of ['USDT', 'USDC', 'FDUSD']) if (m.get(asset + q) > 0) return m.get(asset + q);
      if (DOLLARS.has(asset)) return 1;
      if (m.get(`USDT${asset}`) > 0) return 1 / m.get(`USDT${asset}`); // currencies: USDTTRY
      return m.get(`${asset}BTC`) > 0 && m.get('BTCUSDT') > 0 ? m.get(`${asset}BTC`) * m.get('BTCUSDT') : null;
    };
  }

  /** { days: { "2026-12-27": { ETHUSDT: { pnl, funding, fees } } }, balance: { day: dollars }, from }: futures profit by day, on this computer's calendar. */
  async performance() {
    if (!this.keys) throw fail('none', 'No key is connected');
    if (this.earned && this.now() - this.earned.t < 60000) return this.earned.p;
    const earned = { t: this.now(), p: this.readPerformance() };
    this.earned = earned;
    earned.p.catch(() => { if (this.earned === earned) this.earned = null; });
    return earned.p;
  }

  async readPerformance() {
    const gen = this.gen, usd = await this.priceList();
    if (!this.id) this.id = this.idOf(await this.get('spotAccount', { omitZeroBalances: 'true' }).catch(() => null));
    if (gen !== this.gen) throw fail('none', 'The key was changed');
    const h = this.history(), now = this.now(), oldest = startOfDay(now, INCOME_DAYS);
    // The day of the last reading and the one before it are read again in full; earlier ones are final.
    const start = h.upTo ? Math.max(oldest, startOfDay(h.upTo, 1)) : oldest;
    const rows = new Map();
    for (let from = start; from < now; from += WEEK) await this.income(from, Math.min(now, from + WEEK - 1), rows);
    if (gen !== this.gen) throw fail('none', 'The key was changed');
    const first = dayOf(start);
    for (const d of Object.keys(h.days)) if (d >= first) delete h.days[d];
    for (const r of rows.values()) {
      const kind = INCOME[r.incomeType], v = (num(r.income) || 0) * (usd(String(r.asset)) ?? 0);
      if (!kind || !v) continue;
      const day = (h.days[dayOf(r.time)] ||= {}), c = (day[r.symbol || 'Other'] ||= { pnl: 0, funding: 0, fees: 0 });
      c[kind] += v;
    }
    h.upTo = now;
    h.from ||= first;
    this.saveHistory();
    return { t: now, today: dayOf(now), from: h.from, days: h.days, balance: h.balance };
  }

  // --- Spot and Earn, day by day -----------------------------------------------------------------
  /**
   * { days: { day: { BTC: profit } }, earn: { day: { BNB: rewards } }, from, problems, assumed }, in dollars. Binance has
   * no such list, so it's worked out: what was held when a day began, times how its price moved that day, plus the
   * Earn rewards. So deposits, withdrawals and moves between wallets are no profit; a coin bought during a day counts
   * from the next one. assumed: flexible Earn isn't in the daily balances, so earlier days take today's amounts.
   */
  async spotPerformance() {
    if (!this.keys) throw fail('none', 'No key is connected');
    if (this.spotEarned && this.now() - this.spotEarned.t < 60000) return this.spotEarned.p;
    const earned = { t: this.now(), p: this.readSpot() };
    this.spotEarned = earned;
    earned.p.catch(() => { if (this.spotEarned === earned) this.spotEarned = null; });
    return earned.p;
  }

  /** Something read again only after a while. */
  async slowly(name, ms, read) {
    const have = this.kept30[name];
    if (have && this.now() - have.t < ms) return have.value;
    const store = this.kept30, value = await read();
    store[name] = { t: this.now(), value };
    return value;
  }

  spotHistory() { const h = this.history(); h.spot ||= { held: {}, days: {}, earn: {} }; return h.spot; }

  async readSpot() {
    const gen = this.gen, problems = [], now = this.now(), usd = await this.priceList(), wallet = await this.wallet(), first = startOfDay(now, SPOT_DAYS);
    const part = (name, p) => p.catch((e) => { problems.push({ part: name, message: e.code ? e.message : 'Unexpected answer' }); return null; });
    const [snaps, rewards] = await Promise.all([
      part('Daily balances', this.slowly('snapshots', 6 * 3600000, async () => (await this.get('snapshots', { type: 'SPOT', limit: '30' })).snapshotVos || [])),
      part('Earn rewards', this.slowly('rewards', 3600000, () => this.rewards(first, now))),
    ]);
    if (gen !== this.gen) throw fail('none', 'The key was changed');
    const s = this.spotHistory(), balances = (snaps || []).map((x) => ({ t: num(x.updateTime), list: this.balancesOf(x.data, usd) })).filter((x) => x.t);
    const receipts = balances.some((x) => x.list.some((b) => b.receipt)), locked = wallet.earn.filter((e) => e.kind === 'locked'), flexible = new Map();
    for (const e of wallet.earn) if (e.kind === 'flexible' && !DOLLARS.has(e.asset)) flexible.set(e.asset, (flexible.get(e.asset) || 0) + e.qty);
    const spotNow = new Map(wallet.coins.map((c) => [c.asset, c.spot]));
    let assumed = false;
    /** What was held as a day began: the closest daily balance, else what this app saw the day before. */
    const heldAt = (start, before) => {
      const near = balances.reduce((a, b) => (!a || Math.abs(b.t - start) < Math.abs(a.t - start) ? b : a), null);
      if (!near || Math.abs(near.t - start) > 26 * 3600000) return s.held[before] ? new Map(Object.entries(s.held[before])) : null;
      const out = new Map(), add = (a, q) => out.set(a, (out.get(a) || 0) + q);
      for (const b of near.list) add(b.asset, b.qty);
      for (const e of locked) if (e.since && e.since <= start) add(e.asset, e.qty);
      if (!receipts) {
        for (const [a, q] of flexible) { // no more than what isn't in Spot that day: it may have been moved over since
          const extra = Math.min(q, Math.max(0, q + (spotNow.get(a) || 0) - (near.list.find((b) => b.asset === a)?.qty || 0)));
          if (extra > 0) { add(a, extra); assumed = true; }
        }
      }
      return out;
    };
    const days = [], want = new Map();
    for (let back = SPOT_DAYS; back >= 0; back--) {
      const start = startOfDay(now, back), day = dayOf(start), before = dayOf(startOfDay(now, back + 1)), held = heldAt(start, before);
      if (!held) continue;
      days.push({ day, before, held });
      for (const [a, q] of held) if (!DOLLARS.has(a)) want.set(a, Math.max(want.get(a) || 0, q * (usd(a) || 0)));
    }
    for (const x of rewards || []) if (!DOLLARS.has(x.asset) && !want.has(x.asset)) want.set(x.asset, 1);
    const coins = [...want].filter(([, v]) => v >= 1).sort((a, b) => b[1] - a[1]).slice(0, 80).map(([a]) => a);
    const closes = await this.closesOf(coins);
    if (gen !== this.gen) throw fail('none', 'The key was changed');
    const missing = coins.filter((a) => !closes.get(a));
    if (missing.length) problems.push({ part: 'Daily prices', message: `none for ${missing.slice(0, 5).join(', ')}` });
    const today = dayOf(now);
    for (const { day, before, held } of days) {
      const out = {};
      for (const [a, q] of held) {
        const c = closes.get(a), end = day === today ? usd(a) : c?.get(day), begin = c?.get(before);
        if (end > 0 && begin > 0 && Math.abs(q * (end - begin)) >= 0.005) out[a] = q * (end - begin);
      }
      s.days[day] = out;
    }
    if (rewards) {
      for (const d of Object.keys(s.earn)) if (d >= dayOf(first)) delete s.earn[d];
      for (const x of rewards) {
        const day = dayOf(x.t), price = DOLLARS.has(x.asset) ? 1 : closes.get(x.asset)?.get(day) ?? usd(x.asset);
        if (price > 0) { const d = (s.earn[day] ||= {}); d[x.asset] = (d[x.asset] || 0) + x.qty * price; }
      }
    }
    this.saveHistory();
    return { t: now, today, from: [...Object.keys(s.days), ...Object.keys(s.earn)].sort()[0] || today, days: s.days, earn: s.earn, problems, assumed };
  }

  /** Earn rewards between two moments: [{ t, asset, qty }]. */
  async rewards(from, to) {
    const span = { startTime: String(from), endTime: String(to) };
    const lists = await Promise.all([...['BONUS', 'REALTIME', 'REWARDS'].map((type) => this.allRows('flexibleRewards', { ...span, type })), this.allRows('lockedRewards', span)]);
    return lists.flat().map((r) => ({ t: num(r.time), asset: String(r.asset), qty: num(r.rewards ?? r.amount) || 0 })).filter((r) => r.t && r.qty > 0);
  }

  /** Each coin's closing price of the last days on this computer's calendar: asset → Map(day → dollars). */
  async closesOf(coins) {
    const have = await this.slowly('closes', 6 * 3600000, async () => new Map()), m = this.prices.map, today = dayOf(this.now());
    const off = -new Date(this.now()).getTimezoneOffset(), zone = `${off < 0 ? '-' : ''}${Math.floor(Math.abs(off) / 60)}${off % 60 ? `:${pad(Math.abs(off) % 60)}` : ''}`;
    const read = async (pair) => {
      const at = `/api/v3/klines?symbol=${encodeURIComponent(pair)}&interval=1d&limit=${SPOT_DAYS + 3}`;
      const rows = await this.publicGet(`${at}&timeZone=${encodeURIComponent(zone)}`) || await this.publicGet(at);
      return Array.isArray(rows) ? new Map(rows.map((k) => [dayOf(Number(k[0]) + 12 * 3600000), Number(k[4])])) : null;
    };
    const one = async (a) => {
      if (have.get(a)?.day === today) return;
      const direct = ['USDT', 'USDC', 'FDUSD'].map((q) => a + q).find((p) => m.get(p) > 0);
      let out = null;
      if (direct) out = await read(direct);
      else if (m.get(`USDT${a}`) > 0) { const r = await read(`USDT${a}`); out = r && new Map([...r].map(([d, v]) => [d, 1 / v])); } else if (m.get(`${a}BTC`) > 0) { const [r, b] = await Promise.all([read(`${a}BTC`), read('BTCUSDT')]); out = r && b && new Map([...r].map(([d, v]) => [d, v * b.get(d)])); }
      if (out) have.set(a, { day: today, out });
    };
    const queue = [...coins];
    await Promise.all(Array.from({ length: 5 }, async () => { while (queue.length) await one(queue.shift()); }));
    return new Map([...have].map(([a, x]) => [a, x.out]));
  }

  /** The futures income between two moments. A full answer may have left some out: its span is halved until none is. */
  async income(from, to, rows) {
    const list = await this.get('futuresIncome', { startTime: String(from), endTime: String(to), limit: '1000' });
    if (list.length >= 1000 && to - from > 1000) {
      const mid = Math.floor((from + to) / 2);
      await this.income(from, mid, rows);
      await this.income(mid + 1, to, rows);
      return;
    }
    for (const r of list) rows.set([r.tranId, r.incomeType, r.asset, r.symbol, r.time, r.tradeId, r.income].join('|'), r);
  }

  // The days older than Binance lists them, kept on this computer, encrypted like the key and apart for each account.
  idOf(spot) { return createHash('sha256').update(spot?.uid ? `uid ${spot.uid}` : `key ${this.keys.key}`).digest('hex').slice(0, 24); }

  historyFile() { return path.join(path.dirname(this.file), 'binance-wallet.json'); }

  history() {
    if (!this.past) {
      this.past = {};
      try { this.past = JSON.parse(this.crypt.decrypt(Buffer.from(JSON.parse(readFileSync(this.historyFile(), 'utf8')).data, 'base64'))) || {}; } catch { /* none yet, or another computer's */ }
    }
    return (this.past[this.id] ||= { days: {}, balance: {}, upTo: null, from: null });
  }

  saveHistory() {
    if (!this.kept) return; // the key isn't kept either
    try {
      const f = this.historyFile();
      writeFileSync(`${f}.tmp`, JSON.stringify({ data: this.crypt.encrypt(JSON.stringify(this.past)).toString('base64') }), { mode: 0o600 });
      renameSync(`${f}.tmp`, f);
    } catch { /* read again from Binance the next time */ }
  }
}

/** Connects the page's calls (desktop/preload.cjs) to the account. Only the app's own page may ask. */
export function setupBinance({ ipcMain, isAppUrl, safeStorage, dir }) {
  const account = new BinanceAccount({
    file: path.join(dir, 'binance-account.json'),
    crypt: {
      // On Linux without a key store, safeStorage only scrambles the text: that doesn't count.
      available: () => { try { return safeStorage.isEncryptionAvailable() && safeStorage.getSelectedStorageBackend?.() !== 'basic_text'; } catch { return false; } },
      encrypt: (s) => safeStorage.encryptString(s),
      decrypt: (b) => safeStorage.decryptString(b),
    },
  });
  const handle = (name, fn) => ipcMain.handle(name, async (e, arg) => {
    if (!isAppUrl(e.senderFrame?.url || '')) return { error: 'Not allowed' };
    try { return { ok: await fn(arg) }; } catch (err) { return { error: err.code ? err.message : 'Something went wrong while reading the account', code: err.code || 'other' }; }
  });
  handle('binance:status', () => account.status());
  handle('binance:connect', (keys) => account.connect(keys));
  handle('binance:disconnect', () => account.disconnect());
  handle('binance:overview', () => account.overview());
  handle('binance:trades', (symbol) => account.tradesOf(symbol));
  handle('binance:wallet', () => account.wallet());
  handle('binance:performance', () => account.performance());
  handle('binance:spot', () => account.spotPerformance());
  return account;
}
