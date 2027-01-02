// The Pag-IBIG MP2 side of the Wallet page (wallet.js): savings the user types in, as Pag-IBIG has no
// connection for apps. What was paid in each month, and each year's dividend as a rate or as the exact
// amount credited; from those, the totals in pesos and in another currency at today's exchange rate.
// Everything stays on this computer, with a backup file of its own.

import { esc, store, fixed, formatNumber, uid } from './util.js';
import { locale } from './i18n.js';
import { apiUrl, dataMode } from './env.js';
import { downloadFile } from './csv.js';
import { askConfirm } from './confirm-dialog.js';
import { pickerHtml } from './wallet.js';
import { later } from './background-timer.js';

const TERM = 60;       // months until an MP2 account matures
const FX_MS = 3600000;
const CURRENCIES = [['USD', 'US dollars'], ['EUR', 'Euros'], ['JPY', 'Japanese yen'], ['SGD', 'Singapore dollars'], ['HKD', 'Hong Kong dollars'], ['AUD', 'Australian dollars'], ['CAD', 'Canadian dollars'], ['GBP', 'British pounds'], ['AED', 'UAE dirhams'], ['SAR', 'Saudi riyals']];
const YM = /^(20\d\d)-(0[1-9]|1[0-2])$/;
const ym = (y, m) => `${y}-${String(m).padStart(2, '0')}`;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const good = (v, max) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max;

/** "1,500.50" or "₱1500.5" → 1500.5; '' → null; anything else → undefined. */
export function amountOf(text) {
  const s = String(text ?? '').replace(/[₱,%\s]/g, '').replace(/^php/i, '');
  return s === '' ? null : /^\d{1,12}(\.\d*)?$|^\.\d+$/.test(s) ? Number(s) : undefined;
}

/** Saved data or a backup file with everything unusable left out; null when it isn't MP2 data at all. */
export function cleanMp2(v) {
  if (!isObj(v) || !Array.isArray(v.accounts)) return null;
  const accounts = [];
  for (const a of v.accounts.slice(0, 30)) {
    if (!isObj(a) || !YM.test(a.start || '')) continue;
    const paid = {}, years = {};
    for (const [k, n] of Object.entries(isObj(a.paid) ? a.paid : {})) if (YM.test(k) && good(n, 1e12) && n > 0) paid[k] = n;
    for (const [k, y] of Object.entries(isObj(a.years) ? a.years : {})) {
      if (!/^20\d\d$/.test(k) || !isObj(y)) continue;
      const out = {};
      if (good(y.rate, 100)) out.rate = y.rate;
      if (good(y.amount, 1e12)) out.amount = y.amount;
      if (Object.keys(out).length) years[k] = out;
    }
    let id = /^\w{1,20}$/.test(a.id || '') ? a.id : uid();
    if (accounts.some((x) => x.id === id)) id = uid();
    accounts.push({ id, name: String(a.name || 'MP2').slice(0, 40), start: a.start, payout: a.payout === 'yearly' ? 'yearly' : 'stay', paid, years });
  }
  return { accounts, active: accounts.some((a) => a.id === v.active) ? v.active : accounts[0]?.id || null, cur: CURRENCIES.some(([c]) => c === v.cur) ? v.cur : 'USD', own: good(v.own, 1e6) && v.own > 0 ? v.own : null, remind: cleanRemind(v.remind) };
}

/** The yearly reminder to enter the dividend rate: { on, day: 'MM-DD', told: the day it was last said or null }. */
function cleanRemind(v) {
  const day = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(v?.day || '') ? v.day : '03-01';
  return { on: v?.on === true, day, told: /^20\d\d-\d\d-\d\d$/.test(v?.told || '') ? v.told : null };
}
const dayKey = (d) => `${ym(d.getFullYear(), d.getMonth() + 1)}-${String(d.getDate()).padStart(2, '0')}`;

/** The accounts that had savings in a year and have no dividend entered for it. */
export const withoutDividend = (data, year) => data.accounts.filter((a) => !a.years[year] && `${year}-12` >= a.start && `${year}-01` <= maturityOf(a.start) && Object.keys(a.paid).some((k) => k <= `${year}-12`));

