// "My plans" in the Options panel: options the reader thinks of buying, or has bought elsewhere, typed in once. Shows
// what each costs and needs, the signs to wait for, and tells when they are there or a bought one passes its gain or
// loss (option-plan.js). It never places an order. Kept in wickline.optionPlans; setups files and the sync carry it.

import { apiUrl, dataMode } from './env.js';
import { esc, store, uid, fixed } from './util.js';
import { locale } from './i18n.js';
import { later } from './background-timer.js';
import { askConfirm } from './confirm-dialog.js';
import { closesOf, labelOf, toSymbol, unixOf } from './event-moves.js';
import { PlanChart } from './plan-chart.js';
import { OptionPractice } from './option-practice-panel.js';
import { PlanContext, ago, readings, reportOf, reportSoon } from './option-context.js';
import { alertOf, cleanPlan, cleanPlans, daysTo, isCoin, lowOf, pastMoves, signs, sizeOf, sums, versusFor, volatilityOf } from './option-plan.js';

const KEEP_MS = 15 * 60000, EVERY_MS = 20 * 60000, ORDER_MS = 5 * 60000;
const pct = (v, d = 0) => (v == null ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${fixed(Math.abs(v), d)}%`);
const cls = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : '');
const money = (v, d = 2) => (v == null ? '—' : `$${v.toLocaleString(locale, { minimumFractionDigits: v >= 1000 ? 0 : d, maximumFractionDigits: v >= 1000 ? 0 : d })}`);
const day = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString(locale, { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });

export class OptionPlans {
  /** tell(title, text, symbol): shows an alert; null in a popped-out chart, which doesn't alert. */
  constructor({ body, onPick, tell, symbol }) {
    Object.assign(this, { body, onPick, tell, symbol });
    this.prices = new Map(); // Yahoo symbol → { t, closes } or { t, error }
    this.quotes = new Map(); // plan id → { t, mid, ask, iv, strike, expiry } or { t, error }
    this.form = null;
    this.openId = null;
    this.chart = new PlanChart();
    this.practice = new OptionPractice({ body, tell, quote: (c) => this.quote(c), price: (s) => this.price(s), closes: (s) => this.prices.get(s)?.closes, draw: () => this.render(), notes: (p) => this.context.seen(p, this.ivOf(p), isCoin(p.symbol), this.facts(p).list) });
    this.context = new PlanContext({ price: (s) => this.price(s), closes: (s) => this.prices.get(s)?.closes, draw: () => this.render() });
    body.addEventListener('click', (e) => this.onClick(e));
    body.addEventListener('submit', (e) => { e.preventDefault(); if (e.target.matches('.pl-form')) this.saveForm(e.target); });
    body.addEventListener('change', (e) => { if (e.target.matches('[data-alert]')) this.change(e.target.dataset.alert, { alert: e.target.checked, told: '' }); });
    body.addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.form) { e.stopPropagation(); this.form = null; this.render(); } });
    if (tell) later(() => this.tick(), 70000);
  }

  get list() { return (this.data ||= cleanPlans(store.get('optionPlans', [])) || []); }
  save() { store.set('optionPlans', this.list); }
  show() { this.shown = true; this.data = null; this.render(); this.load(); }
  hide() { this.shown = false; }

  change(id, v) {
    this.data = this.list.map((p) => (p.id === id ? { ...p, ...v } : p));
    this.save();
    this.render();
  }

  async price(s) {
    const have = this.prices.get(s);
    if (have && have.t > Date.now() - (have.error ? 60000 : KEEP_MS)) return;
    try {
      const r = await fetch(apiUrl(`api/yahoo/chart?symbol=${encodeURIComponent(s)}&tf=1D`)), j = await r.json();
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      const bars = (j.bars || []).filter((b) => b.close > 0), closes = closesOf(bars, s);
      if (!closes.length) throw new Error('No prices');
      this.prices.set(s, { t: Date.now(), closes, now: bars.at(-1).close });
    } catch (e) { this.prices.set(s, have?.closes ? { ...have, t: Date.now() - KEEP_MS + 60000 } : { t: Date.now(), error: e.message }); }
  }

  /** The contract of the option chain nearest to an expiry and strike. */
  async quote({ symbol, type, strike, expiry }) {
    const full = isCoin(symbol) ? `BINANCE:${symbol.replace('-USD', 'USDT')}` : `YAHOO:${symbol}`;
    const ask = async (e) => { const r = await fetch(apiUrl(`api/options?${new URLSearchParams({ symbol: full, ...(e != null && { expiry: String(e) }) })}`)), j = await r.json(); if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`); if (j.none) throw new Error(j.none); return j; };
    let j = await ask(null);
    const want = unixOf(expiry), near = [...j.expiries].sort((a, b) => Math.abs(a.t - want) - Math.abs(b.t - want))[0];
    if (near && near.t !== j.expiry) j = await ask(near.t);
    const side = type === 'P' ? 'put' : 'call', rows = j.rows.filter((r) => r[side]), spot = j.underlying?.price, target = strike > 0 ? strike : spot;
    const row = rows.sort((a, b) => Math.abs(a.strike - target) - Math.abs(b.strike - target))[0], c = row?.[side];
    if (!c) throw new Error('No such contract');
    // bid: 0 when it is quoted but nobody buys; null when there are no quotes at all.
    return { t: Date.now(), bid: c.bid || (c.ask > 0 ? 0 : null), last: c.last || null, state: j.underlying?.marketState ?? null, strike: row.strike, expiry: new Date(j.expiry * 1000).toISOString().slice(0, 10), ask: c.ask || null, guess: c.ask || c.mark || c.mid || c.last || null, mid: c.mid || c.mark || c.last || null, iv: c.iv ?? null, quoted: c.ask > 0 && c.bid > 0, spot };
  }

  async load() {
    if (this.loading) { this.more = true; return; } // a plan opened meanwhile gets its turn
    if ((await dataMode()) !== 'server' || this.loading) return;
    this.loading = true;
    try {
      for (const s of new Set(this.list.flatMap((p) => [p.symbol, p.versus]))) { await this.price(s); this.render(); }
      for (const p of this.list) if (!isCoin(p.symbol) && daysTo(p.expiry) > 0) { await this.context.readFacts(p.symbol); this.render(); }
      for (const p of this.list.filter((x) => (x.bought || x.id === this.openId) && daysTo(x.expiry) > 0)) {
        if (this.quotes.get(p.id)?.t > Date.now() - KEEP_MS) continue;
        try {
          const q = await this.quote(p);
          this.quotes.set(p.id, q.strike === p.strike && Math.abs(unixOf(q.expiry) - unixOf(p.expiry)) <= 2 * 86400 ? q : { t: Date.now(), error: 'Not in the option chain' });
        } catch (e) { this.quotes.set(p.id, { t: Date.now(), error: e.message }); }
        this.render();
      }
      const open = this.list.find((x) => x.id === this.openId);
      if (open && this.shown) await this.context.want(open, isCoin(open.symbol));
      await this.practice.update();
    } finally { this.loading = false; }
    if (this.more) { this.more = false; await this.load(); }
  }

  /** The option's volatility: the chain's now, else what fits the premium typed. */
  ivOf(p) { return this.quotes.get(p.id)?.iv ?? sums(p, this.prices.get(p.symbol)?.now).iv; }

  facts(p) {
    const own = this.prices.get(p.symbol), price = own?.now ?? null;
    return { own, price, list: own?.closes && p.type === 'C' ? signs(p, own.closes) : [], value: this.quotes.get(p.id)?.mid ?? null };
  }

  /** In the background: prices again, and what the alerts have to say, once each time it becomes true. */
  async tick() {
    if (!this.shown) this.data = null; // a sync may have changed it
    if (this.practice.busy || this.list.some((p) => p.alert && daysTo(p.expiry) > 0)) {
      await this.load();
      for (const p of this.list.filter((x) => daysTo(x.expiry) > 0)) {
        const { list, value, own } = this.facts(p), say = own?.closes ? alertOf(p, list, value) : null;
        const soon = reportSoon(p, this.context.factsOf(p.symbol)?.facts);
        if (soon) { this.tell('Earnings report soon', soon.text, p.symbol); this.change(p.id, { report: soon.day }); }
        if (!say || say.key === p.told) continue;
        if (say.key) this.tell(say.key === 'signs' ? 'Option plan' : 'Your option', say.text, p.symbol);
        this.change(p.id, { told: say.key });
      }
    }
    later(() => this.tick(), this.practice.waiting ? ORDER_MS : EVERY_MS);
  }

  add() {
    const s = toSymbol((this.symbol() || '').replace(/^YAHOO:/, '').replace(/^[A-Z]+:(?=.*USDT$)/, '')), half = new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10);
    this.form = { id: '', symbol: s, type: 'C', strike: '', expiry: half, premium: '', count: 1, money: this.list.at(-1)?.money || '', low: '', versus: '', bought: false, alert: true, gain: 100, loss: 50, note: '' };
    this.render();
    this.body.querySelector('.pl-form [name=symbol]')?.focus();
  }

  read(f) {
    const v = Object.fromEntries(new FormData(f));
    return { ...v, symbol: toSymbol(v.symbol), bought: v.bought === 'on', alert: v.alert === 'on' };
  }

  async fill(f, button) {
    const v = this.read(f), say = (m) => { f.querySelector('.ev-err').textContent = m; }, put = (k, x) => { if (x != null) f.elements[k].value = x; };
    if (!v.symbol) return say('Type a stock or coin first.');
    say('');
    button.disabled = true;
    button.textContent = 'Asking…';
    try {
      const q = await this.quote({ symbol: v.symbol, type: v.type, strike: Number(v.strike), expiry: v.expiry });
      if (!f.isConnected) return undefined;
      put('strike', q.strike); put('expiry', q.expiry); put('premium', q.guess?.toFixed(2)); f.elements.iv.value = q.iv ?? '';
      await this.price(v.symbol);
      const c = this.prices.get(v.symbol)?.closes;
      if (c && !v.low) put('low', lowOf(c)?.toFixed(2));
      if (!v.versus) put('versus', labelOf(versusFor(v.symbol)));
      say(q.quoted ? '' : 'The market is closed or quotes are missing: this is the last trade, which can be old.');
    } catch (e) { say(e.message); } finally { button.disabled = false; button.textContent = 'Fill in from the market'; }
    return undefined;
  }

  saveForm(f) {
    const v = this.read(f), say = (m) => { f.querySelector('.ev-err').textContent = m; }, old = this.list.find((p) => p.id === this.form.id);
    if (!v.symbol) return say('That stock or coin can\'t be read. Use a ticker, such as NVDA or BTC.');
    if (!(Number(v.strike) > 0) || !(Number(v.premium) > 0)) return say('Enter the strike and the premium.');
    // The volatility that fits the premium typed, at the price now; a bought one keeps what it had.
    const spot = this.prices.get(v.symbol)?.now, fit = spot && !(v.bought && v.iv) ? volatilityOf({ type: v.type, strike: Number(v.strike), price: spot, days: daysTo(v.expiry), premium: Number(v.premium) }) : null;
    const p = cleanPlan({ ...v, id: this.form.id || uid(), iv: fit ?? (v.iv || null), told: '', report: old?.report || '' });
    if (!p) return say('Pick the expiry date.');
    if (daysTo(p.expiry) <= 0) return say('That expiry has passed.');
    this.data = old ? this.list.map((x) => (x.id === p.id ? p : x)) : [...this.list, p];
    this.quotes.delete(p.id);
    this.save();
    this.form = null;
    this.openId = p.id;
    this.render();
    this.load();
    return undefined;
  }

  async onClick(e) {
    const b = e.target.closest('[data-pl]');
    if (!b) return;
    const { pl, id } = b.dataset, p = this.list.find((x) => x.id === id);
    if (pl === 'add') this.add();
    if (pl === 'cancel') { this.form = null; this.render(); }
    if (pl === 'fill') this.fill(b.closest('form'), b);
    if (pl === 'open') { this.openId = this.openId === id ? null : id; this.render(); this.load(); }
    if (pl === 'edit' && p) { this.form = { ...p }; this.render(); }
    if (pl === 'chart' && p) this.onPick(isCoin(p.symbol) ? `BINANCE:${p.symbol.replace('-USD', 'USDT')}` : `YAHOO:${p.symbol}`);
    if (pl === 'bought' && p) { this.form = { ...p, bought: true }; this.render(); }
    if (pl === 'practice' && p) { this.practice.write({ ...p, side: 'buy' }); this.context.want(p, false); }
    if (pl === 'delete' && p && await askConfirm(`Delete the ${labelOf(p.symbol)} ${p.strike} plan?`)) { this.data = this.list.filter((x) => x.id !== id); this.save(); this.render(); }
  }

  formHtml() {
    const f = this.form, field = (name, label, attrs = '', tip = '') => `<label${tip ? ` title="${esc(tip)}"` : ''}>${label}<input name="${name}" value="${esc(name === 'symbol' || name === 'versus' ? (f[name] ? f[name].replace(/-USD$/, '') : '') : f[name] || '')}" ${attrs}></label>`, n = 'type="number" step="any" min="0"';
    return `<form class="ev-form pl-form" autocomplete="off">
      ${field('symbol', 'Stock or coin', 'maxlength="20" placeholder="NVDA"')}
      <label>Type<select class="select" name="type"><option value="C"${f.type !== 'P' ? ' selected' : ''}>Call: it rises</option><option value="P"${f.type === 'P' ? ' selected' : ''}>Put: it falls</option></select></label>
      ${field('strike', 'Strike', n)}<label>Expiry<input type="date" name="expiry" value="${esc(f.expiry)}"></label>
      ${field('premium', 'Premium', n, 'Per share (or per coin), as it is quoted. A stock contract costs 100 times this.')}${field('count', 'Contracts', n, 'A stock contract is 100 shares; for a coin, one is one coin')}
      ${field('money', 'Money for trading ($)', n, 'All the money you trade with, to see how much of it this option takes')}${field('low', 'Low that has to hold', n, 'Filled in with the lowest close of the last 60 sessions')}
      ${field('versus', 'Compare with', 'maxlength="20" placeholder="SMH for chips"', 'A fund or stock of the same industry')}${field('gain', 'Tell me at a gain of %', n, 'Once you have bought it')}${field('loss', 'Tell me at a loss of %', n, 'Once you have bought it')}
      <label class="wide">Note<input name="note" maxlength="1000" value="${esc(f.note)}" placeholder="Optional: why you want it"></label><input type="hidden" name="iv" value="${f.iv ?? ''}">
      <div class="ev-acts"><button class="btn-primary" type="submit">${f.id ? 'Save' : 'Add plan'}</button><button class="btn-ghost" type="button" data-pl="fill">Fill in from the market</button><button class="btn-ghost" type="button" data-pl="cancel">Cancel</button>
        <span class="pl-check"><input id="pl-b" type="checkbox" name="bought"${f.bought ? ' checked' : ''}><label for="pl-b">I have bought it</label></span><span class="pl-check"><input id="pl-a" type="checkbox" name="alert"${f.alert ? ' checked' : ''}><label for="pl-a">Alert me</label></span><span class="ev-err down" role="alert"></span></div></form>`;
  }

  card(p) {
    const { own, price, list, value } = this.facts(p), s = sums(p, price), left = daysTo(p.expiry), q = this.quotes.get(p.id), met = list.filter((x) => x.ok).length, open = this.openId === p.id;
    const stat = (label, v, small = '', k = '', tip = '') => `<div class="st-kpi"${tip ? ` title="${esc(tip)}"` : ''}><span>${label}</span><b class="${k}">${v}</b><small>${small}</small></div>`;
    const gain = p.bought && value > 0 ? (value / p.premium - 1) * 100 : null, unit = isCoin(p.symbol) ? 'coin' : 'share';
    const head = `<div class="pl-head"><button class="ev-link" data-pl="open" data-id="${esc(p.id)}" aria-expanded="${open}"><b>${esc(labelOf(p.symbol))}</b> ${money(p.strike)} ${p.type === 'C' ? 'call' : 'put'}, ${esc(day(p.expiry))}</button>
      <span class="sc-tag ${p.bought ? 'up' : 'info'}">${p.bought ? 'Bought' : left ? 'Waiting' : 'Expired'}</span>${list.length && !p.bought ? `<span class="sc-tag ${met === list.length ? 'up' : ''}">${met} of ${list.length} signs</span>` : ''}${this.reportTag(p)}<span class="spacer"></span>
      <label class="nw-check" title="${p.bought ? 'When it passes your gain or loss' : p.type === 'C' ? 'When all the signs are there' : 'A put has no signs: this alert works once you have bought it'}"><input type="checkbox" data-alert="${esc(p.id)}"${p.alert ? ' checked' : ''}> Alert me</label>
      <button class="sc-stat link" data-pl="chart" data-id="${esc(p.id)}">Chart</button>${this.practice.buttonFor(p)}${p.bought ? '' : `<button class="sc-stat link" data-pl="bought" data-id="${esc(p.id)}">I bought it</button>`}<button class="sc-stat link" data-pl="edit" data-id="${esc(p.id)}">Edit</button><button class="sc-stat link" data-pl="delete" data-id="${esc(p.id)}">Delete</button></div>`;
    const stats = `<div class="st-kpis">${[
      stat('Price now', money(price), own?.error ? esc(own.error) : own ? '' : 'Loading…'),
      stat('Cost', money(s.cost), s.share == null ? 'the most you can lose' : `${fixed(s.share, 0)}% of your money`, s.share > 10 ? 'down' : '', 'The most you can lose: all of it, if the price isn\'t past the strike at expiry'),
      stat('Break-even', money(s.even), s.need == null ? '' : `${pct(s.need, 1)} from now`, '', `At expiry: strike ${p.type === 'C' ? 'plus' : 'minus'} premium`),
      stat('Time left', `${left} day${left === 1 ? '' : 's'}`, ''),
      stat('Market\'s chance', s.chance == null ? '—' : `${fixed(s.chance, 0)}%`, 'of ending past break-even', '', 'What the option\'s own price says, an estimate'),
      ...(p.bought ? [stat('Worth now', value ? money(value * sizeOf(p.symbol) * p.count) : '—', gain == null ? esc(q?.error || 'Loading…') : pct(gain), cls(gain), `${value ? money(value) : '—'} a ${unit}, paid ${money(p.premium)}`)] : []),
    ].join('')}</div>`;
    return `<section class="pl-card">${head}${stats}${open ? this.details(p, { own, price, list, s, value }) : ''}</section>`;
  }

  reportTag(p) {
    const r = reportOf(this.context.factsOf(p.symbol)?.facts, p.expiry);
    return r?.inside && r.days <= 21 && daysTo(p.expiry) ? `<span class="sc-tag info" title="Its next earnings report, before this option expires">Report ${r.days ? `in ${r.days} day${r.days === 1 ? '' : 's'}` : 'today'}</span>` : '';
  }

  /** What else there is to know; none of it counts as a sign. */
  contextHtml(p) {
    const coin = isCoin(p.symbol), x = this.context, rows = readings(p, x.parts(p, this.ivOf(p), coin)), news = x.news(p.symbol), events = x.events(p.symbol), now = Date.now() / 1000, reading = !coin && !x.factsOf(p.symbol);
    const link = (u, t) => (/^https?:\/\//.test(u) ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(t)}</a>` : esc(t));
    return `<div class="pl-know"><h4>Good to know <small>not counted as signs</small></h4>
      <dl>${rows.map((r) => `<div${r.tip ? ` title="${esc(r.tip)}"` : ''}><dt>${esc(r.label)}</dt><dd class="${r.tone === 'good' ? 'up' : r.tone === 'bad' ? 'down' : ''}"><span>${esc(r.say)}</span></dd></div>`).join('')}${reading ? '<div><dt>Company</dt><dd class="muted">Reading its figures…</dd></div>' : ''}</dl>
      <h4>News of the last 30 days</h4>${news == null ? '<p class="muted">Looking for news…</p>' : news.length ? `<ul class="pl-news">${news.map((n) => `<li><span class="sc-tag info">${esc(n.label)}</span> ${link(n.link, n.title)} <small>${esc(n.source)}, ${ago(n.t, now)}${n.outlets > 1 ? `, ${n.outlets} outlets` : ''}</small></li>`).join('')}</ul>` : '<p class="muted">Nothing big found. A story can be missed.</p>'}
      ${events.length ? `<h4>From your event log</h4><ul class="pl-news">${events.map((e) => `<li>${esc(e.name)} <small>${esc(day(e.date))}</small></li>`).join('')}</ul>` : ''}</div>`;
  }

  details(p, { own, price, list, s, value }) {
    if (!own?.closes || s.need == null) return '<div class="pl-more muted">Loading prices…</div>';
    const past = s.days ? pastMoves(own.closes, s.need, s.days) : null, way = s.need >= 0 ? 'rose' : 'fell', rate = (x) => (x.hit == null ? '—' : `${fixed(x.hit, 0)}%`);
    return `<div class="pl-more">
      ${list.length ? `<div><h4>Signs to wait for</h4><ul class="pl-signs">${list.map((x) => `<li class="${x.ok ? 'up' : x.ok === false ? 'down' : 'muted'}"><b>${x.ok ? '✓' : x.ok === false ? '✗' : '?'}</b> <span>${esc(x.label)}</span> <small>${esc(x.say)}</small></li>`).join('')}</ul></div>` : ''}
      ${this.contextHtml(p)}
      ${this.chart.html(p, price, s.days, (p.bought && value > 0 && volatilityOf({ type: p.type, strike: p.strike, price, days: s.days, premium: value })) || s.iv || 0.5)}
      <div><h4>Has it moved that much before?</h4>${past?.all.n ? `<p>Over any ${s.days} days, ${esc(labelOf(p.symbol))} ${way} ${fixed(Math.abs(s.need), 0)}% or more <b>${rate(past.all)}</b> of the time${past.low.n >= 60 ? `, and <b>${rate(past.low)}</b> from days when it was 30% or more under its high` : ''}.</p><p class="muted">From ${esc(own.closes[0].d.slice(0, 4))} on. These periods overlap, so a few big moves count many times, and the past can be better than what comes.</p>` : '<p class="muted">Not enough history for that.</p>'}${p.note ? `<p>${esc(p.note)}</p>` : ''}</div></div>`;
  }

  render() {
    if (!this.shown) return;
    if (this.form && this.form === this.drawn && this.body.querySelector('.pl-form')) return; // not while something is typed
    if (this.practice.typing) return;
    this.drawn = this.form;
    const scroll = this.body.querySelector('.pl-list')?.scrollTop || 0;
    this.body.innerHTML = `<div class="nw-tools"><button class="btn-primary ev-add" data-pl="add">New plan</button><span class="muted">Options you think of buying, or have bought. Wickline never buys or sells with real money.</span></div>
      ${this.form ? this.formHtml() : ''}<div class="pl-list">${this.practice.html()}${this.list.length ? [...this.list].sort((a, b) => b.bought - a.bought || (a.expiry < b.expiry ? -1 : 1)).map((p) => this.card(p)).join('') : this.form ? '' : '<div class="st-empty"><b>No plans yet</b><span>Add one with its strike, expiry and premium to see what it needs to make money, and the signs to wait for.</span></div>'}
      ${this.list.length ? '<p class="muted ev-foot">The signs come from tests on past prices that had few cases, so all of them together still isn\'t a promise. The chart assumes that the option\'s volatility stays as it is. After a big fall it often drops, and then you have less than it shows.</p>' : ''}</div>`;
    this.body.querySelector('.pl-list').scrollTop = scroll;
    this.chart.mount(this.body.querySelector('.pl-chart'));
  }
}
