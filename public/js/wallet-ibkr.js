// The Interactive Brokers side of the Wallet page (wallet.js): the setup steps, a calendar of how the
// account's value changed each day (deposits left out), and the holdings, from the user's own Flex
// reports. lib/ibkr.mjs in the desktop apps holds the token and fetches them; this page gets figures only.

import { esc, fixed, formatNumber, smartDecimals } from './util.js';
import { locale } from './i18n.js';
import { apiUrl, dataMode } from './env.js';
import { askConfirm } from './confirm-dialog.js';
import { dateOf, keyOf } from './wallet.js';

const api = globalThis.window?.wicklineDesktop?.ibkr || globalThis.window?.wicklineLite?.ibkr;
const ask = async (p) => { const r = await p; if (r?.error) throw Object.assign(new Error(r.error), { code: r.code }); return r.ok; };
const sumOf = (o) => Object.values(o || {}).reduce((s, v) => s + v, 0);

/**
 * Each day's gain and its parts: { day: { net, base, trades, dividends, interest, fees, open } }. net: the account's
 * value against the day before, without money paid in or out; open: what's left after the other parts, which is
 * how the open positions moved. A report without the account's daily value gives closed trades and income only (open: null).
 */
export function gainsOf(report) {
  const out = {}, days = Object.keys(report.nav).sort();
  const parts = (d) => { const i = report.income[d] || {}; return { trades: sumOf(report.realized[d]), dividends: i.dividends || 0, interest: i.interest || 0, fees: i.fees || 0 }; };
  if (days.length < 2) {
    for (const d of new Set([...Object.keys(report.realized), ...Object.keys(report.income)])) { const p = parts(d); out[d] = { net: p.trades + p.dividends + p.interest + p.fees, base: null, ...p, open: null }; }
    return out;
  }
  // Anything dated on a day without a value of its own (a weekend) counts on the next one that has it.
  const extra = [...new Set([...Object.keys(report.flows), ...Object.keys(report.realized), ...Object.keys(report.income)])].sort();
  let e = 0;
  while (e < extra.length && extra[e] <= days[0]) e++;
  for (let k = 1; k < days.length; k++) {
    const d = days[k], x = { trades: 0, dividends: 0, interest: 0, fees: 0 };
    let flow = 0;
    for (; e < extra.length && extra[e] <= d; e++) { const p = parts(extra[e]); for (const n of Object.keys(x)) x[n] += p[n]; flow += report.flows[extra[e]] || 0; }
    const net = report.nav[d] - report.nav[days[k - 1]] - flow;
    out[d] = { net, base: report.nav[days[k - 1]] + Math.max(0, flow), ...x, open: net - x.trades - x.dividends - x.interest - x.fees };
  }
  return out;
}

/** The return over some days in percent, each day's compounded so that deposits don't count; null when it can't be told. */
export function returnOf(gains, keep) {
  let r = 1, n = 0;
  for (const [d, g] of Object.entries(gains)) if (keep(d) && g.base > 0) { r *= 1 + g.net / g.base; n++; }
  return n ? (r - 1) * 100 : null;
}

/** Yahoo's ticker for a US stock or fund ("BRK B" → BRK-B). Others have exchange suffixes this can't tell for sure. */
export const chartOf = (p) => (p && p.kind === 'STK' && p.currency === 'USD' && /^[A-Z][A-Z0-9]*( [A-Z])?$/.test(p.symbol) ? p.symbol.replace(' ', '-') : null);

/**
 * The report's holdings at prices of this moment: { positions (each with live: true when it has one), change, n }.
 * quotes: Map of Yahoo's tickers → price. What has no live price, or one so far off that the shares must have been split, stays as it was.
 */
export function atPrices(report, quotes) {
  let change = 0, n = 0;
  const positions = report.positions.map((p) => {
    const now = quotes.get(chartOf(p)), by = p.price > 0 && now > 0 ? now / p.price : 0;
    if (!(by > 0.4 && by < 2.5)) return p;
    const more = p.value * (by - 1);
    change += more; n++;
    return { ...p, price: now, value: p.value + more, gain: p.gain + more, live: true };
  });
  return { positions, change, n };
}

