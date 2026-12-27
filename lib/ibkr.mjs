// The user's own Interactive Brokers account, read only, for the Wallet page of the desktop apps
// (public/js/wallet-ibkr.js). It uses IBKR's Flex Web Service: a token that can only download the
// reports the user set up. It can't see live orders, trade or move money.
//
//  - The token lives in the desktop app's own process, like the Binance key (desktop/binance.mjs): never
//    given back to the page, not reachable through the built-in server, encrypted on disk, sent only to IBKR.
//  - IBKR makes these reports from the last finished day, so they are read a few times a day at most.

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, rmSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const SEND = ['https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/SendRequest', 'https://gdcdyn.interactivebrokers.com/AccountManagement/FlexWebService/SendRequest'];
const FRESH_MS = 4 * 3600000, AGAIN_MS = 60000, PATIENCE_MS = 150000;
// "Not ready yet, ask again shortly", in its different forms. 1018: too many requests.
const LATER = new Set(['1001', '1004', '1005', '1006', '1007', '1008', '1009', '1018', '1019', '1021']);
const REASONS = {
  1010: 'This Flex query is of an old kind IBKR no longer supports: create a new Activity Flex Query',
  1011: 'Flex Web Service is switched off for this account: turn it on in IBKR',
  1012: 'The Flex token has expired: create a new one in IBKR and connect it here',
  1013: 'The Flex token only works from another IP address: create one without an IP address in IBKR',
  1014: 'IBKR doesn\'t know this Query ID: check the number next to your query\'s name',
  1015: 'IBKR doesn\'t accept this token: copy it again from Flex Web Service',
  1016: 'This token belongs to another account than the query',
};
const fail = (code, message) => Object.assign(new Error(message), { code });
const num = (v) => { const x = Number(String(v ?? '').replace(/,/g, '')); return v === '' || v == null || !Number.isFinite(x) ? null : x; };
const isIbkr = (url) => { try { const u = new URL(url); return u.protocol === 'https:' && /(^|\.)(interactivebrokers\.com|ibkr\.com)$/.test(u.hostname); } catch { return false; } };

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s) => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(/^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTITIES[e] ?? m));
/** Every element with attributes, by name: Flex reports keep all their values in attributes. */
export function elementsOf(xml) {
  const out = new Map();
  for (const m of xml.matchAll(/<([A-Za-z]\w*)((?:\s+[\w:.-]+\s*=\s*"[^"]*")+)\s*\/?>/g)) {
    const row = {};
    for (const a of m[2].matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/g)) row[a[1]] = decode(a[2]);
    if (!out.has(m[1])) out.set(m[1], []);
    out.get(m[1]).push(row);
  }
  return out;
}
const textOf = (xml, tag) => { const m = new RegExp(`<${tag}>\\s*([^<]*?)\\s*</${tag}>`).exec(xml); return m ? decode(m[1]) : null; };

/** "20261224", "2026-12-24" or either with a time after it → "2026-12-24"; null for anything else. */
export function flexDay(v) {
  const m = /^(\d{4})-?(\d{2})-?(\d{2})(?!\d)/.exec(String(v || ''));
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/**
 * A Flex report (XML) as the Wallet page needs it, amounts in the account's base currency:
 * { accounts, currency, nav: { day: value }, flows: { day: paid in or out }, realized: { day: { symbol: profit } },
 *   income: { day: { dividends, interest, fees } }, positions, cash, missing: [sections not in the report] }.
 */
export function readFlex(xml) {
  const el = elementsOf(xml), rows = (n) => el.get(n) || [];
  if (!rows('FlexStatement').length) throw fail('report', 'IBKR sent an empty report: check that the query is an Activity Flex Query in XML format');
  const out = { accounts: [...new Set(rows('FlexStatement').map((r) => r.accountId).filter(Boolean))].sort(), currency: null, nav: {}, flows: {}, realized: {}, income: {}, positions: [], cash: [], missing: [] };
  let badDates = 0;
  const day = (...v) => { for (const x of v) { const d = flexDay(x); if (d) return d; } if (v.some(Boolean)) badDates++; return null; };
  const add = (o, k, v) => { o[k] = (o[k] || 0) + v; };
  const inBase = (r, v) => (num(v) || 0) * (num(r.fxRateToBase) ?? 1);
  const equity = rows('EquitySummaryByReportDateInBase');
  out.currency = rows('AccountInformation').find((r) => r.currency)?.currency || equity.find((r) => r.currency)?.currency || 'USD';

  for (const r of equity) { const d = day(r.reportDate); if (d && num(r.total) != null) add(out.nav, d, num(r.total)); }
  // The same trades can come as executions and again as orders, closed lots and sums: only one kind counts.
  const fills = rows('Trade').filter((r) => !r.levelOfDetail || r.levelOfDetail === 'EXECUTION');
  for (const r of fills.length ? fills : rows('Order')) {
    const d = day(r.tradeDate, r.dateTime, r.reportDate), v = inBase(r, r.fifoPnlRealized);
    if (d && v) add((out.realized[d] ||= {}), r.underlyingSymbol || r.symbol || 'Other', v); // IBKR's figure already has the commissions in it
  }
  const cash = rows('CashTransaction'), detail = cash.filter((r) => r.levelOfDetail !== 'SUMMARY');
  for (const r of detail.length ? detail : cash) {
    const d = day(r.reportDate, r.dateTime, r.settleDate), v = inBase(r, r.amount), type = String(r.type || '');
    if (!d || !v) continue;
    if (/deposit|withdrawal/i.test(type)) add(out.flows, d, v);
    else add((out.income[d] ||= {}), /dividend|withholding/i.test(type) ? 'dividends' : /interest/i.test(type) ? 'interest' : 'fees', v);
  }
  // Shares and cash moved in from or out to another account are no profit either.
  for (const r of rows('Transfer')) {
    const d = day(r.reportDate, r.date, r.dateTime), v = (num(r.positionAmountInBase) ?? inBase(r, r.positionAmount)) + inBase(r, r.cashTransfer);
    if (d && v) add(out.flows, d, /^out$/i.test(r.direction || '') ? -Math.abs(v) : Math.abs(v));
  }
  const open = rows('OpenPosition'), sums = open.filter((r) => r.levelOfDetail !== 'LOT'), at = new Map(), last = open.map((r) => flexDay(r.reportDate) || '').sort().at(-1);
  for (const r of sums.length ? sums : open) {
    if (last && r.reportDate && flexDay(r.reportDate) !== last) continue;
    const k = r.conid || r.symbol, p = at.get(k) || { symbol: r.symbol || '?', name: r.description || '', kind: r.assetCategory || '', currency: r.currency || out.currency, exchange: r.listingExchange || '', qty: 0, price: num(r.markPrice), cost: 0, value: 0, gain: 0 };
    p.qty += num(r.position) || 0;
    p.value += inBase(r, r.positionValue ?? (num(r.position) || 0) * (num(r.markPrice) || 0) * (num(r.multiplier) || 1));
    p.cost += inBase(r, r.costBasisMoney);
    p.gain += inBase(r, r.fifoPnlUnrealized);
    at.set(k, p);
  }
  out.positions = [...at.values()].filter((p) => p.qty).sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
  const lastNav = Object.keys(out.nav).sort().at(-1), money = rows('CashReportCurrency');
  const sum = money.filter((r) => /^BASE/i.test(r.currency || r.levelOfDetail || ''));
  out.cashTotal = sum.length ? sum.reduce((s, r) => s + (num(r.endingCash) || 0), 0) : equity.filter((r) => flexDay(r.reportDate) === lastNav && num(r.cash) != null).reduce((s, r) => s + num(r.cash), equity.length ? 0 : NaN);
  if (!Number.isFinite(out.cashTotal)) out.cashTotal = null;
  const by = new Map();
  for (const r of money) if (/^[A-Z]{3}$/.test(r.currency || '') && num(r.endingCash)) by.set(r.currency, (by.get(r.currency) || 0) + num(r.endingCash));
  out.cash = [...by].map(([currency, amount]) => ({ currency, amount }));

  const has = (...names) => names.some((n) => xml.includes(`<${n}`));
  if (!has('EquitySummaryInBase', 'EquitySummaryByReportDateInBase')) out.missing.push('Net Asset Value (NAV) in Base');
  if (!has('OpenPositions', 'OpenPosition')) out.missing.push('Open Positions');
  if (!has('Trades', 'Trade')) out.missing.push('Trades');
  if (!has('CashTransactions', 'CashTransaction')) out.missing.push('Cash Transactions');
  if (badDates) throw fail('report', 'The dates in the report can\'t be read: set the query\'s Date Format to yyyyMMdd');
  if (out.missing.length === 4) throw fail('report', `The query has none of the sections needed: ${out.missing.join(', ')}`);
  out.until = [lastNav, last, ...Object.keys(out.realized)].filter(Boolean).sort().at(-1) || null;
  return out;
}

/** A new report with the days before it that only the earlier one has. Another account's are dropped. */
export function joinReports(old, now) {
  if (!old || old.accounts?.join() !== now.accounts.join() || old.currency !== now.currency) return now;
  const first = [...Object.keys(now.nav), ...Object.keys(now.realized), ...Object.keys(now.income), ...Object.keys(now.flows)].sort()[0];
  const out = { ...now };
  for (const k of ['nav', 'flows', 'realized', 'income']) out[k] = { ...Object.fromEntries(Object.entries(old[k] || {}).filter(([d]) => !first || d < first)), ...now[k] };
  return out;
}

export class IbkrAccount {
  /** crypt: { available(), encrypt(text) → Buffer, decrypt(Buffer) → text }. */
  constructor({ dir, crypt, fetchFn = (...a) => fetch(...a), now = Date.now, wait = (ms) => new Promise((r) => { setTimeout(r, ms); }) }) {
    Object.assign(this, { crypt, fetchFn, now, wait });
    this.file = path.join(dir, 'ibkr-account.json');
    this.reportFile = path.join(dir, 'ibkr-report.json');
    this.keys = null;
    this.kept = false;
    this.lost = false;
    this.gen = 0;
    this.have = null;   // { t, id, report }
    this.busy = null;
    this.triedAt = 0;
    const saved = this.load(this.file);
    if (saved === null) this.lost = true;
    else if (saved?.token && saved?.query) { this.keys = { token: saved.token, query: saved.query }; this.kept = true; this.have = this.load(this.reportFile) || null; if (this.have?.id !== this.id()) this.have = null; }
  }

  /** What a file holds; undefined without one, null when this computer or user can't decrypt it. */
  load(file) {
    let data;
    try { data = JSON.parse(readFileSync(file, 'utf8')).data; } catch { return undefined; }
    try { return JSON.parse(this.crypt.decrypt(Buffer.from(data, 'base64'))); } catch { return null; }
  }

  save(file, value) {
    if (!this.crypt.available()) return false;
    try {
      const data = this.crypt.encrypt(JSON.stringify(value)).toString('base64');
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(`${file}.tmp`, JSON.stringify({ data }), { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
      return true;
    } catch { return false; }
  }

  id(keys = this.keys) { return createHash('sha256').update(`${keys.query}`).digest('hex').slice(0, 24); }

  status() { return { connected: !!this.keys, query: this.keys?.query || null, kept: this.kept, lost: this.lost }; }

  async connect({ token, query } = {}) {
    const next = { token: String(token || '').trim(), query: String(query || '').trim() };
    if (!/^\d{10,64}$/.test(next.token)) throw fail('format', 'The token should be a long number: copy it from Flex Web Service in IBKR');
    if (!/^\d{3,14}$/.test(next.query)) throw fail('format', 'The Query ID should be a number: it\'s next to your query\'s name in IBKR');
    const old = this.have?.report, gen = ++this.gen; // answers for an earlier token are dropped
    const report = joinReports(old, readFlex(await this.download(next)));
    if (gen !== this.gen) throw fail('none', 'The connection was changed');
    this.busy = null;
    this.keys = next;
    this.lost = false;
    this.have = { t: this.now(), id: this.id(), report };
    this.kept = this.save(this.file, next);
    if (this.kept) this.save(this.reportFile, this.have);
    return this.status();
  }

  disconnect() {
    this.gen++;
    this.keys = this.have = this.busy = null;
    this.kept = this.lost = false;
    for (const f of [this.file, this.reportFile]) for (const x of [f, `${f}.tmp`]) rmSync(x, { force: true });
    return this.status();
  }

  /** The last report, { t, report, problem? }: read again after a few hours, or when asked to (`again`, once a minute). */
  async report(again = false) {
    if (!this.keys) throw fail('none', 'No IBKR report is connected');
    const now = this.now(), old = this.have, due = !old || now - old.t > (again ? AGAIN_MS : FRESH_MS);
    if (!this.busy && due && (!old || again || now - this.triedAt > 15 * 60000)) {
      const gen = this.gen, keys = this.keys;
      this.triedAt = now;
      const busy = this.busy = this.download(keys).then((xml) => {
        const report = joinReports(old?.report, readFlex(xml));
        if (gen !== this.gen) throw fail('none', 'The connection was changed');
        this.have = { t: this.now(), id: this.id(), report };
        this.problem = null;
        if (this.kept) this.save(this.reportFile, this.have);
      }).catch((e) => { if (gen === this.gen) this.problem = e.code ? e.message : 'The report from IBKR couldn\'t be read'; if (!old) throw e.code ? e : fail('report', this.problem); })
        .finally(() => { if (this.busy === busy) this.busy = null; });
      busy.catch(() => {});
    }
    // With an earlier report at hand the page shows that one now; it asks again while `busy`.
    if (this.busy && (!this.have || again)) await this.busy;
    if (!this.have) throw fail('none', 'The connection was changed');
    return { ...this.have, busy: !!this.busy, problem: this.problem || null };
  }

  /** Asks IBKR to make the report, then picks it up. Messages never hold an address: it carries the token. */
  async download({ token, query }) {
    const from = this.now();
    let ask = null, pause = 2000;
    const retry = async (code) => {
      if (this.now() - from > PATIENCE_MS) throw fail('busy', 'IBKR is taking too long to make the report: try again in a few minutes');
      await this.wait(code === '1018' ? 15000 : pause);
      pause = Math.min(10000, pause * 1.5);
    };
    while (!ask) {
      let xml = null;
      for (const url of SEND) { try { xml = await this.text(url, { t: token, q: query, v: '3' }); break; } catch (e) { if (url === SEND.at(-1)) throw e; } }
      const code = textOf(xml, 'ErrorCode'), ref = textOf(xml, 'ReferenceCode');
      if (textOf(xml, 'Status') === 'Success' && /^\d+$/.test(ref || '')) ask = { ref, url: textOf(xml, 'Url') };
      else if (LATER.has(code)) await retry(code);
      else throw this.refusal(xml, code);
    }
    const url = isIbkr(ask.url) ? ask.url : SEND[0].replace('SendRequest', 'GetStatement');
    await this.wait(1500);
    for (;;) {
      const xml = await this.text(url, { t: token, q: ask.ref, v: '3' });
      if (/<FlexQueryResponse[\s>]/.test(xml)) return xml;
      const code = textOf(xml, 'ErrorCode');
      if (!LATER.has(code)) throw this.refusal(xml, code);
      await retry(code);
    }
  }

  refusal(xml, code) {
    if (REASONS[code]) return fail('auth', REASONS[code]);
    const said = textOf(xml, 'ErrorMessage');
    return fail('api', said ? `IBKR says: ${said.slice(0, 160)}` : 'IBKR gave an unexpected answer: try again later');
  }

  async text(url, params) {
    let to = new URL(url);
    for (const [k, v] of Object.entries(params)) to.searchParams.set(k, v);
    for (let hop = 0; hop < 4; hop++) {
      let r;
      try {
        r = await this.fetchFn(to.href, { method: 'GET', redirect: 'manual', headers: { 'User-Agent': 'Wickline', Accept: 'application/xml, text/xml, */*' }, signal: AbortSignal.timeout(60000) });
      } catch { throw fail('network', "Can't reach IBKR: check your internet connection"); }
      if (r.status >= 300 && r.status < 400) {
        const next = new URL(r.headers.get('location') || '', to).href;
        if (!isIbkr(next)) break; // the token goes to IBKR only
        to = new URL(next);
        continue;
      }
      const text = await r.text().catch(() => '');
      if (!r.ok && !textOf(text, 'ErrorCode')) throw fail('network', `IBKR's report service isn't available right now (HTTP ${r.status})`);
      return text;
    }
    throw fail('network', "IBKR's report service isn't available right now");
  }
}

/** Connects the page's calls to the account, the same way as setupBinance (desktop/binance.mjs). */
export function setupIbkr({ ipcMain, isAppUrl, safeStorage, dir }) {
  const account = new IbkrAccount({
    dir,
    crypt: {
      available: () => { try { return safeStorage.isEncryptionAvailable() && safeStorage.getSelectedStorageBackend?.() !== 'basic_text'; } catch { return false; } },
      encrypt: (s) => safeStorage.encryptString(s),
      decrypt: (b) => safeStorage.decryptString(b),
    },
  });
  const handle = (name, fn) => ipcMain.handle(name, async (e, arg) => {
    if (!isAppUrl(e.senderFrame?.url || '')) return { error: 'Not allowed' };
    try { return { ok: await fn(arg) }; } catch (err) { return { error: err.code ? err.message : 'Something went wrong while reading the report', code: err.code || 'other' }; }
  });
  handle('ibkr:status', () => account.status());
  handle('ibkr:connect', (keys) => account.connect(keys));
  handle('ibkr:disconnect', () => account.disconnect());
  handle('ibkr:report', (again) => account.report(again === true));
  return account;
}