/**
 * The reminder as it stands today: { year (whose rate it is about), missing: [accounts], due, say (time to tell it),
 * next: 'YYYY-MM-DD' }. From the chosen day on it is due until the rate is in, and told again once a week.
 */
export function reminderOf(data, now = new Date()) {
  const y = now.getFullYear(), today = dayKey(now), from = `${y}-${data.remind.day}`, missing = withoutDividend(data, y - 1), due = today >= from && missing.length > 0, { told } = data.remind;
  const week = told ? Math.round((Date.parse(today) - Date.parse(told)) / 86400000) >= 7 : true;
  const ahead = today < from && (missing.length > 0 || !withoutDividend(data, y).length);
  return { year: y - 1, missing, due, say: data.remind.on && due && (!told || told < from || week), next: due || ahead ? from : `${y + 1}-${data.remind.day}` };
}

/** The month an account matures: "2024-03" → "2029-03". */
export function maturityOf(start) { const [, y, m] = YM.exec(start); return ym(Number(y) + TERM / 12, Number(m)); }

/**
 * An account year by year: [{ year, opening, paid, rate, estimate, amount, dividend, exact, closing }].
 * estimate: the rate on the average of the 12 month-end balances (January's payment earns all 12
 * months, December's one), close to Pag-IBIG's own daily average. dividend: the exact amount if there is one.
 */
export function yearsOf(a, thisYear = new Date().getFullYear()) {
  const used = [...Object.keys(a.paid).map((k) => Number(k.slice(0, 4))), ...Object.keys(a.years).map(Number)];
  const first = Math.min(Number(a.start.slice(0, 4)), ...used), last = Math.max(first, Math.min(thisYear, Number(maturityOf(a.start).slice(0, 4))), ...used), out = [];
  let opening = 0;
  for (let year = first; year <= last; year++) {
    let paid = 0, months = 0;
    for (let m = 1; m <= 12; m++) { paid += a.paid[ym(year, m)] || 0; months += opening + paid; }
    const { rate = null, amount = null } = a.years[year] || {}, estimate = rate == null ? null : (months / 12) * (rate / 100), dividend = amount ?? estimate ?? 0;
    const closing = opening + paid + (a.payout === 'yearly' ? 0 : dividend);
    out.push({ year, opening, paid, rate, estimate, amount, dividend, exact: amount != null, closing });
    opening = closing;
  }
  return out;
}

export function totalsOf(a, thisYear) {
  const rows = yearsOf(a, thisYear), paid = rows.reduce((s, r) => s + r.paid, 0), dividends = rows.reduce((s, r) => s + r.dividend, 0);
  return { paid, dividends, value: rows.at(-1).closing, estimated: rows.some((r) => !r.exact && r.dividend > 0) };
}

export class Mp2View {
  constructor(page) {
    this.page = page;
    this.data = cleanMp2(store.get('mp2', null)) || { accounts: [], active: null, cur: 'USD', own: null, remind: cleanRemind(null) };
    this.year = new Date().getFullYear();
    this.fx = null; // { cur, rate, t }
    this.edit = false;
    this.say = '';
    page.body.addEventListener('change', (e) => { if (page.account === 'mp2') this.onChange(e); });
    if (page.tell) later(() => this.check(), 45000);
  }

  save() { store.set('mp2', this.data); }

  /** Every half hour: says once a week from the chosen day on that last year's rate is still missing. */
  check() {
    const r = reminderOf(this.data);
    if (r.say) {
      this.data.remind.told = dayKey(new Date());
      this.save();
      this.page.tell('MP2 dividend', `Time to enter your MP2 dividend rate for ${r.year}${r.missing.length < this.data.accounts.length ? ` (${r.missing.map((a) => a.name).join(', ')})` : ''}. Open Wallet > MP2.`, () => this.goTo(r));
    }
    later(() => this.check(), 30 * 60000);
  }

  /** Opens the page at the year a reminder is about. */
  goTo(r) {
    this.data.active = r.missing[0]?.id || this.data.active;
    this.year = r.year;
    this.edit = false;
    this.page.openAt('mp2');
    this.page.body.querySelector('[data-mp="rate"]')?.focus();
  }

