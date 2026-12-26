// The user's own Binance account, read only: open futures positions, balances and past trades.
//
//  - The key lives in this process. It's never given back to the page, never goes through the built-in
//    server (other websites can reach that one) and is sent only to Binance, to sign the requests.
//  - On disk it's encrypted by the operating system for this user account (Electron's safeStorage: DPAPI
//    on Windows, the Keychain on a Mac). Where that isn't available it's kept in memory until the app closes.
//  - A key that can trade, transfer or withdraw is refused, and only the GET requests in PATHS exist here:
//    there is no code that places, changes or cancels anything.

import { createHmac } from 'node:crypto';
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
  futuresTrades: [FUTURES, '/fapi/v1/userTrades'],
});
const TIME = new Map([[SPOT, '/api/v3/time'], [FUTURES, '/fapi/v1/time']]);
// What a key may be able to do and still count as read only; any other permission that is on, known here or not, refuses it.
const HARMLESS = new Set(['enableReading', 'enableFixReadOnly']);
const POWERS = { enableWithdrawals: 'withdraw', enableInternalTransfer: 'transfer', permitsUniversalTransfer: 'transfer', enableSpotAndMarginTrading: 'trade spot',
  enableMargin: 'use margin', enableFutures: 'trade futures', enableVanillaOptions: 'trade options', enablePortfolioMarginTrading: 'trade portfolio margin', enableFixApiTrade: 'trade (FIX)' };

const WEEK = 7 * 86400000;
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
    this.trades = new Map();
    this.spot = null;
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
    this.reset();
    for (const f of [this.file, `${this.file}.tmp`]) rmSync(f, { force: true });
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
    const futures = wrap(Promise.all([this.get('futuresPositions'), this.get('futuresAccount')]).then(([list, acc]) => ({
      wallet: num(acc.totalWalletBalance), pnl: num(acc.totalUnrealizedProfit),
      positions: (Array.isArray(list) ? list : []).filter((p) => num(p.positionAmt)).map((p) => ({
        symbol: `BINANCEF:${p.symbol}`, side: num(p.positionAmt) > 0 ? 'long' : 'short', qty: Math.abs(num(p.positionAmt)),
        entry: num(p.entryPrice), mark: num(p.markPrice), pnl: num(p.unRealizedProfit), liq: num(p.liquidationPrice) || null,
      })),
    })));
    if (!this.spot || this.now() - this.spot.t > 60000) {
      this.spot = { t: this.now(), p: wrap(this.get('spotAccount', { omitZeroBalances: 'true' }).then((a) => ({
        balances: (a.balances || []).map((b) => ({ asset: String(b.asset), qty: (num(b.free) || 0) + (num(b.locked) || 0) })).filter((b) => b.qty > 0),
      }))) };
    }
    const out = { futures: await futures, spot: await this.spot.p };
    if (gen !== this.gen) throw fail('none', 'The key was changed');
    return out;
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
        entry.list.set(r.id, { id: r.id, t: Math.floor(r.time / 1000), side: r.side === 'BUY' ? 'buy' : 'sell', price: num(r.price), qty: num(r.qty), pnl: num(r.realizedPnl) });
      }
      const last = rows.length >= 1000 ? Math.max(...rows.map((r) => r.time)) : null;
      from = last != null && last > from ? last : to + 1; // a full page: the rest of the week from its last trade on
    }
    entry.upTo = end - 60000; // a minute again next time: a trade can be listed late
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
  return account;
}
