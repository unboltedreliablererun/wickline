// The All side of the Wallet page (wallet.js): Binance, IBKR and MP2 together. What part of the
// portfolio each account and kind of asset is, how each has done, and the usual portfolio figures
// (return, volatility, drawdown, Sharpe…), worked out from the daily results the other sides have.

import { esc, fixed, formatNumber } from './util.js';
import { locale } from './i18n.js';
import { apiUrl, dataMode } from './env.js';
import { binanceGet } from './datafeed.js';
import { dateOf, keyOf } from './wallet.js';
import { gainsOf } from './wallet-ibkr.js';
import { yearsOf, totalsOf } from './wallet-mp2.js';

const YEAR = 365;
const MIN_DAYS = 14; // fewer days say too little for volatility and Sharpe
const FX_MS = 3600000;
const PERIODS = [[30, '30 days'], [90, '90 days'], [365, '1 year'], [0, 'All']];
const DOLLARS = new Set(['USDT', 'USDC', 'FDUSD', 'BUSD', 'TUSD', 'USDP', 'DAI', 'USD1', 'BFUSD', 'USD', 'RWUSD', 'EUR', 'EURI', 'AEUR', 'TRY', 'BRL', 'GBP', 'JPY']);

const keyBy = (d) => keyOf(d.getFullYear(), d.getMonth(), d.getDate());
export const dayAfter = (k, n = 1) => { const d = dateOf(k); return keyBy(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)); };

/**
 * A day-by-day account from its profits and its value now: Map(day → { p, base }), base being the value the day began
 * with. Going back, a day began with what it ended with less its profit, unless the value of the evening before is known.
 */
export function seriesFrom(net, value, today, known = {}) {
  const first = Object.keys(net).sort()[0], out = [];
  let end = value;
  if (first) for (let d = today; d >= first; d = dayAfter(d, -1)) { const p = net[d] || 0, base = known[dayAfter(d, -1)] ?? end - p; out.push([d, { p, base }]); end = base; }
  return new Map(out.reverse());
}

/** IBKR's daily gains with the days between (weekends) filled in, times a rate. */
export function seriesOfGains(gains, today, rate = 1) {
  const days = Object.keys(gains).filter((d) => gains[d].base != null).sort(), out = new Map();
  let base = null;
  if (days.length) {
    for (let d = days[0]; d <= today; d = dayAfter(d)) {
      const g = gains[d], b = g?.base != null ? g.base : base;
      out.set(d, { p: (g?.net || 0) * rate, base: b * rate });
      base = b + (g?.net || 0);
    }
  }
  return out;
}

/** MP2: each year's dividend spread evenly over its days. */
export function seriesOfMp2(accounts, from, today, rate = 1) {
  const out = new Map(), thisYear = Number(today.slice(0, 4)), books = accounts.map((a) => ({ a, years: new Map(yearsOf(a, thisYear).map((r) => [r.year, r])) }));
  for (let d = from; d <= today; d = dayAfter(d)) {
    const y = Number(d.slice(0, 4)), length = (new Date(y + 1, 0, 1) - new Date(y, 0, 1)) / 86400000, gone = Math.round((dateOf(d) - new Date(y, 0, 1)) / 86400000);
    let p = 0, base = 0;
    for (const { a, years } of books) {
      const r = years.get(y) || (y > a.start.slice(0, 4) ? { opening: [...years.values()].at(-1).closing, dividend: 0 } : null);
      if (!r) continue;
      const paid = Object.entries(a.paid).reduce((s, [k, v]) => (k.slice(0, 4) === d.slice(0, 4) && k <= d.slice(0, 7) ? s + v : s), 0), daily = r.dividend / length;
      base += r.opening + paid + (a.payout === 'yearly' ? 0 : daily * gone);
      if (base > 0) p += daily;
    }
    out.set(d, { p: p * rate, base: base * rate });
  }
  return out;
}