  remindText() {
    const r = reminderOf(this.data), say = (d) => new Date(`${d}T12:00:00`).toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric' });
    if (r.due) return `<b>${r.year}'s dividend isn't entered yet.</b> <button type="button" class="btn-ghost" data-do="mp-due">Enter it</button>`;
    return this.data.remind.on ? `Next: ${esc(say(r.next))}, for ${Number(r.next.slice(0, 4)) - 1}'s rate. Said again every week until it's in.` : 'Off';
  }

  get account() { return this.data.accounts.find((a) => a.id === this.data.active) || null; }

  shown() { return !this.page.el.hidden && this.page.account === 'mp2'; }

  /** Today's exchange rate, from the app's own data server. */
  async load() {
    const cur = this.data.cur;
    if (this.fx?.cur === cur && Date.now() - this.fx.t < FX_MS) return;
    try {
      if ((await dataMode()) !== 'server') return;
      const r = await fetch(apiUrl(`api/yahoo/quotes?symbols=${cur}PHP=X`), { signal: AbortSignal.timeout(15000) });
      const list = r.ok ? await r.json() : [], rate = Number(list.find?.((q) => q.price > 0)?.price);
      if (!(rate > 0) || cur !== this.data.cur) return;
      this.fx = { cur, rate, t: Date.now() };
      if (this.shown()) this.figures();
    } catch { /* the figures stay in pesos until it can be read, or with the user's own rate */ }
  }

  get rate() { return this.data.own ?? (this.fx?.cur === this.data.cur ? this.fx.rate : null); }

  // --- what the user does -----------------------------------------------------------------------
  async act(what, el) {
    const now = new Date();
    if (what === 'mp-due') { this.goTo(reminderOf(this.data)); return; }
    if (what === 'mp-prev' || what === 'mp-next') this.year += what === 'mp-next' ? 1 : -1;
    else if (what === 'mp-pick') { this.data.active = el.dataset.id; this.year = now.getFullYear(); this.edit = false; this.save(); } else if (what === 'mp-add') {
      const a = { id: uid(), name: this.data.accounts.length ? `MP2 no. ${this.data.accounts.length + 1}` : 'My MP2', start: ym(now.getFullYear(), now.getMonth() + 1), payout: 'stay', paid: {}, years: {} };
      this.data.accounts.push(a);
      this.data.active = a.id;
      this.year = now.getFullYear();
      this.edit = true;
      this.save();
    } else if (what === 'mp-edit') this.edit = !this.edit;
    else if (what === 'mp-remove') {
      if (!await askConfirm(`Remove "${this.account.name}" and everything entered for it?`, { ok: 'Remove' })) return;
      this.data.accounts = this.data.accounts.filter((a) => a.id !== this.data.active);
      this.data.active = this.data.accounts[0]?.id || null;
      this.edit = false;
      this.save();
    } else if (what === 'mp-fill') { this.fill(); return; } else if (what === 'mp-save') {
      downloadFile(`mp2-backup-${ym(now.getFullYear(), now.getMonth() + 1)}-${String(now.getDate()).padStart(2, '0')}.json`, JSON.stringify({ mp2: 1, ...this.data }, null, 2), 'application/json');
      return;
    } else if (what === 'mp-load') { this.page.body.querySelector('#mp-file')?.click(); return; }
    this.say = '';
    this.page.paint();
  }

  /** The shown year's empty months, up to this one, get the same amount. */
  fill() {
    const box = this.page.body.querySelector('#mp-fill'), v = amountOf(box.value), a = this.account;
    if (!v) { this.tell('Enter an amount first'); box.focus(); return; }
    let n = 0;
    for (let m = 1; m <= 12; m++) { const k = ym(this.year, m); if (!(k in a.paid) && this.open(k)) { a.paid[k] = v; n++; } }
    this.save();
    this.page.paint();
    this.tell(n ? `Filled ${n} ${n === 1 ? 'month' : 'months'}` : 'No empty months left to fill this year');
  }