/** Whole weekdays after a day and before today: how many trading days a report could be behind (holidays not known). */
export function weekdaysSince(day, now = new Date()) {
  let n = 0;
  for (let t = Date.parse(`${day}T00:00:00Z`) + 86400000, end = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()); t < end; t += 86400000) if (![0, 6].includes(new Date(t).getUTCDay())) n++;
  return n;
}

export class IbkrView {
  constructor(page) {
    this.page = page;
    this.on = !!api;
    this.connected = null; // not known yet
    this.data = this.error = null;
    this.edit = false;
    this.say = null;       // { text, tone } under the form
    this.busy = false;
    this.quotes = new Map(); // live prices, by Yahoo's ticker
    this.quotedAt = 0;
    this.told = '';        // what the last Refresh found
  }

  get unit() { const c = this.data?.report.currency; return !c || c === 'USD' ? '$' : `${c} `; }

  /** Connected again from elsewhere (key-file.js): asks anew the next time it is shown. */
  renew() { this.connected = this.data = this.error = this.say = null; this.edit = false; if (this.shown()) this.load(); }

  shown() { return !this.page.el.hidden && (this.page.account === 'ibkr' || this.page.account === 'all'); }

  paintPage() { if (this.shown() && !this.typing()) this.page.paint(); }

  /** Something is being typed in the form: a repaint would take it away. */
  typing() { return [...this.page.body.querySelectorAll('.wa-form input')].some((x) => x.value || x === document.activeElement); }

  async load(again = false) {
    if (!this.on) return;
    if (this.loading) { this.wanted ||= again; return; } // a Refresh pressed meanwhile comes next
    this.loading = true;
    const before = this.data;
    try {
      if (this.connected === null) {
        const s = await ask(api.status());
        this.connected = s.connected;
        this.kept = s.kept;
        if (s.lost) this.say = { text: "The saved token can't be read on this computer or Windows account: enter it again", tone: 'down' };
        this.page.paint();
      }
      if (!this.connected) return;
      if (again) { this.busy = true; this.paintPage(); }
      this.data = await ask(api.report(again));
      this.error = null;
      if (again) this.told = this.found(before);
      if (this.data.busy) { clearTimeout(this.timer); this.timer = setTimeout(() => { if (this.shown()) this.load(); }, 5000); }
    } catch (e) { this.error = e.message; } finally { this.loading = false; this.busy = false; }
    this.paintPage();
    if (this.wanted) { this.wanted = false; this.load(true); return; }
    if (await this.readPrices(again)) this.paintPage();
  }

  /** Live prices of the US stocks held, at most once a minute: the report itself only has closing ones. */
  async readPrices(again) {
    const want = [...new Set((this.data?.report.positions || []).map(chartOf).filter(Boolean))];
    if (!want.length || Date.now() - this.quotedAt < (again ? 5000 : 55000)) return false;
    try {
      if ((await dataMode()) !== 'server') return false;
      this.quotedAt = Date.now();
      const r = await fetch(apiUrl(`api/yahoo/quotes?symbols=${encodeURIComponent(want.join(','))}`), { signal: AbortSignal.timeout(20000) });
      for (const q of r.ok ? await r.json() : []) if (q.price > 0) this.quotes.set(q.symbol, q.price);
      return r.ok;
    } catch { return false; } // the closing prices stay
  }

  /** What a Refresh brought, in words. */
  found(before) {
    const d = this.data, until = d?.report.until;
    if (!until || d.problem) return '';
    const at = new Date().toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
    return before?.report.until && until > before.report.until ? `Checked at ${at}: new, now up to ${this.page.dm(until)}.` : `Checked at ${at}: IBKR has no newer day than ${this.page.dm(until)}.`;
  }

