// The practice account on top of "My plans" (option-plans.js): buys and sells the planned stock options with pretend
// money at the option chain's real bid and ask. Nothing is sent to an exchange. The sums are in option-practice.js.
// Kept in wickline.optionPractice; setups files and the sync carry it.

import { esc, fixed, store, uid } from './util.js';
import { locale } from './i18n.js';
import { askConfirm } from './confirm-dialog.js';
import { downloadFile } from './csv.js';
import { labelOf, unixOf } from './event-moves.js';
import { alertOf, daysTo, isCoin } from './option-plan.js';
import { isSold, kindOf, rules } from './option-kinds.js';
import { FEE, SHARES, cancel, cleanAccount, fill, inHours, mark, newAccount, pctOf, place, profitOf, record, refusal, settle, totals, trades } from './option-practice.js';

const usd = (v, d = 2) => `${v < 0 ? '−' : ''}$${Math.abs(v).toLocaleString(locale, { minimumFractionDigits: d, maximumFractionDigits: d })}`;
const gainOf = (v) => `${v > 0 ? '+' : ''}${usd(v)}`;
const pct = (v, d = 0) => (v == null ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${fixed(Math.abs(v), d)}%`);
const cls = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : '');
const when = (ms) => new Date(ms).toLocaleDateString(locale, { day: 'numeric', month: 'short' });
const day = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString(locale, { timeZone: 'UTC', day: 'numeric', month: 'short', year: '2-digit' });
const nameOf = (x) => `${labelOf(x.symbol)} ${x.strike} ${x.type === 'C' ? 'call' : 'put'}, ${day(x.expiry)}`;
/** An open position as if it were closed at the last prices, its shares too; null without one. */
const asSold = (p) => (p.mark == null ? null : { ...p, got: p.mark, endSpot: p.now, how: 'sold' });
/** The strategy, where it isn't just a bought option. */
const tagOf = (x) => (['call', 'put'].includes(kindOf(x)) ? '' : ` <span class="sc-tag">${rules(x).label}</span>`);
const many = (n) => `${n} contract${n === 1 ? '' : 's'}`;

export class OptionPractice {
  /** quote(contract), price(symbol), closes(symbol), draw(): the plans' own. tell: shows an alert, or null. notes(plan): what is known about it now, kept with the trade. arrange(list, gain): those the page is to show, in its order; byGain(): whether that is by what they made. */
  constructor({ body, quote, price, closes, draw, tell, notes, arrange = (l) => l, byGain }) {
    Object.assign(this, { body, quote, price, closes, draw, tell, notes, arrange, byGain });
    this.ticket = null; // the order being written: { side, of, contract…, q, error }
    this.errors = new Map(); // position or order id → why there is no quote
    this.seen = new Map(); // position id → when it was last quoted
    body.addEventListener('click', (e) => this.onClick(e));
    body.addEventListener('input', (e) => { if (e.target.closest('.pr-ticket')) this.sumUp(); });
    body.addEventListener('submit', (e) => { if (e.target.matches('.pr-ticket')) this.submit(e.target); if (e.target.matches('.pr-start')) this.begin(e.target); });
    body.addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.ticket) { e.stopPropagation(); this.close(); } });
  }

  get account() { return cleanAccount(store.get('optionPractice', null)); }
  /** Changes the account as it is stored now; f gives the new one, or null for no change. */
  edit(f) {
    const a = this.account, next = a && f(a);
    if (!next || next === a) return false;
    store.set('optionPractice', next);
    return true;
  }
  get busy() { const a = this.account; return !!a && a.orders.length + a.open.length > 0; }
  held() { return this.account?.open || []; }
  get waiting() { return !!this.account?.orders.length; }
  /** True while something is typed: then the page isn't drawn again. */
  get typing() { return !!this.ticket && this.ticket === this.drawn && !!this.body.querySelector('.pr-ticket'); }

  /** The chain's quote for exactly this contract. */
  async exact(c) {
    const q = await this.quote(c);
    if (q.strike !== c.strike || Math.abs(unixOf(q.expiry) - unixOf(c.expiry)) > 2 * 86400) throw new Error(`There is no ${labelOf(c.symbol)} option with exactly this strike and expiry. Edit the plan and press "Fill in from the market".`);
    return q;
  }

  /** Settles what expired, fills waiting orders and prices the open options. Called when the tab opens and in the background. */
  async update() {
    const a = this.account;
    if (this.updating || !a) return;
    this.updating = true;
    try {
      const now = Date.now() / 1000, over = a.open.filter((p) => now > unixOf(p.expiry) + 21 * 3600);
      for (const s of new Set(over.map((p) => p.symbol))) await this.price(s);
      this.edit((x) => settle(x, this.closes));
      for (const p of over) {
        const t = this.account.closed.find((x) => x.id === p.id);
        if (t) this.tell?.('Practice option expired', `${nameOf(t)}: ${gainOf(profitOf(t))} (${pct(pctOf(t))}).`, t.symbol);
      }
      if (inHours()) for (const o of this.account.orders) await this.attempt(o);
      for (const p of this.account.open) {
        if (this.seen.get(p.id) > Date.now() - 15 * 60000) continue;
        try {
          const q = await this.exact(p);
          this.errors.delete(p.id);
          this.seen.set(p.id, Date.now());
          this.edit((x) => mark(x, p.id, q));
        } catch (e) { this.errors.set(p.id, e.message); this.seen.set(p.id, Date.now()); }
        this.draw();
      }
      if (this.tell) for (const p of this.account.open) {
        const say = this.errors.has(p.id) ? null : alertOf({ ...p, premium: p.paid, bought: true }, [], p.mark, p.now);
        if (!say || say.key === p.told) continue;
        if (say.key) this.tell('Practice option', say.text, p.symbol);
        this.edit((x) => ({ ...x, open: x.open.map((y) => (y.id === p.id ? { ...y, told: say.key } : y)) }));
      }
    } finally { this.updating = false; this.draw(); }
  }

  /** Tries to fill one waiting order now. */
  async attempt(o) {
    try {
      const q = await this.exact(o);
      this.errors.delete(o.id);
      if (!this.edit((a) => fill(a, o.id, q))) return false;
      const a = this.account, t = o.side === 'sell' ? a.closed.find((x) => x.id === o.id) : null;
      if (o.side === 'buy') this.seen.set(o.id, Date.now());
      this.tell?.('Practice order', t ? `${isSold(o) ? 'Bought back' : 'Sold'} ${many(t.count)} of ${nameOf(o)} at ${usd(t.got)}: ${gainOf(profitOf(t))} (${pct(pctOf(t))}).` : `${isSold(o) ? 'Sold' : 'Bought'} ${many(o.count)} of ${nameOf(o)} at ${usd(isSold(o) ? q.bid : q.ask)}${rules(o).shares ? `, with ${SHARES * o.count} shares at ${usd(q.spot)}` : ''}.`, o.symbol);
      return true;
    } catch (e) { this.errors.set(o.id, e.message); return false; }
  }

  begin(f) {
    const a = newAccount(Number(new FormData(f).get('start')));
    if (!a) return;
    store.set('optionPractice', a);
    this.draw();
  }

  /** Opens an order for a plan (buy) or an open position (sell), with the prices of this moment. */
  async write(t) {
    this.close(false);
    this.ticket = { ...t, loading: true };
    const mine = this.ticket;
    this.draw();
    this.body.querySelector('.pr-ticket')?.scrollIntoView({ block: 'nearest' });
    let next;
    try { next = { ...t, q: await this.exact(t) }; } catch (e) { next = { ...t, error: e.message }; }
    if (this.ticket !== mine) return;
    this.ticket = next;
    this.draw();
    this.sumUp();
    this.body.querySelector('.pr-ticket [name=count]')?.focus();
  }
  close(draw = true) { this.ticket = null; this.drawn = null; if (draw) this.draw(); }

  readTicket() {
    const f = this.body.querySelector('.pr-ticket'), v = new FormData(f);
    return { count: Number(v.get('count')), limit: Number(v.get('limit')) };
  }
  sumUp() {
    const el = this.body.querySelector('.pr-sum'), a = this.account;
    if (!el || !a || !this.ticket?.q) return;
    const { count, limit } = this.readTicket(), t = this.ticket, fee = FEE * count;
    if (!(count > 0) || !(limit > 0)) { el.textContent = ''; return; }
    const sum = limit * SHARES * count, kind = kindOf(t), spot = t.q.spot || 0;
    if (t.side === 'buy' && kind !== 'call' && kind !== 'put') {
      const shares = spot * SHARES * count, need = { covered: shares - sum + fee, secured: t.strike * SHARES * count, protect: shares + sum + fee }[kind], share = (need / totals(a).total) * 100;
      el.innerHTML = `${{ covered: `Buys ${SHARES * count} shares for about ${usd(shares)} and brings ${usd(sum - fee)}`, secured: `Brings ${usd(sum - fee)} and sets ${usd(need)} aside`, protect: `Buys ${SHARES * count} shares for about ${usd(shares)} and costs ${usd(sum + fee)}` }[kind]}: <b class="${share > 50 ? 'down' : ''}">${fixed(share, 0)}% of the account</b> in one stock`;
    } else if (isSold(t)) el.textContent = `${usd(sum + fee)} at most, with a ${usd(fee)} fee${rules(t).shares ? `. The shares are sold at about ${usd(spot)}` : ', and the cash is free again'}`;
    else if (t.side === 'buy') {
      const share = ((sum + fee) / totals(a).total) * 100;
      el.innerHTML = `${usd(sum + fee)} at most, with a ${usd(fee)} fee: <b class="${share > 10 ? 'down' : ''}">${fixed(share, 0)}% of the account</b>${share > 10 ? ', more than the 10% your plans aim for' : ''}`;
    } else el.textContent = `${usd(sum - fee)} at least, after a ${usd(fee)} fee${rules(t).shares ? `. The shares are sold at about ${usd(spot)}` : ''}`;
  }

  async submit() {
    const t = this.ticket, { count, limit } = this.readTicket(), a = this.account, err = this.body.querySelector('.pr-ticket .ev-err');
    if (!t?.q || !a) return;
    const o = { id: uid(), side: t.side, of: t.of || '', symbol: t.symbol, kind: kindOf(t), type: t.type, spot: t.q.spot, strike: t.strike, expiry: t.q.expiry, count, limit, at: Date.now(), gain: t.gain, loss: t.loss, alert: t.alert, note: t.note, ...(t.side === 'buy' && { seen: this.notes?.(t) }) };
    const no = refusal(a, o);
    if (no) { err.textContent = no; return; }
    this.edit((x) => place(x, o));
    this.close();
    await this.attempt(o);
    this.draw();
  }

  async onClick(e) {
    const b = e.target.closest('[data-pr]');
    if (!b) return;
    const { pr, id } = b.dataset, a = this.account;
    if (pr === 'close') this.close();
    if (!a) return;
    if (pr === 'sell') { const p = a.open.find((x) => x.id === id); if (p) this.write({ ...p, side: 'sell', of: p.id }); }
    if (pr === 'cancel') { this.edit((x) => cancel(x, id)); this.draw(); }
    if (pr === 'save') downloadFile(`wickline-option-practice-${new Date().toLocaleDateString('sv')}.json`, JSON.stringify({ app: 'wickline-option-practice', version: 1, made: new Date().toISOString(), fee: FEE, totals: totals(a), record: record(a), account: a, plans: store.get('optionPlans', []) }, null, 1), 'application/json');
    if (pr === 'reset' && await askConfirm('Start the practice account over? Its options and trades are deleted: download the review file first if you want to keep them.', { ok: 'Start over' })) { store.set('optionPractice', null); this.close(); }
  }

  /** "Practice buy" on a plan's card. */
  buttonFor(p) {
    return isCoin(p.symbol) || !daysTo(p.expiry) || !this.account ? '' : `<button class="sc-stat link" data-pl="practice" data-id="${esc(p.id)}" title="With pretend money">Practice ${isSold(p) ? 'sell' : 'buy'}</button>`;
  }

  ticketHtml() {
    const t = this.ticket, opens = t.side === 'buy', sold = isSold(t), buy = opens !== sold, q = t.q, x = (v) => (v == null ? '—' : usd(v)), now = buy ? q?.ask : q?.bid, open = q && trades(q);
    const head = `<b class="wide">${opens ? (buy ? 'Practice buy' : 'Practice sell') : sold ? 'Practice: buy back' : 'Practice sell'}: ${esc(nameOf(t))}${tagOf(t)}</b>`;
    if (!q) return `<form class="ev-form pr-ticket">${head}<div class="ev-acts"><span class="${t.error ? 'down' : 'muted'}">${esc(t.error || 'Asking for the prices…')}</span><button class="btn-ghost" type="button" data-pr="close">Close</button></div></form>`;
    const first = now > 0 ? now : q.last;
    return `<form class="ev-form pr-ticket" autocomplete="off">${head}
      <p class="pr-line">Bid <b>${x(q.bid)}</b> · Ask <b>${x(q.ask)}</b>${q.bid > 0 && q.ask > 0 ? ` · Closing right after opening would cost <b>${fixed((1 - q.bid / q.ask) * 100, 0)}%</b>` : ''}${q.last ? ` · Last trade ${x(q.last)}` : ''}</p>
      <label>Contracts<input name="count" type="number" min="1" step="1" value="${opens ? Math.max(1, Math.floor(t.count || 1)) : t.count}"></label>
      <label title="${buy ? 'The most you pay' : 'The least you take'}, per share">Limit<input name="limit" type="number" min="0.01" step="0.01" value="${first > 0 ? first.toFixed(2) : ''}"></label>
      <p class="pr-line pr-sum" aria-live="polite"></p>
      <p class="pr-line muted">${open ? `${buy ? 'Bought at the ask if that is at or under your limit' : 'Sold at the bid if that is at or over your limit'}, otherwise it waits.` : 'US options aren\'t trading now. The order waits and is tried every 5 minutes in market hours, while Wickline is open. The price can be quite different by then.'}</p>
      <div class="ev-acts"><button class="btn-primary" type="submit">${buy ? (sold ? 'Buy back' : 'Buy') : 'Sell'} with practice money</button><button class="btn-ghost" type="button" data-pr="close">Cancel</button><span class="ev-err down" role="alert"></span></div></form>`;
  }

  html() {
    const a = this.account;
    this.drawn = this.ticket;
    if (!a) {
      const plans = store.get('optionPlans', []), start = (Array.isArray(plans) && plans.findLast?.((p) => p?.money > 0)?.money) || 4000;
      return `<section class="pl-card pr"><form class="pr-start"><div><b>Practice account</b><span class="muted">Buy and sell your planned stock options with pretend money, at real prices.</span></div><label>Start with $ <input name="start" type="number" min="100" step="any" value="${esc(start)}"></label><button class="btn-primary" type="submit">Start practising</button></form></section>`;
    }
    const s = totals(a), r = record(a), stat = (label, v, small = '', k = '', tip = '') => `<div class="st-kpi"${tip ? ` title="${esc(tip)}"` : ''}><span>${label}</span><b class="${k}">${v}</b><small>${small}</small></div>`;
    const table = (title, heads, rows) => (rows.length ? `<h4>${title}</h4><div class="pr-scroll"><table class="ev-table"><thead><tr>${heads.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((c) => `<tr>${c.map((x) => (Array.isArray(x) ? `<td class="${x[1]}">${x[0]}</td>` : `<td>${x}</td>`)).join('')}</tr>`).join('')}</tbody></table></div>` : '');
    const closed = this.arrange(a.closed, pctOf), byTime = [...closed].sort((x, y) => y.end - x.end), waits = (o) => this.errors.get(o.id) || (!inHours() ? 'The US market is closed' : `The price has to come to ${usd(o.limit)}`);
    return `<section class="pl-card pr"><div class="pl-head"><b>Practice account</b><span class="sc-tag info">Pretend money</span><span class="spacer"></span><button class="sc-stat link" data-pr="save">Download for review</button><button class="sc-stat link" data-pr="reset">Start over</button></div>
      <div class="st-kpis">${[
        stat('Account', usd(s.total, 0), `${pct(s.pct, 1)} from ${usd(a.start, 0)}`, cls(s.result), 'The cash plus what the open options, and their shares, are worth now'),
        stat('Free cash', usd(s.free, 0), [s.held ? `${usd(s.held, 0)} held for orders` : '', s.aside ? `${usd(s.aside, 0)} set aside for puts` : ''].filter(Boolean).join(', ')),
        stat(a.open.some((p) => rules(p).shares) ? 'Options and shares' : 'In options', usd(s.worth, 0), s.worth < 0 ? 'to buy them back' : `${fixed(s.total > 0 ? (s.worth / s.total) * 100 : 0, 0)}% of the account`),
        stat('Closed trades', r.n, r.n ? `${fixed(r.won, 0)}% made money` : 'none yet'),
        ...(r.n ? [stat('Average trade', pct(r.pct), r.stock == null ? '' : `the stocks: ${pct(r.stock, 1)}`, cls(r.pct), 'After fees. Under it: how much the stocks themselves moved over the same time')] : []),
      ].join('')}</div>
      ${this.ticket ? this.ticketHtml() : ''}
      <div class="pr-lists">${table('Waiting orders', ['Order', 'Contracts', 'Limit', 'Waiting because', ''], a.orders.map((o) => [`${(o.side === 'buy') !== isSold(o) ? 'Buy' : 'Sell'} ${esc(nameOf(o))}${tagOf(o)}`, o.count, usd(o.limit), esc(waits(o)), `<button class="sc-stat link" data-pr="cancel" data-id="${esc(o.id)}">Cancel</button>`]))}
      ${table('Open options', ['Option', 'Contracts', 'Opened at', 'Now', 'Result', 'Left', ''], this.arrange(a.open, (p) => (asSold(p) ? pctOf(asSold(p)) : null)).map((p) => {
        const sold = asSold(p), v = sold && profitOf(sold), err = this.errors.get(p.id);
        return [`${esc(nameOf(p))}${tagOf(p)}`, p.count, usd(p.paid), `<span title="${esc(err || 'What closing it would bring or cost, from the last prices seen')}">${p.mark == null ? '—' : usd(p.mark)}${err ? ' (old)' : ''}</span>`, sold ? [`${gainOf(v)} (${pct(pctOf(sold))})`, cls(v)] : '—', daysTo(p.expiry) ? `${daysTo(p.expiry)} days` : 'Settling', daysTo(p.expiry) ? `<button class="sc-stat link" data-pr="sell" data-id="${esc(p.id)}">${isSold(p) ? 'Buy back' : 'Sell'}</button>` : ''];
      }))}
      ${table('Closed trades', ['Option', 'Contracts', 'Held', 'Opened at', 'Closed at', 'Result', 'Stock'], (this.byGain?.() ? closed : byTime).slice(0, 50).map((t) => [`${esc(nameOf(t))}${tagOf(t)}`, t.count, `${when(t.at)} – ${when(t.end)}`, usd(t.paid), t.how === 'expired' ? (isSold(t) ? (t.got > 0 ? (t.type === 'C' ? 'Shares sold at the strike' : 'Shares bought at the strike') : 'Expired, premium kept') : `${usd(t.got)} at expiry`) : usd(t.got), [`${gainOf(profitOf(t))} (${pct(pctOf(t))})`, cls(profitOf(t))], t.spot && t.endSpot ? pct((t.endSpot / t.spot - 1) * 100, 1) : '—']))}</div>
      <p class="muted ev-foot">${a.orders.length + a.open.length + a.closed.length ? '' : 'Press "Practice buy" or "Practice sell" on a plan below to start. '}Prices are about 15 minutes late. Results include a fee of ${usd(FEE)} a contract each way, as on Binance, but none for shares. Shares go along with their option: both are closed together. Real orders can still fill worse.</p></section>`;
  }
}