  /** Whether a month can have a payment: from the first month to maturity, and not in the future. */
  open(k) { const n = new Date(); return k >= this.account.start && k <= maturityOf(this.account.start) && k <= ym(n.getFullYear(), n.getMonth() + 1); }

  tell(text) { this.say = text; const el = this.page.body.querySelector('#mp-say'); if (el) el.textContent = text; }

  onChange(e) {
    const el = e.target, a = this.account, d = el.dataset;
    if (el.id === 'mp-file') { this.restore(el); return; }
    if (d.mp === 'remind' || d.mp === 'remind-day') {
      if (d.mp === 'remind') this.data.remind.on = el.checked;
      else if (/^\d{4}-\d\d-\d\d$/.test(el.value)) { this.data.remind.day = el.value.slice(5); this.data.remind.on = true; }
      this.data.remind.told = null;
      this.save();
      this.page.paint();
      return;
    }
    if (d.mp === 'cur') { this.data.cur = el.value; this.data.own = null; this.save(); this.page.paint(); this.load(); return; }
    if (d.mp === 'own') { const v = amountOf(el.value); if (v !== undefined) this.data.own = v || null; el.value = this.data.own ?? ''; } else if (!a) return;
    else if (d.mp === 'name') { a.name = el.value.trim().slice(0, 40) || 'MP2'; el.value = a.name; } else if (d.mp === 'start') { if (YM.test(el.value)) a.start = el.value; this.save(); this.page.paint(); return; } else if (d.mp === 'payout') a.payout = el.value === 'yearly' ? 'yearly' : 'stay';
    else if (d.month) {
      const v = amountOf(el.value);
      if (v === undefined) { this.tell('That isn\'t an amount: use numbers only, such as 1500'); } else { if (v) a.paid[d.month] = v; else delete a.paid[d.month]; this.tell(''); }
      el.value = this.show(a.paid[d.month]);
    } else if (d.mp === 'rate' || d.mp === 'amount') {
      const v = amountOf(el.value), y = { ...a.years[this.year] };
      if (v === undefined || (d.mp === 'rate' && v > 100)) this.tell(d.mp === 'rate' ? 'The dividend rate should be a percentage, such as 7.1' : 'That isn\'t an amount: use numbers only');
      else { if (v == null) delete y[d.mp]; else y[d.mp] = v; if (Object.keys(y).length) a.years[this.year] = y; else delete a.years[this.year]; this.tell(''); }
      el.value = d.mp === 'rate' ? a.years[this.year]?.rate ?? '' : this.show(a.years[this.year]?.amount);
    } else return;
    this.save();
    this.figures();
  }

  async restore(input) {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    let v = null;
    try { if (file.size < 2e6) v = JSON.parse(await file.text()); } catch { /* said below */ }
    const next = v?.mp2 === 1 ? cleanMp2(v) : null;
    if (!next?.accounts.length) { this.tell('That isn\'t an MP2 backup file'); return; }
    if (this.data.accounts.length && !await askConfirm(`Replace what's here with the backup (${next.accounts.map((a) => a.name).join(', ')})?`, { ok: 'Replace' })) return;
    this.data = next;
    this.edit = false;
    this.save();
    this.page.paint();
    this.tell('Backup restored');
    this.load();
  }

  // --- painting -----------------------------------------------------------------------------------
  show(v) { return v == null ? '' : new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(v); }