  async act(what) {
    const box = this.page.body, field = (id) => box.querySelector(`#${id}`);
    if (what === 'ib-again') { this.load(true); return; }
    if (what === 'ib-edit') { this.edit = !this.edit; this.say = null; this.page.paint(); return; }
    if (what === 'ib-remove') {
      if (!await askConfirm('Remove your IBKR token and the reports kept on this computer? To switch the token off completely, also delete it in IBKR.', { ok: 'Remove' })) return;
      try { await ask(api.disconnect()); this.connected = false; this.data = this.error = null; this.edit = false; this.say = { text: 'Removed', tone: '' }; } catch (e) { this.error = e.message; }
      this.page.day = null;
      this.page.paint();
      return;
    }
    if (what !== 'ib-connect' || this.connecting) return;
    const token = field('wa-ib-token'), query = field('wa-ib-query'), status = field('wa-ib-status'), btn = box.querySelector('[data-do="ib-connect"]');
    const tell = (text, tone = '') => { this.say = { text, tone }; const el = status.isConnected ? status : box.querySelector('#wa-ib-status'); if (el) { el.textContent = text; el.className = tone; } };
    if (!token.value.trim() || !query.value.trim()) { tell('Enter both the token and the Query ID', 'down'); return; }
    this.connecting = btn.disabled = true;
    tell('IBKR is making your report. This can take a minute or two…');
    try {
      const s = await ask(api.connect({ token: token.value, query: query.value }));
      token.value = query.value = ''; // never left in the page
      this.connected = true;
      this.kept = s.kept;
      this.edit = false;
      this.say = this.data = this.error = null;
      this.page.day = null;
      token.blur(); query.blur();
      this.connecting = false;
      if (this.shown()) this.page.paint();
      await this.load();
    } catch (e) { token.value = ''; tell(e.message, 'down'); } finally { this.connecting = btn.disabled = false; }
  }

  paint() {
    const p = this.page, body = p.body;
    if (this.connected === null) { body.innerHTML = p.wait(this.error, 'One moment…'); return; }
    if (!this.connected || this.edit) { if (!body.querySelector('.wa-form') || !this.typing()) body.innerHTML = this.formHtml(); return; }
    if (!this.data) { body.innerHTML = p.wait(this.error, 'Reading your IBKR report…') + this.footHtml(); return; }
    body.innerHTML = (p.tab === 'coins' ? this.holdingsHtml() : this.profitHtml()) + this.footHtml();
  }

  formHtml() {
    const s = this.say || { text: '', tone: '' };
    return `<div class="wa-form"><h4>${this.connected ? 'Replace the IBKR connection' : 'Connect Interactive Brokers (read only)'}</h4>
      <ol>
        <li>Log in to IBKR's <b>Client Portal</b> on the web and open <b>Performance &amp; Reports → Flex Queries</b>.</li>
        <li>Next to <b>Activity Flex Query</b>, click <b>+</b> and name it <b>Wickline</b>. Add these sections, and in each one choose <b>Select All</b>:
          <ul><li>Account Information</li><li>Cash Report</li><li>Cash Transactions</li><li>Net Asset Value (NAV) in Base</li><li>Open Positions</li><li>Trades</li><li>Transfers</li></ul></li>
        <li>Set <b>Format</b> to XML, <b>Period</b> to Last 365 Calendar Days and <b>Date Format</b> to yyyyMMdd. Leave <b>Breakout by Day</b> on No. Save it.</li>
        <li>Click the <b>i</b> next to the saved query and copy its <b>Query ID</b>.</li>
        <li>On the same page, open <b>Flex Web Service Configuration</b>, switch it on and create a token. Choose the longest expiry and leave the IP address empty.</li>
      </ol>
      <label><span>Token</span><input id="wa-ib-token" class="field" type="password" autocomplete="off" spellcheck="false"></label>
      <label><span>Query ID</span><input id="wa-ib-query" class="field" inputmode="numeric" autocomplete="off" spellcheck="false"></label>
      <div class="wa-go"><span id="wa-ib-status" role="status" class="${s.tone}">${esc(s.text)}</span>${this.connected ? '<button type="button" class="btn-ghost" data-do="ib-edit">Cancel</button>' : ''}<button type="button" class="btn-primary" data-do="ib-connect">Connect</button></div>
      <p class="wa-note">The token can only download your reports: it can't trade or move money. It's encrypted on this computer and sent only to IBKR.</p></div>`;
  }

