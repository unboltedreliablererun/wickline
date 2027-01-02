// The News panel's "Event log" tab: big events the reader notes down, with how far stocks and coins went after each
// (event-moves.js, from the app's own daily prices), and what the events of one kind have in common.
// Kept in wickline.events; a setups file and the sync carry it. Information only: no bot reads it.

import { apiUrl } from './env.js';
import { esc, store, uid, fixed, copyText } from './util.js';
import { locale } from './i18n.js';
import { askConfirm } from './confirm-dialog.js';
import { EventFinder } from './event-finder.js';
import { TYPES, SPANS, SYMBOLS, STARTERS, closesOf, movesAfter, typical, bigMoves, toSymbol, labelOf, cleanLog, isDate, dayOf } from './event-moves.js';

const KEEP_MS = 30 * 60000;
const VIEWS = { ...Object.fromEntries(Object.entries(SPANS).map(([k, [label]]) => [k, label])), low: 'Lowest in 1 month', high: 'Highest in 1 month' };
const pct = (v) => (v == null ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${fixed(Math.abs(v), 1)}%`);
const whole = (v) => pct(Math.round(v)).replace(/[.,]0%$/, '%');
const cls = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : 'muted');
const nice = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString(locale, { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
const option = (v, label, cur) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(label)}</option>`;
const two = (n) => String(n).padStart(2, '0');

export class EventLog {
  constructor({ body, onPick }) {
    this.body = body;
    this.onPick = onPick;
    this.extra = new Set(); // symbols only the finder watches
    this.prices = new Map(); // symbol → { t, closes } or { t, error }
    this.view = { type: '', span: 'w1' };
    this.open = null; // the event whose details are shown
    this.form = null; // the event being added or changed
    this.finder = new EventFinder(this);
    body.addEventListener('click', (e) => this.onClick(e));
    body.addEventListener('change', (e) => this.onChange(e));
    body.addEventListener('submit', (e) => { e.preventDefault(); if (e.target.matches('.ev-form')) this.saveForm(e.target); else this.addSymbol(e.target); });
    body.addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.form) { e.stopPropagation(); this.form = null; this.render(); } });
  }

  get log() { return (this.data ||= cleanLog(store.get('events', null)) || cleanLog({ items: STARTERS, symbols: SYMBOLS })); }

  save() { store.set('events', this.log); }

  show() {
    this.shown = true;
    this.data = null; // a sync may have changed it
    this.render();
    this.load();
  }

  hide() { this.shown = false; }

  /** Every symbol whose prices are needed: the columns, and those of single events. */
  get wanted() { return [...new Set([...this.log.symbols, ...this.log.items.map((e) => e.symbol).filter(Boolean)])]; }

  /** Reads the prices that are missing or old, two symbols at a time. */
  async load(more = null) {
    if (more) for (const s of more) this.extra.add(s);
    if (this.loading) { this.again = true; await this.loaded; return; }
    let done; this.loaded = new Promise((ok) => { done = ok; });
    this.loading = true;
    try {
      const list = [...new Set([...this.wanted, ...this.extra])].filter((s) => { const p = this.prices.get(s); return !p || p.t < Date.now() - (p.error ? 60000 : KEEP_MS); });
      const next = async () => {
        for (let s = list.shift(); s; s = list.shift()) {
          try {
            const r = await fetch(apiUrl(`api/yahoo/chart?symbol=${encodeURIComponent(s)}&tf=1D`)), j = await r.json();
            if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
            const closes = closesOf(j.bars || [], s);
            if (!closes.length) throw new Error('No prices');
            this.prices.set(s, { t: Date.now(), closes });
          } catch (e) { if (!this.prices.get(s)?.closes) this.prices.set(s, { t: Date.now(), error: e.message }); }
          this.render();
        }
      };
      await Promise.all([next(), next()]);
    } finally { this.loading = false; done(); }
    if (this.again) { this.again = false; await this.load(); }
  }

  moves(e, s) { const p = this.prices.get(s); return p?.closes ? movesAfter(p.closes, s, e) : null; }

  /** Opens the form, filled with what is known: { name, t, date, link, symbol }. */
  add(x = {}) {
    this.form = { id: '', name: '', type: 'other', date: dayOf(Date.now() / 1000), t: null, note: '', link: '', symbol: '', ...x };
    this.render();
    this.body.querySelector('.ev-form [name=name]')?.focus();
  }

  saveForm(f) {
    const v = Object.fromEntries(new FormData(f)), name = v.name.trim(), symbol = toSymbol(v.symbol), say = (m) => { f.querySelector('.ev-err').textContent = m; };
    if (!name) return say('Give the event a name.');
    if (!isDate(v.date)) return say('Pick the date.');
    if (v.symbol.trim() && !symbol) return say('That symbol can\'t be read. Use a ticker, such as NVDA or BTC.');
    if (v.link.trim() && !/^https?:\/\//.test(v.link.trim())) return say('The link has to start with https://');
    const at = v.time ? new Date(`${v.date}T${v.time}`) : null;
    // Changed by hand: from then on the reader's own.
    const e = { id: this.form.id || uid(), name, type: v.type, date: at ? at.toISOString().slice(0, 10) : v.date, t: at ? at.getTime() / 1000 : null, note: v.note.trim(), link: v.link.trim(), symbol };
    const i = this.log.items.findIndex((x) => x.id === e.id);
    if (i < 0) this.log.items.push(e); else this.log.items[i] = e;
    this.data = cleanLog(this.log);
    this.save();
    this.form = null;
    this.open = e.id;
    if (this.view.type && this.view.type !== e.type) this.view.type = '';
    this.render();
    this.load();
    return undefined;
  }

  addSymbol(f) {
    const s = toSymbol(f.elements.add.value);
    if (!s || this.log.symbols.includes(s) || this.log.symbols.length >= 12) return;
    this.log.symbols.push(s);
    this.save();
    this.render();
    this.load();
  }

  /** Takes events out; those the app found don't come back. */
  forget(ids) {
    const out = new Set(ids);
    this.log.gone = [...(this.log.gone || []), ...ids.filter((id) => id.startsWith('auto-'))].slice(-1000);
    this.log.items = this.log.items.filter((x) => !out.has(x.id));
    this.save();
  }

  onChange(e) {
    if (e.target.dataset.ev === 'auto') { this.finder.setOn(e.target.checked); return; }
    if (e.target.dataset.ev === 'type') { this.view.type = e.target.value; this.render(); }
  }

  async onClick(e) {
    const b = e.target.closest('[data-do]'), d = b?.dataset;
    if (!b) { const row = e.target.closest('tr[data-id]'); if (row && !e.target.closest('a')) { this.open = this.open === row.dataset.id ? null : row.dataset.id; this.render(); } return; }
    const ev = this.log.items.find((x) => x.id === d.id);
    if (d.do === 'span') { this.view.span = d.span; this.render(); }
    if (d.do === 'add') this.add();
    if (d.do === 'big') this.add({ date: d.date, symbol: d.symbol, type: 'other' });
    if (d.do === 'find') this.finder.run(true);
    if (d.do === 'cancel') { this.form = null; this.render(); }
    if (d.do === 'edit' && ev) this.add(ev);
    if (d.do === 'chart') this.onPick(`YAHOO:${d.symbol}`);
    if (d.do === 'drop' && this.log.symbols.length > 1) { this.log.symbols = this.log.symbols.filter((s) => s !== d.symbol); this.save(); this.render(); }
    if (d.do === 'copy') { if (await copyText(this.table(), b)) { b.textContent = 'Copied'; setTimeout(() => { if (b.isConnected) b.textContent = 'Copy table'; }, 1500); } }
    if (d.do === 'delete' && ev && await askConfirm(`Delete "${ev.name}" from the event log?`)) { this.forget([ev.id]); this.render(); }
  }

  get list() { return this.log.items.filter((e) => !this.view.type || e.type === this.view.type).sort((a, b) => (a.date === b.date ? (b.t || 0) - (a.t || 0) : a.date < b.date ? 1 : -1)); }

  /** Everything as text with tabs, for a spreadsheet or to send along for a review. */
  table() {
    const plain = (x) => String(x ?? '').replace(/[\t\r\n]+/g, ' '), num = (v) => (v == null ? '' : v.toFixed(2)), keys = [...Object.keys(VIEWS), 'back'];
    const rows = [['Date', 'Event', 'Type', 'Symbol', ...Object.values(VIEWS).map((x) => `${x} %`), 'Days to recover', 'Note']];
    for (const e of this.list) for (const s of this.symbolsOf(e)) { const m = this.moves(e, s); if (m) rows.push([e.date, e.name, TYPES[e.type], labelOf(s), ...keys.map((k) => (k === 'back' ? m.back ?? '' : num(m[k]))), e.note]); }
    return rows.map((r) => r.map(plain).join('\t')).join('\n');
  }

  symbolsOf(e) { return [...new Set([e.symbol, ...this.log.symbols].filter(Boolean))]; }

  details(e) {
    const rows = this.symbolsOf(e).map((s) => {
      const m = this.moves(e, s), p = this.prices.get(s);
      if (!m) return `<tr><td>${esc(labelOf(s))}</td><td colspan="7" class="muted ev-none">${p?.error ? esc(p.error) : p ? 'No price from just before it' : 'Loading…'}</td></tr>`;
      const back = m.back === 0 ? 'Didn\'t fall at first' : m.back != null ? `After ${m.back} day${m.back === 1 ? '' : 's'}` : m.d1 == null ? '—' : 'Not yet';
      return `<tr><td><button class="ev-link" data-do="chart" data-symbol="${esc(s)}" title="Open the chart">${esc(labelOf(s))}</button></td>${Object.keys(VIEWS).map((k) => `<td class="${cls(m[k])}">${pct(m[k])}</td>`).join('')}<td>${back}</td></tr>`;
    });
    const when = e.t != null ? `${new Date(e.t * 1000).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })}, your time. Moves count from the last close before it.` : 'Moves count from the last close before this date.';
    return `<tr class="ev-open"><td colspan="${this.log.symbols.length + 2}">
      <div class="muted">${esc(when)}</div>${e.note ? `<p>${esc(e.note)}</p>` : ''}
      <table class="ev-table"><thead><tr><th></th>${Object.values(VIEWS).map((x) => `<th>${x}</th>`).join('')}<th>Recovered</th></tr></thead><tbody>${rows.join('')}</tbody></table>
      <div class="ev-acts">${e.link ? `<a href="${esc(e.link)}" target="_blank" rel="noopener noreferrer">Open the article</a>` : ''}<button class="sc-stat link" data-do="edit" data-id="${esc(e.id)}">Edit</button><button class="sc-stat link" data-do="delete" data-id="${esc(e.id)}">Delete</button></div></td></tr>`;
  }

  formHtml() {
    const f = this.form, at = f.t != null ? new Date(f.t * 1000) : null;
    const date = at ? `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}` : f.date, q = `${f.symbol ? labelOf(f.symbol) : 'markets'} news ${nice(f.date)}`;
    return `<form class="ev-form" autocomplete="off">
      <label class="wide">What happened<input name="name" maxlength="200" value="${esc(f.name)}" placeholder="Example: US declares war"></label>
      <label>Type<select class="select" name="type">${Object.entries(TYPES).map(([k, label]) => option(k, label, f.type)).join('')}</select></label>
      <label>Date<input type="date" name="date" value="${esc(date)}"></label>
      <label title="In your own time zone. It matters when the news came after the market had closed.">Time, if known<input type="time" name="time" value="${at ? `${two(at.getHours())}:${two(at.getMinutes())}` : ''}"></label>
      <label title="Measured for this event besides the columns">Its own stock or coin<input name="symbol" maxlength="20" value="${esc(f.symbol ? labelOf(f.symbol) === f.symbol.replace(/-USD$/, '') ? labelOf(f.symbol) : f.symbol : '')}" placeholder="Optional: NVDA"></label>
      <label class="wide">Link<input name="link" maxlength="1000" value="${esc(f.link)}" placeholder="Optional"></label>
      <label class="wide">Note<input name="note" maxlength="2000" value="${esc(f.note)}" placeholder="Optional: what you want to remember"></label>
      <div class="ev-acts"><button class="btn-primary" type="submit">${f.id ? 'Save' : 'Add to the log'}</button><button class="btn-ghost" type="button" data-do="cancel">Cancel</button>
        ${f.name ? '' : `<a href="https://www.google.com/search?q=${encodeURIComponent(q)}" target="_blank" rel="noopener noreferrer">Look up that day's news</a>`}<span class="ev-err down" role="alert"></span></div></form>`;
  }

  render() {
    if (!this.shown) return;
    const wrap = this.body.querySelector('.ev-wrap'), scroll = wrap?.scrollTop || 0, typing = this.body.querySelector('.ev-form');
    // Prices that come in while something is being typed: wait with drawing until the form is closed.
    if (typing && this.form && this.form === this.drawn) return;
    this.drawn = this.form;
    const { symbols } = this.log, { type, span } = this.view, list = this.list;
    const cells = list.map((e) => symbols.map((s) => this.moves(e, s)?.[span] ?? null));
    const sum = symbols.map((_, i) => typical(cells.map((r) => r[i])));
    const wait = this.wanted.filter((s) => !this.prices.has(s)).length, failed = this.wanted.filter((s) => this.prices.get(s)?.error);
    const big = bigMoves(new Map([...this.prices].filter(([, p]) => p.closes).map(([s, p]) => [s, p.closes])), this.log.items);
    const sumRow = (label, cell, title) => `<tr class="ev-sum" title="${esc(title)}"><td></td><td>${label}</td>${sum.map((x) => `<td>${x ? cell(x) : '—'}</td>`).join('')}</tr>`;
    this.body.innerHTML = `
      <div class="nw-tools">
        <button class="btn-primary ev-add" data-do="add">Add event</button>
        <button class="btn-ghost ev-add" data-do="find"${this.finder.busy ? ' disabled' : ''} title="Looks through the past year: days with big moves and the headlines of those days, and big war, trade and central bank news">${this.finder.busy ? esc(this.finder.says) : 'Find events'}</button>
        <label class="nw-check" title="Looks for new events every 30 minutes while the app is open, and for what it missed while it was closed"><input type="checkbox" data-ev="auto"${this.finder.on ? ' checked' : ''}> By itself</label>
        <select class="select" data-ev="type" aria-label="Type of event">${option('', 'All types', type)}${Object.entries(TYPES).map(([k, label]) => option(k, label, type)).join('')}</select>
        <div class="nw-seg" role="tablist">${Object.entries(VIEWS).map(([k, label]) => `<button data-do="span" data-span="${k}" class="${k === span ? 'on' : ''}">${label}</button>`).join('')}</div>
        <form class="ev-sym"><input name="add" maxlength="20" placeholder="Add stock or coin" aria-label="Add a stock or coin to the table"></form>
        <span class="spacer"></span>
        <span class="muted">${this.finder.trouble ? `${esc(this.finder.trouble)} · ` : ''}${wait ? 'Loading prices…' : failed.length ? `No prices for ${esc(failed.map(labelOf).join(', '))}` : ''}</span>
        <button class="sc-stat link" data-do="copy" title="Everything shown, for a spreadsheet or a review">Copy table</button>
      </div>
      ${this.form ? this.formHtml() : ''}
      <div class="ev-wrap" tabindex="-1">
        ${big.length ? `<div class="ev-big"><b>Big moves without an event</b> <span class="muted">Click one to note what happened.</span>${big.slice(0, 10).map((x) => `<button data-do="big" data-date="${x.d}" data-symbol="${esc(x.moves[0].s)}" title="${esc(x.moves.map((m) => `${labelOf(m.s)} ${pct(m.pct)}`).join(', '))}">${esc(nice(x.d))} · ${esc(labelOf(x.moves[0].s))} <b class="${cls(x.moves[0].pct)}">${pct(x.moves[0].pct)}</b>${x.moves.length > 1 ? ` +${x.moves.length - 1}` : ''}</button>`).join('')}</div>` : ''}
        <table class="ev-table"><thead><tr><th>Date</th><th>Event</th>${symbols.map((s) => `<th>${esc(labelOf(s))}<button data-do="drop" data-symbol="${esc(s)}" title="Take ${esc(labelOf(s))} out of the table" aria-label="Take ${esc(labelOf(s))} out of the table">×</button></th>`).join('')}</tr></thead><tbody>
          ${list.length > 1 ? sumRow('Middle result', (x) => `<b class="${cls(x.mid)}">${pct(x.mid)}</b>`, 'Half of these events did better, half did worse')
            + sumRow('Times it rose', (x) => `${x.up} of ${x.n}`, 'Events with a price for this symbol') + sumRow('Worst to best', (x) => `${whole(x.min)} to ${whole(x.max)}`, 'The full range') : ''}
          ${list.map((e, i) => `<tr data-id="${esc(e.id)}" class="${e.id === this.open ? 'on' : ''}"><td>${esc(nice(e.date))}</td><td><button class="ev-link">${esc(e.name)}</button><span class="sc-tag info">${esc(TYPES[e.type])}</span>${e.auto ? '<span class="sc-tag" title="Added by the app from headlines: it can be the wrong story. Edit it to make it yours, or delete it.">Found by app</span>' : ''}${e.symbol && !symbols.includes(e.symbol) ? `<span class="sc-tag">${esc(labelOf(e.symbol))} ${pct(this.moves(e, e.symbol)?.[span])}</span>` : ''}</td>${cells[i].map((v) => `<td class="${cls(v)}">${pct(v)}</td>`).join('')}</tr>${e.id === this.open ? this.details(e) : ''}`).join('')}
          ${list.length ? '' : `<tr><td colspan="${symbols.length + 2}" class="muted">No events of this type yet.</td></tr>`}
        </tbody></table>
        <p class="muted ev-foot">Other things happen in the same weeks, so a move isn't always the event's doing. With only a few events of a kind, the middle result says little. The events the app added itself are matches between a date and the headlines of that day, so they can name the wrong cause.</p>
      </div>`;
    this.body.querySelector('.ev-wrap').scrollTop = scroll;
  }
}