  paint() {
    const p = this.page, a = this.account, body = p.body, file = '<input type="file" id="mp-file" accept=".json,application/json" hidden>';
    if (!a) {
      body.innerHTML = `<div class="wa-empty"><p>Track your Pag-IBIG MP2 savings: enter what you pay in each month, and the dividend once a year.</p>
        <button type="button" class="btn-primary" data-do="mp-add">Add my MP2 account</button> <button type="button" class="btn-ghost" data-do="mp-load">Restore a backup</button><p id="mp-say" role="status" class="wa-note">${esc(this.say)}</p></div>${file}`;
      return;
    }
    const years = [Math.min(...yearsOf(a).map((r) => r.year)), Math.max(new Date().getFullYear(), ...yearsOf(a).map((r) => r.year))];
    this.year = Math.max(years[0], Math.min(years[1], this.year));
    const type = p.hidden ? 'password' : 'text', y = a.years[this.year] || {}, monthName = (m) => new Date(2023, m - 1, 1).toLocaleDateString(locale, { month: 'short' });
    const months = Array.from({ length: 12 }, (_, i) => { const k = ym(this.year, i + 1), can = this.open(k) || k in a.paid; return `<label><span>${esc(monthName(i + 1))}</span><input class="field" type="${type}" inputmode="decimal" autocomplete="off" data-month="${k}" value="${esc(this.show(a.paid[k]))}"${can ? '' : ' disabled'}></label>`; }).join('');
    body.innerHTML = `<div class="mp-accounts"><div class="wa-seg" role="group" aria-label="MP2 account" style="margin: 0">${this.data.accounts.map((x) => `<button type="button" data-do="mp-pick" data-id="${esc(x.id)}" class="${x === a ? 'on' : ''}" aria-pressed="${x === a}">${esc(x.name)}</button>`).join('')}</div>
        <button type="button" class="btn-ghost" data-do="mp-edit" aria-expanded="${this.edit}">${this.edit ? 'Done' : 'Edit account'}</button><button type="button" class="btn-ghost" data-do="mp-add">Add another</button></div>
      ${this.edit ? `<div class="mp-edit"><label><span>Name</span><input class="field" data-mp="name" maxlength="40" value="${esc(a.name)}"></label><label><span>First payment</span><input class="field" type="month" data-mp="start" min="2010-01" max="2099-12" value="${esc(a.start)}"></label>
        <label><span>Dividends</span><select class="select" data-mp="payout"><option value="stay"${a.payout === 'stay' ? ' selected' : ''}>Stay in the account (5 years)</option><option value="yearly"${a.payout === 'yearly' ? ' selected' : ''}>Paid out to me every year</option></select></label><button type="button" class="btn-ghost" data-do="mp-remove">Remove account</button></div>` : ''}
      <div class="wa-tiles" id="mp-tiles"></div>
      <div class="wa-cols"><div>
        <div class="wa-month"><button type="button" class="tb-btn icon" data-do="mp-prev" aria-label="Earlier year"${this.year <= years[0] ? ' disabled' : ''}>‹</button><button type="button" class="wa-title" data-do="pick" aria-expanded="${!!p.pick}" title="Choose a year">${this.year}</button><button type="button" class="tb-btn icon" data-do="mp-next" aria-label="Later year"${this.year >= years[1] ? ' disabled' : ''}>›</button>${p.pick ? pickerHtml({ mode: 'year', y: this.year, m: 0, from: String(years[0]), to: String(years[1]) }) : ''}</div>
        <div class="mp-months">${months}</div>
        <div class="mp-row"><span>Fill the empty months with ₱</span><input class="field" id="mp-fill" inputmode="decimal" autocomplete="off" aria-label="Amount for the empty months"><button type="button" class="btn-ghost" data-do="mp-fill">Fill</button><span id="mp-say" role="status" class="muted">${esc(this.say)}</span></div>
        <h4 style="margin-top: 16px">Dividend for ${this.year}</h4>
        <div class="mp-row"><label><span>Rate</span><input class="field" inputmode="decimal" autocomplete="off" data-mp="rate" value="${y.rate ?? ''}"><span>%</span></label><span id="mp-estimate" class="muted"></span></div>
        <div class="mp-row"><label><span>Exact amount credited ₱</span><input class="field" style="width: 130px" type="${type}" inputmode="decimal" autocomplete="off" data-mp="amount" value="${esc(this.show(y.amount))}"></label><span class="muted">Used instead of the estimate</span></div>
        <div class="mp-row"><label><input type="checkbox" data-mp="remind"${this.data.remind.on ? ' checked' : ''}><span>Remind me every year on</span></label><input class="field" style="width: 140px" type="date" data-mp="remind-day" aria-label="Day of the reminder" value="${reminderOf(this.data).next}"><span id="mp-remind" class="muted">${this.remindText()}</span></div></div>
        <div class="wa-side"><h4>Year by year</h4><div id="mp-years"></div></div></div>
      <div class="mp-row" style="margin-top: 18px"><label><span>Also show in</span><select class="select" data-mp="cur">${CURRENCIES.map(([c, n]) => `<option value="${c}"${c === this.data.cur ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
        <label><span>My own rate: 1 ${this.data.cur} = ₱</span><input class="field" inputmode="decimal" autocomplete="off" data-mp="own" placeholder="today's" value="${this.data.own ?? ''}"></label></div>
      <div class="wa-foot"><p class="wa-note">Typed in by you and kept only on this computer. An estimate uses the average monthly balance, so Pag-IBIG's own figure can differ a little: enter the exact amount once it's credited.</p>
        <button type="button" class="btn-ghost" data-do="mp-save">Save a backup</button><button type="button" class="btn-ghost" data-do="mp-load">Restore</button></div>${file}`;
    this.figures();
  }

  /** The figures alone: what is being typed keeps its place. */
  figures() {
    const p = this.page, a = this.account, q = (id) => p.body.querySelector(`#${id}`);
    if (!a || !q('mp-tiles')) return;
    p.unit = '₱';
    const rows = yearsOf(a), all = totalsOf(a), fx = this.rate, now = new Date(), end = maturityOf(a.start), [, sy, sm] = YM.exec(a.start);
    const gone = Math.max(0, Math.min(TERM, (now.getFullYear() - sy) * 12 + now.getMonth() + 1 - sm)), left = TERM - gone;
    const [ey, em] = end.split('-').map(Number), when = new Date(ey, em - 1, 1).toLocaleDateString(locale, { month: 'short', year: 'numeric' });
    const others = this.data.accounts.length > 1 ? this.data.accounts.reduce((s, x) => s + totalsOf(x).value, 0) : null;
    const foreign = (v) => (fx ? (p.hidden ? '••••' : new Intl.NumberFormat(locale, { style: 'currency', currency: this.data.cur, currencyDisplay: 'narrowSymbol' }).format(v / fx)) : '—');
    q('mp-tiles').innerHTML = p.tile('Total savings', p.usd(all.value), others == null ? (all.estimated ? 'dividends partly estimated' : '') : `${p.usd(others)} in all accounts`)
      + p.tile('You paid in', p.usd(all.paid)) + p.tile(a.payout === 'yearly' ? 'Dividends paid out' : 'Dividends earned', p.usd(all.dividends, true), all.paid > 0 ? `${fixed((all.dividends / all.paid) * 100, 1)}% of what you paid in` : '', p.tone(all.dividends))
      + p.tile(`In ${this.data.cur}`, foreign(all.value), fx ? `1 ${this.data.cur} = ₱${formatNumber(fx, fx < 5 ? 4 : 2)}${this.data.own ? ', your rate' : ''}` : 'No exchange rate yet: enter one below')
      + p.tile(left ? 'Matures' : 'Matured', when, left ? `${left} ${left === 1 ? 'month' : 'months'} to go` : 'You can withdraw or reinvest');
    const r = rows.find((x) => x.year === this.year);
    q('mp-remind').innerHTML = this.remindText();
    q('mp-estimate').textContent = r?.estimate != null ? `About ${p.usd(r.estimate)}` : 'Enter the year\'s rate for an estimate';
    q('mp-years').innerHTML = `<table class="wa-table"><thead><tr><th>Year</th><th>Paid in</th><th>Dividend</th><th>${a.payout === 'yearly' ? 'Savings' : 'Balance'}</th></tr></thead><tbody>${rows.map((x) => `<tr><td><b>${x.year}</b></td><td>${p.usd(x.paid)}</td>
      <td>${x.dividend ? `<span class="wa-gain">${p.usd(x.dividend, true)}</span>` : '<small>—</small>'}${x.dividend ? `<br><small>${[x.rate != null ? `${fixed(x.rate, 2)}%` : '', x.exact ? '' : 'estimate'].filter(Boolean).join(', ')}</small>` : ''}</td><td><b>${p.usd(x.closing)}</b></td></tr>`).join('')}</tbody></table>`;
  }
}