  footHtml() {
    const d = this.data, at = d && new Date(d.t).toLocaleString(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const note = this.busy || d?.busy ? 'Getting a new report from IBKR…' : d ? `Up to ${this.page.dm(d.report.until || keyOf(new Date(d.t).getFullYear(), new Date(d.t).getMonth(), new Date(d.t).getDate()))}, read ${at}. ${this.told || 'IBKR makes these reports once a day, for finished trading days only: none for weekends and holidays.'}` : '';
    const late = d?.report.until && !d.busy && !this.busy ? weekdaysSince(d.report.until) : 0;
    const warn = [late > 3 ? `This report is ${late} weekdays behind, more than usual. In IBKR, check that your Flex query's Period is "Last 365 Calendar Days", or replace the token` : '', this.data && (this.error || d.problem) ? `Can't refresh: ${this.error || d.problem}` : '', d?.report.missing.length ? `Missing from your Flex query: ${d.report.missing.join(', ')}` : '', this.kept === false ? 'Kept until the app closes: this computer has no safe place for the token' : ''].filter(Boolean);
    return `${warn.map((w) => `<p class="wa-note" style="color: var(--down)" role="alert">${esc(w)}</p>`).join('')}<div class="wa-foot"><p class="wa-note">${esc(note)}</p>
      <button type="button" class="btn-ghost" data-do="ib-again"${this.busy || d?.busy ? ' disabled' : ''}>Refresh</button><button type="button" class="btn-ghost" data-do="ib-edit">Replace token</button><button type="button" class="btn-ghost" data-do="ib-remove">Remove</button></div>`;
  }

  pct(v) { return v == null ? '' : `${v < 0 ? '−' : v > 0 ? '+' : ''}${fixed(Math.abs(v), 2)}%`; }

  symbolHtml(symbol, chart) { return chart ? `<button type="button" data-sym="YAHOO:${esc(chart)}" title="Open the chart">${esc(symbol)}</button>` : `<b>${esc(symbol)}</b>`; }

  profitHtml() {
    const p = this.page, r = this.data.report, gains = gainsOf(r), net = Object.fromEntries(Object.entries(gains).map(([d, g]) => [d, g.net]));
    const days = Object.keys(net).sort(), n = new Date(), today = keyOf(n.getFullYear(), n.getMonth(), n.getDate());
    if (!days.length) return p.wait(null, 'There are no days with a result in the report yet. A new account or query needs a day or two.');
    const last = days.at(-1), inMonth = (d) => d.startsWith(p.month), keep = p.day ? (d) => d === p.day : inMonth, whole = Object.keys(r.nav).length > 1;
    const t = { trades: 0, open: 0, dividends: 0, interest: 0, fees: 0, net: 0 };
    for (const [d, g] of Object.entries(gains)) if (keep(d)) for (const k of Object.keys(t)) t[k] += g[k] || 0;
    // Closed trades of the same days: a weekend's belong to the day that counted them.
    const before = p.day ? days[days.indexOf(p.day) - 1] || '' : '', by = new Map();
    for (const [d, list] of Object.entries(r.realized)) if (p.day ? d <= p.day && d > before : inMonth(d)) for (const [s, v] of Object.entries(list)) by.set(s, (by.get(s) || 0) + v);
    const trades = [...by].sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])), list = trades.slice(0, p.day ? 40 : 12), known = new Map(r.positions.map((x) => [x.symbol, x]));
    const lines = [['Closed trades', t.trades], ...(whole ? [['Open positions', t.open]] : []), ['Dividends', t.dividends], ['Interest', t.interest], ['Fees and other', t.fees]].filter(([l, v]) => Math.abs(v) >= 0.005 || l === 'Closed trades' || l === 'Open positions');
    const month = returnOf(gains, inMonth), year = returnOf(gains, () => true);
    const week = p.lastDays(net, last);
    return `<div class="wa-tiles">${p.tile(`Last day (${p.dm(last)})`, p.usd(net[last], true), this.pct(returnOf(gains, (d) => d === last)), p.tone(net[last]))}${p.tile('Last 7 days', p.usd(week, true), '', p.tone(week))}${p.monthTiles(net, this.pct(month))}</div>
      <div class="wa-cols"><div>${p.calendarHtml(net, today, days[0])}</div>
        <div class="wa-side"><h4>${esc(p.day ? dateOf(p.day).toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long' }) : 'This month')}</h4>
        <table class="wa-table"><tbody>${lines.map(([l, v]) => `<tr><td><small>${l}</small></td><td class="${p.tone(v)}">${p.usd(v, true)}</td></tr>`).join('')}<tr><td><b>Total</b></td><td><b class="${p.tone(t.net)}">${p.usd(t.net, true)}</b></td></tr></tbody></table>
        ${list.length ? `<table class="wa-table" style="margin-top:12px"><thead><tr><th>Closed trades</th><th>Profit</th></tr></thead><tbody>${list.map(([s, v]) => `<tr><td>${this.symbolHtml(s, chartOf(known.get(s)))}</td><td class="${p.tone(v)}">${p.usd(v, true)}</td></tr>`).join('')}</tbody></table>` : ''}
        ${trades.length > list.length ? `<p class="wa-note">And ${trades.length - list.length} more</p>` : ''}</div></div>
      ${p.lineHtml(net, last)}
      <p class="wa-note">${whole ? `How your account's value changed each day, open positions included, deposits and withdrawals left out.${year != null ? ` Return over the days shown here: ${this.pct(year)}.` : ''}` : 'Closed trades, dividends, interest and fees only: your Flex query has no daily account value.'} Commissions are already taken off closed trades.</p>`;
  }

  holdingsHtml() {
    const p = this.page, closed = this.data.report, live = atPrices(closed, this.quotes), r = { ...closed, positions: live.positions }, day = Object.keys(r.nav).sort().at(-1), held = r.positions.reduce((s, x) => s + x.value, 0), total = day ? r.nav[day] + live.change : held + (r.cashTotal || 0), gain = r.positions.reduce((s, x) => s + x.gain, 0);
    const size = r.positions.reduce((s, x) => s + Math.abs(x.value), 0) || 1, qty = (v) => (p.hidden ? '••••' : new Intl.NumberFormat(locale, { maximumFractionDigits: 4 }).format(v));
    const names = { STK: 'Stocks and funds', OPT: 'Options', FUT: 'Futures', BOND: 'Bonds', FUND: 'Mutual funds', CRYPTO: 'Crypto', CASH: 'Currencies' }, kinds = new Map();
    for (const x of r.positions) kinds.set(names[x.kind] || 'Other', (kinds.get(names[x.kind] || 'Other') || 0) + x.value);
    return `<div class="wa-hero"><b>${p.usd(total)}</b><span>${live.n ? `now, at live prices: <em class="${p.tone(live.change)}" style="font-style: normal">${p.usd(live.change, true)}</em> since the close of ${esc(p.dm(r.until || day))}` : `at the close of ${esc(p.dm(r.until || day))}`}</span></div>
      <div class="wa-tiles">${[...kinds].map(([k, v]) => p.tile(k, p.usd(v), total > 0 ? `${fixed((v / total) * 100, 1)}%` : '')).join('')}${r.cashTotal != null ? p.tile('Cash', p.usd(r.cashTotal), r.cash.length > 1 && !p.hidden ? esc(r.cash.map((c) => `${c.currency} ${formatNumber(c.amount, 0)}`).join(', ')) : total > 0 ? `${fixed((r.cashTotal / total) * 100, 1)}%` : '') : ''}${p.tile('Open profit', p.usd(gain, true), '', p.tone(gain))}</div>
      <table class="wa-table"><thead><tr><th>Holding</th><th>Quantity</th><th>Price</th><th>Value</th><th>Open profit</th><th>Share</th></tr></thead><tbody>
      ${r.positions.map((x) => `<tr><td>${this.symbolHtml(x.symbol, chartOf(x))}${x.name ? `<br><small>${esc(x.name.length > 34 ? `${x.name.slice(0, 33)}…` : x.name)}</small>` : ''}</td><td>${qty(x.qty)}</td>
        <td>${x.price == null ? '—' : `${x.currency === 'USD' ? '$' : `${esc(x.currency)} `}${formatNumber(x.price, Math.min(4, smartDecimals(x.price)))}`}</td><td><b>${p.usd(x.value)}</b></td>
        <td class="${p.tone(x.gain)}">${p.usd(x.gain, true)}${x.cost ? `<br><small class="${p.tone(x.gain)}">${this.pct((x.gain / Math.abs(x.cost)) * 100)}</small>` : ''}</td>
        <td><div class="wa-share" title="${fixed((Math.abs(x.value) / size) * 100, 1)}%"><i style="width:${(Math.abs(x.value) / size) * 100}%"></i></div></td></tr>`).join('') || '<tr><td colspan="6">No open positions</td></tr>'}</tbody></table>
      ${live.n ? `<p class="wa-note">${live.n === r.positions.length ? 'Prices' : `${live.n} of ${r.positions.length} prices`} are live, US market hours only. Trades, deposits and cash are from the report, so what you did after ${esc(p.dm(r.until || day))} isn't in it yet.</p>` : ''}`;
  }
}