export function together(list, from) {
  const out = new Map();
  for (const s of list) for (const [d, x] of s) if (d >= from) { const o = out.get(d) || { p: 0, base: 0 }; o.p += x.p; o.base += x.base; out.set(d, o); }
  return new Map([...out].sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** The usual figures of a series: { days, profit, ret, year, vol, sharpe, drop, up, factor, best, worst }; percentages as such, null when unknown. */
export function figuresOf(series, from = '') {
  const list = [...series].filter(([d, x]) => d >= from && x.base > 0), n = list.length;
  if (!n) return null;
  let grown = 1, top = 1, drop = 0, gain = 0, loss = 0, up = 0, down = 0, best = null, worst = null;
  const r = list.map(([d, x]) => {
    const v = x.p / x.base;
    grown *= Math.max(0, 1 + v);
    top = Math.max(top, grown);
    drop = Math.min(drop, grown / top - 1);
    if (x.p > 0) { gain += x.p; up++; } else if (x.p < 0) { loss -= x.p; down++; }
    if (!best || v > best.v) best = { d, v };
    if (!worst || v < worst.v) worst = { d, v };
    return v;
  });
  const mean = r.reduce((s, v) => s + v, 0) / n, sd = n > 1 ? Math.sqrt(r.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1)) : 0, enough = n >= MIN_DAYS && sd > 1e-9;
  return { days: n, profit: list.reduce((s, [, x]) => s + x.p, 0), ret: (grown - 1) * 100, vol: enough ? sd * Math.sqrt(YEAR) * 100 : null, sharpe: enough ? (mean / sd) * Math.sqrt(YEAR) : null,
    drop: drop * 100, up: up + down ? (up / (up + down)) * 100 : null, factor: loss > 0 ? gain / loss : null, best: { d: best.d, v: best.v * 100 }, worst: { d: worst.d, v: worst.v * 100 } };
}

const CSS_TEXT = `
#wallet-modal { --s1: #338ced; --s2: #e76624; --s3: #00a888; --s4: #d28e05; --s5: #e24d8b; --s6: #0aac23; }
:root[data-theme="light"] #wallet-modal { --s1: #257de0; --s2: #f47230; --s3: #00b894; --s4: #f2a600; --s5: #ee7fac; --s6: #008a17; }
.wl-top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; }
.wl-top .wa-seg, .wl-part { margin: 0; }
.wl-part { width: fit-content; margin-bottom: 12px; }
.wl-split { display: flex; gap: 2px; height: 22px; margin: 8px 0 10px; }
.wl-split i { min-width: 3px; border-radius: 3px; }
.wl-key { display: grid; grid-template-columns: auto minmax(0, 1fr) auto auto; gap: 5px 10px; align-items: center; }
.wl-key i { width: 10px; height: 10px; border-radius: 3px; }
.wl-key b { color: var(--text-strong); text-align: right; } .wl-key span:nth-child(4n) { color: var(--muted); text-align: right; }
.wl-two { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px 28px; margin: 16px 0; }
.wa-table td.wl-what { white-space: normal; text-align: left; color: var(--muted); font-size: 12px; min-width: 190px; }
@media (max-width: 760px) { .wl-two { grid-template-columns: minmax(0, 1fr); } }
`;

export class AllView {
  constructor(page) {
    this.page = page;
    this.rates = new Map(); // "USDPHP" → { t, v }
    this.marks = null;      // { t, btc, spx }: daily closes to compare with
    this.period = 90;
    this.view = 'overview';
    const style = document.createElement('style');
    style.textContent = CSS_TEXT;
    document.head.append(style);
  }

  shown() { return !this.page.el.hidden && this.page.account === 'all'; }

  async load() {
    const ib = this.page.ibkr.data?.report.currency, need = ['USDPHP', ...(ib && ib !== 'USD' ? [`${ib}USD`] : [])];
    const server = (await dataMode().catch(() => null)) === 'server';
    const json = async (path) => { const r = await fetch(apiUrl(path), { signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); };
    await Promise.all([
      ...need.map(async (pair) => {
        if (!server || Date.now() - (this.rates.get(pair)?.t || 0) < FX_MS) return;
        try { const v = Number((await json(`api/yahoo/quotes?symbols=${pair}=X`)).find((q) => q.price > 0)?.price); if (v > 0) this.rates.set(pair, { t: Date.now(), v }); } catch { /* said on the page */ }
      }),
      (async () => {
        if (this.marks && Date.now() - this.marks.t < FX_MS) return;
        const [btc, spx] = await Promise.all([
          binanceGet('BINANCE', '/api/v3/klines?symbol=BTCUSDT&interval=1d&limit=370').then((l) => l.map((k) => [keyBy(new Date(k[0] + 43200000)), Number(k[4])])).catch(() => null),
          server ? json('api/yahoo/chart?symbol=%5EGSPC&tf=1D').then((j) => j.bars.slice(-300).map((b) => [new Date(b.time * 1000).toISOString().slice(0, 10), b.close])).catch(() => null) : null,
        ]);
        this.marks = { t: btc || spx ? Date.now() : 0, btc, spx };
      })(),
    ]);
    if (this.shown()) this.page.paint();
  }

  get peso() { const m = this.page.mp2.data; return m.cur === 'USD' && m.own ? m.own : this.rates.get('USDPHP')?.v || null; }

  act(what) {
    if (what.startsWith('al-p')) this.period = Number(what.slice(4));
    else if (what === 'al-overview' || what === 'al-calendar') { this.view = what.slice(3); this.page.pick = null; this.page.day = null; } else if (what === 'al-cur') this.inPesos = !this.inPesos;
    this.page.paint();
  }

  /** The accounts there are, in dollars: [{ id, name, value, series, first, note }], and what is still missing. */
  accounts(today) {
    const p = this.page, out = [], notes = [];
    if (p.connected()) {
      if (p.held) {
        const parts = p.parts(), net = parts?.net || {}, known = p.earned?.balance || {};
        out.push({ id: 'binance', name: 'Binance', value: p.held.total, series: p.earned ? seriesFrom(net, p.held.total, today, known) : new Map(), first: p.spot?.from || p.earned?.from });
        if (!p.spot && p.api.spot) notes.push(p.spotError ? `Spot and Earn results: ${p.spotError}` : 'Reading Binance Spot and Earn results…');
      } else notes.push(p.heldError ? `Binance: ${p.heldError}` : 'Reading Binance…');
    }
    const ib = p.ibkr;
    if (ib.connected) {
      const r = ib.data?.report;
      if (r) {
        const rate = r.currency === 'USD' ? 1 : this.rates.get(`${r.currency}USD`)?.v, day = Object.keys(r.nav).sort().at(-1), value = day ? r.nav[day] : r.positions.reduce((s, x) => s + x.value, 0) + (r.cashTotal || 0);
        if (rate) { const series = seriesOfGains(gainsOf(r), today, rate); out.push({ id: 'ibkr', name: 'IBKR', value: value * rate, rate, series, first: [...series.keys()][0] }); } else notes.push(`IBKR left out: no exchange rate for ${r.currency} yet`);
      } else notes.push(ib.error ? `IBKR: ${ib.error}` : 'Reading IBKR…');
    }
    if (p.mp2.data.accounts.length) {
      const value = p.mp2.data.accounts.reduce((s, a) => s + totalsOf(a).value, 0);
      if (this.peso) { const start = p.mp2.data.accounts.map((a) => a.start).sort()[0]; out.push({ id: 'mp2', name: 'MP2', value: value / this.peso, rate: 1 / this.peso, series: seriesOfMp2(p.mp2.data.accounts, `${start}-01`, today, 1 / this.peso), first: `${start}-01` }); } else notes.push('MP2 left out: no peso exchange rate yet. You can type one in the MP2 tab');
    }
    return { list: out, notes };
  }

  /** Everything held as kinds of assets and as single holdings, in dollars. */
  holdings(list) {
    const p = this.page, kinds = new Map(), single = [], add = (k, v) => { if (v) kinds.set(k, (kinds.get(k) || 0) + v); };
    for (const a of list) {
      if (a.id === 'binance') {
        let known = 0;
        for (const c of p.held.coins) {
          if (c.value == null) continue;
          known += c.value;
          add(DOLLARS.has(c.asset) ? 'Cash and stablecoins' : 'Crypto', c.value);
          single.push({ name: c.asset, where: 'Binance', value: c.value });
        }
        const rest = a.value - known;
        if (rest > Math.max(1, a.value * 0.002)) { add('Other Binance wallets', rest); single.push({ name: 'Other wallets', where: 'Binance', value: rest }); }
      } else if (a.id === 'ibkr') {
        const r = p.ibkr.data.report;
        for (const x of r.positions) { add(x.kind === 'STK' || x.kind === 'FUND' ? 'Stocks and funds' : x.kind === 'CRYPTO' ? 'Crypto' : 'Options, bonds and other', x.value * a.rate); single.push({ name: x.symbol, where: 'IBKR', value: x.value * a.rate }); }
        if (r.cashTotal) { add('Cash and stablecoins', r.cashTotal * a.rate); single.push({ name: `Cash (${r.currency})`, where: 'IBKR', value: r.cashTotal * a.rate }); }
        const rest = a.value - (r.positions.reduce((x, y) => x + y.value, 0) + (r.cashTotal || 0)) * a.rate; // accrued dividends, or a section the report hasn't got
        if (rest > Math.max(1, a.value * 0.002)) { add('Options, bonds and other', rest); single.push({ name: 'Other', where: 'IBKR', value: rest }); }
      } else { add('MP2 savings', a.value); single.push({ name: 'MP2', where: 'Pag-IBIG', value: a.value }); }
    }
    return { kinds: [...kinds], single: single.sort((a, b) => b.value - a.value) };
  }

  /** What an index did over the days from `from`, in percent. */
  mark(list, from) {
    if (!list?.length) return null;
    const start = list.filter(([d]) => d < from).at(-1) || list[0], end = list.at(-1);
    return start[1] > 0 && start !== end ? (end[1] / start[1] - 1) * 100 : null;
  }

  /** Every account's profit of each day in one calendar. k: from dollars to the shown currency. */
  calendarHtml(list, notes, today, k, views, swap) {
    const p = this.page, net = {}, lines = list.filter((a) => a.series.size).map((a) => [a.name, Object.fromEntries([...a.series].filter(([, x]) => x.p).map(([d, x]) => [d, x.p * k]))]);
    for (const [, o] of lines) for (const [d, v] of Object.entries(o)) net[d] = (net[d] || 0) + v;
    const top = `<div class="wl-top" style="margin-bottom: 12px">${views.replace('wl-part"', 'wl-part" style="margin: 0"')}${swap}</div>`;
    if (!lines.length) return top + p.wait(null, esc(notes.join('. ') || 'No daily results yet'));
    const starts = list.filter((a) => a.series.size && a.first).map((a) => `${a.name} from ${dateOf(a.first).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' })}`).join(', ');
    return top + p.calendarPage({ net, from: Object.keys(net).sort()[0] || today, today, lines, coins: [], title: 'By account this month',
      notes: [...notes, `Counted: ${starts}. IBKR is a day behind, MP2 dividends are spread evenly over their year, and open futures positions count once closed. Today's exchange rates are used for every day.`] });
  }

  splitHtml(title, rows, money) {
    const shown = rows.filter(([, v]) => v > 0), sum = shown.reduce((s, [, v]) => s + v, 0) || 1, share = (v) => `${fixed((v / sum) * 100, 1)}%`;
    return `<div><h4>${title}</h4><div class="wl-split" role="img" aria-label="${esc(shown.map(([n, v]) => `${n} ${share(v)}`).join(', '))}">${shown.map(([n, v, c]) => `<i style="flex: ${v / sum} 1 0; background: var(--s${c})" title="${esc(`${n}: ${share(v)}`)}"></i>`).join('')}</div>
      <div class="wl-key">${rows.map(([n, v, c]) => `<i style="background: var(--s${c})"></i><span>${esc(n)}</span><b>${v > 0 ? share(v) : '—'}</b><span>${money(v)}</span>`).join('')}</div></div>`;
  }

  paint() {
    const p = this.page, now = new Date(), today = keyBy(now), pesos = this.inPesos && this.peso, k = pesos ? this.peso : 1;
    p.unit = pesos ? '₱' : '$';
    p.points = null;
    const { list, notes } = this.accounts(today), money = (v, sign) => p.usd(v == null ? null : v * k, sign);
    const busy = p.ibkr.on && p.ibkr.connected === null;
    if (!list.length) {
      p.body.innerHTML = notes.length || busy ? p.wait(null, esc(notes.join('. ') || 'One moment…')) : '<div class="wa-empty"><p>Connect Binance or IBKR, or add your MP2 savings, to see your whole portfolio here.</p><button type="button" class="btn-ghost" data-account="binance">Binance</button> <button type="button" class="btn-ghost" data-account="ibkr">IBKR</button> <button type="button" class="btn-ghost" data-account="mp2">MP2</button></div>';
      return;
    }
    const views = `<div class="wa-seg wl-part" role="group" aria-label="What to show">${[['overview', 'Overview'], ['calendar', 'Profit calendar']].map(([v, l]) => `<button type="button" data-do="al-${v}" class="${v === this.view ? 'on' : ''}" aria-pressed="${v === this.view}">${l}</button>`).join('')}</div>`;
    const swap = this.peso ? `<button type="button" class="btn-ghost" data-do="al-cur" title="1 USD = ₱${formatNumber(this.peso, 2)}">Show in ${pesos ? '$' : '₱'}</button>` : '';
    if (this.view === 'calendar') { p.body.innerHTML = this.calendarHtml(list, notes, today, k, views, swap); return; }
    const total = list.reduce((s, a) => s + a.value, 0), wanted = this.period ? dayAfter(today, 1 - this.period) : '';
    // Together they can only be judged from the day all of them have results.
    const live = list.filter((a) => a.series.size && a.value > 0), common = live.map((a) => a.first).sort().at(-1) || today, from = wanted > common ? wanted : common;
    const all = live.length ? together(live.map((a) => a.series), from) : new Map(), f = figuresOf(all, from), pct = (v, sign = true) => (v == null ? '—' : `${v < 0 ? '−' : sign && v > 0 ? '+' : ''}${fixed(Math.abs(v), Math.abs(v) >= 1000 ? 0 : 2)}%`), tone = (v) => (v == null ? '' : p.tone(v));
    const own = new Map(list.map((a) => [a.id, figuresOf(a.series, wanted > (a.first || '') ? wanted : a.first || '')])), day = all.get(today), month = figuresOf(all, `${today.slice(0, 7)}-01`);
    const { kinds, single } = this.holdings(list), order = ['Crypto', 'Stocks and funds', 'MP2 savings', 'Cash and stablecoins', 'Options, bonds and other', 'Other Binance wallets']; // colors: neighbours stay easy to tell apart
    const colors = { binance: 1, ibkr: 2, mp2: 3 }, biggest = single[0], five = single.slice(0, 5).reduce((s, x) => s + x.value, 0);
    const since = f ? p.dm(from) : '', btc = f && this.mark(this.marks?.btc, from), spx = f && this.mark(this.marks?.spx, from), cols = list.filter((a) => a.id !== 'mp2' && own.get(a.id));
    const row = (name, what, get, show) => `<tr><td><b>${name}</b></td><td>${show(get(f), f)}</td>${cols.length > 1 ? cols.map((a) => `<td>${show(get(own.get(a.id)), own.get(a.id))}</td>`).join('') : ''}<td class="wl-what">${what}</td></tr>`;
    const colored = (v) => `<span class="${tone(v)}">${pct(v)}</span>`, few = (x) => (x && x.days < MIN_DAYS ? `<small>needs ${MIN_DAYS} days</small>` : '—');
    p.body.innerHTML = `${views}<div class="wl-top"><div class="wa-hero" style="margin: 4px 0 8px"><b>${money(total)}</b><span>${day ? `<span class="${tone(day.p)}">${money(day.p, true)}</span> today` : ''}</span></div>
        <div style="display: flex; gap: 8px; align-items: center"><div class="wa-seg" role="group" aria-label="Period">${PERIODS.map(([n, l]) => `<button type="button" data-do="al-p${n}" class="${n === this.period ? 'on' : ''}" aria-pressed="${n === this.period}">${l}</button>`).join('')}</div>
        ${swap}</div></div>
      ${notes.map((n) => `<p class="wa-note" style="margin: 0 0 6px">${esc(n)}</p>`).join('')}
      <div class="wa-tiles">${f ? `${p.tile(`Return since ${since}`, pct(f.ret), money(f.profit, true), tone(f.ret))}${p.tile('This month', pct(month?.ret), money(month?.profit, true), tone(month?.ret))}${p.tile('Biggest drop', pct(f.drop), 'from a high', tone(f.drop))}` : ''}
        ${f ? p.tile('Volatility', pct(f.vol, false), f.vol == null ? `needs ${MIN_DAYS} days` : f.vol < 15 ? 'low, a year' : f.vol < 40 ? 'medium, a year' : 'high, a year') + p.tile('Sharpe ratio', f.sharpe == null ? '—' : fixed(f.sharpe, 2), f.sharpe == null ? `needs ${MIN_DAYS} days` : 'return for the risk taken') : ''}${p.tile('Largest holding', biggest ? `${fixed((biggest.value / total) * 100, 1)}%` : '—', biggest ? esc(`${biggest.name}, ${biggest.where}`) : '')}</div>
      <div class="wl-two">${this.splitHtml('By account', list.map((a) => [a.name, a.value, colors[a.id]]), money)}${this.splitHtml('By kind', kinds.map(([n, v]) => [n, v, order.indexOf(n) + 1]).sort((a, b) => a[2] - b[2]), money)}</div>
      <h4>How they're doing</h4><table class="wa-table"><thead><tr><th>Account</th><th>Value</th><th>Share</th><th>Profit</th><th>Return</th><th>Counted from</th></tr></thead><tbody>${list.map((a) => { const x = own.get(a.id), start = wanted > (a.first || '') ? wanted : a.first; return `<tr><td><button type="button" data-account="${a.id}">${a.name}</button></td><td><b>${money(a.value)}</b></td><td>${total > 0 ? `${fixed((a.value / total) * 100, 1)}%` : '—'}</td><td class="${tone(x?.profit)}">${x ? money(x.profit, true) : '—'}</td><td>${x ? colored(x.ret) : '—'}</td><td>${x ? esc(dateOf(start).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' })) : '—'}</td></tr>`; }).join('')}</tbody></table>
      ${f ? p.lineHtml(Object.fromEntries([...all].map(([d, x]) => [d, x.p * k])), today) : ''}
      ${f ? `<h4 style="margin-top: 18px">Portfolio indicators</h4><table class="wa-table"><thead><tr><th>Indicator</th><th>All</th>${cols.length > 1 ? cols.map((a) => `<th>${a.name}</th>`).join('') : ''}<th style="text-align: left">What it means</th></tr></thead><tbody>
        ${row('Return', 'Growth over the period, deposits left out', (x) => x.ret, colored)}
        ${row('Volatility', 'How much it swings, as a yearly figure. Higher is riskier', (x) => x.vol, (v, x) => (v == null ? few(x) : pct(v, false)))}
        ${row('Sharpe ratio', 'Return against those swings. Above 1 is usually called good; short periods mislead', (x) => x.sharpe, (v, x) => (v == null ? few(x) : fixed(v, 2)))}
        ${row('Maximum drawdown', 'The biggest fall from a high', (x) => x.drop, colored)}
        ${row('Winning days', 'Days in profit, of the days with a result', (x) => x.up, (v) => (v == null ? '—' : `${fixed(v, 0)}%`))}
        ${row('Profit factor', 'Money won for each 1 lost. Below 1 loses money', (x) => x.factor, (v) => (v == null ? '—' : fixed(v, 2)))}
        ${row('Best day', '', (x) => x.best, (v) => `${colored(v.v)}<br><small>${p.dm(v.d)}</small>`)}${row('Worst day', '', (x) => x.worst, (v) => `${colored(v.v)}<br><small>${p.dm(v.d)}</small>`)}
        ${btc == null ? '' : `<tr><td><b>Bitcoin</b></td><td>${colored(btc)}</td>${cols.length > 1 ? '<td></td>'.repeat(cols.length) : ''}<td class="wl-what">Holding only Bitcoin since ${since}</td></tr>`}${spx == null ? '' : `<tr><td><b>S&amp;P 500</b></td><td>${colored(spx)}</td>${cols.length > 1 ? '<td></td>'.repeat(cols.length) : ''}<td class="wl-what">Holding only the US index since ${since}</td></tr>`}</tbody></table>` : ''}
      <h4 style="margin-top: 18px">Largest holdings</h4><table class="wa-table"><thead><tr><th>Holding</th><th>Where</th><th>Value</th><th>Share</th></tr></thead><tbody>${single.slice(0, 8).map((x) => `<tr><td><b>${esc(x.name)}</b></td><td>${esc(x.where)}</td><td>${money(x.value)}</td><td>${fixed((x.value / total) * 100, 1)}%</td></tr>`).join('')}</tbody></table>
      <p class="wa-note">The five largest are ${fixed((five / total) * 100, 0)}% of the portfolio. ${live.length > 1 ? `All is counted from ${since || 'the first day'}, when every account has results. ` : ''}Open futures positions count once closed, IBKR is a day behind, and MP2 dividends are spread over their year. Today's exchange rates are used for every day. Binance's value on days before this app saw it is worked back from the profits, so a deposit then can make a return look smaller or larger.</p>`;
  }
}
