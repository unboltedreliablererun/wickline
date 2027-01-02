// The chart over the bot's closed trades (bot.js): its profit over time, green above the start and red below it, with
// each day's gain or loss as a bar underneath. Pointing at it, or the arrow keys, reads out that moment and its day;
// a click picks the day. The first half has no browser-only calls: node runs it in the unit test.

import { addedTo } from './bot-engine.js';
import { esc, formatNumber } from './util.js';
import { locale } from './i18n.js';
import { roundSteps } from './plan-chart.js';

const DAY = 86400000, GAP = 3 * 3600000; // the bot notes its balance every quarter of an hour: longer without one, and it was off
const signed = (v, d = 2) => `${v < 0 ? '−' : v > 0 ? '+' : ''}${formatNumber(Math.abs(v), d)}`;
const cls = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : '');
export const RANGES = Object.freeze({ 7: '7 days', 30: '30 days', all: 'All' });

/** A moment's day on this computer's calendar: "2027-01-02". */
export const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const startOf = (key) => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d).getTime(); };

/** [{ t, balance, profit, pct }] in time order; money that was added is no profit. equity: the balance of now. */
export function curveOf(state, equity, now = Date.now()) {
  const start = state.config.balance, out = [];
  for (const [t, v] of [...state.points, [now, equity]]) {
    if (!Number.isFinite(t) || !Number.isFinite(v) || (out.length && t < out.at(-1).t)) continue;
    const put = addedTo(state, t), profit = v - put - start;
    out.push({ t, balance: v, profit, pct: (profit / (start + put)) * 100 });
  }
  return out;
}

/** Each day with a balance: [{ key, from, to, change (USDT), pct (of the day's first balance), trades: closed that day }]. */
export function daysOf(curve, trades) {
  const days = new Map(), closed = new Map();
  for (const x of trades) { const k = dayKey(x.t1); if (!closed.has(k)) closed.set(k, []); closed.get(k).push(x); }
  let before = curve[0];
  for (const p of curve) {
    const key = dayKey(p.t);
    let d = days.get(key);
    if (!d) { if (days.size) before = [...days.values()].at(-1).last; d = { key, from: startOf(key), to: startOf(dayKey(startOf(key) + 1.5 * DAY)), first: before, trades: closed.get(key) || [] }; days.set(key, d); }
    d.last = p;
  }
  return [...days.values()].map(({ first, last, ...d }) => ({ ...d, change: last.profit - first.profit, pct: ((last.profit - first.profit) / (last.balance - (last.profit - first.profit) || 1)) * 100 }));
}

/** The curve from `from` on, at most one lowest and one highest point for each of n steps, so that a long run draws fast. */
export function thin(curve, n) {
  if (curve.length <= n * 2) return curve;
  const a = curve[0].t, w = (curve.at(-1).t - a) / n || 1, out = [];
  let k = -1, lo, hi;
  const put = () => { if (lo) out.push(...(lo === hi ? [lo] : lo.t < hi.t ? [lo, hi] : [hi, lo])); };
  for (const p of curve) {
    const j = Math.min(n - 1, Math.floor((p.t - a) / w));
    if (j !== k) { put(); k = j; lo = hi = p; } else { if (p.profit < lo.profit) lo = p; if (p.profit > hi.profit) hi = p; }
  }
  put();
  if (out.at(-1) !== curve.at(-1)) out.push(curve.at(-1));
  return out;
}

export class BotCurve {
  /** onDay(key or null): a day was picked; onRange(id): another stretch of time. */
  constructor({ onDay, onRange }) { Object.assign(this, { onDay, onRange }); this.at = null; }

  /** el: the place kept for it in the page. data: { curve, days, trades, range, day }. */
  show(el, data) {
    if (!el) { this.el = null; return; }
    Object.assign(this, data);
    if (this.el !== el) this.build(el);
    const from = this.range === 'all' ? 0 : startOf(dayKey(Date.now() - (Number(this.range) - 1) * DAY));
    this.list = this.curve.filter((p) => p.t >= from);
    if (this.list.length < 2) this.list = this.curve.slice(-2);
    this.draw();
  }

  build(el) {
    this.el = el;
    el.innerHTML = '<div class="bc-top"><div class="bc-read" aria-live="polite"></div><div class="bt-sort" role="group" aria-label="Time shown"></div></div><div class="bc-plot" tabindex="0" role="img"><svg></svg><div class="bc-over"></div></div>';
    const plot = this.plot = el.querySelector('.bc-plot');
    this.size = new ResizeObserver(() => this.draw());
    this.size.observe(plot);
    const point = (e) => { const r = plot.getBoundingClientRect(), { left, right } = this.box, f = ((e.clientX - r.left) / r.width) * this.w; this.at = this.a + ((Math.max(left, Math.min(this.w - right, f)) - left) / (this.w - left - right)) * (this.z - this.a); this.read(); };
    plot.addEventListener('pointermove', point);
    plot.addEventListener('pointerdown', point);
    plot.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') { this.at = null; this.read(); } });
    plot.addEventListener('blur', () => { this.at = null; this.read(); });
    plot.addEventListener('click', () => this.pick());
    plot.addEventListener('keydown', (e) => {
      const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (step) { const d = this.shown, i = this.at == null ? (step < 0 ? d.length : -1) : d.findIndex((x) => x.key === this.hit()?.day?.key), to = d[Math.max(0, Math.min(d.length - 1, i + step))]; this.at = Math.min(to.to - 1, this.z); this.read(); } else if (e.key === 'Enter') this.pick(); else if (e.key === 'Escape' && this.at != null) { e.stopPropagation(); this.at = null; this.read(); } else return;
      e.preventDefault();
    });
    el.addEventListener('click', (e) => { const b = e.target.closest('[data-range]'); if (b) this.onRange(b.dataset.range); });
  }

  pick() { const d = this.hit()?.day; if (d) this.onDay(d.key === this.day ? null : d.key); }

  /** The point nearest to where the pointer is, and its day. */
  hit() {
    if (this.at == null) return null;
    const l = this.list;
    let i = 0, j = l.length - 1;
    while (j - i > 1) { const m = (i + j) >> 1; if (l[m].t <= this.at) i = m; else j = m; }
    const p = this.at - l[i].t <= l[j].t - this.at ? l[i] : l[j];
    return { p, day: this.days.find((d) => d.key === dayKey(p.t)) };
  }

  draw() {
    if (!this.el?.isConnected) return;
    const w = this.w = this.plot.clientWidth, h = this.h = this.plot.clientHeight, l = this.list;
    if (!w || !h) return;
    const box = this.box = { left: 54, right: 10, top: 8, mid: h - 74, low: h - 20 }, a = this.a = l[0].t, z = this.z = Math.max(l.at(-1).t, a + 1), X = this.X = (t) => box.left + ((t - a) / (z - a)) * (w - box.left - box.right);
    let lo = Math.min(0, ...l.map((p) => p.profit)), hi = Math.max(0, ...l.map((p) => p.profit));
    const room = (hi - lo || 1) * 0.08;
    lo -= room; hi += room;
    const Y = this.Y = (v) => box.mid - ((v - lo) / (hi - lo)) * (box.mid - box.top), n1 = (v) => v.toFixed(1), pts = thin(l, Math.max(50, Math.round(w / 2))), zero = Y(0);
    let line = '', gaps = '';
    pts.forEach((p, i) => { const q = pts[i - 1], off = q && p.t - q.t > Math.max(GAP, ((z - a) / w) * 8); line += `${!i || off ? 'M' : 'L'}${n1(X(p.t))} ${n1(Y(p.profit))}`; if (off) gaps += `M${n1(X(q.t))} ${n1(Y(q.profit))}L${n1(X(p.t))} ${n1(Y(p.profit))}`; });
    const area = `M${n1(X(pts[0].t))} ${n1(zero)}${pts.map((p) => `L${n1(X(p.t))} ${n1(Y(p.profit))}`).join('')}L${n1(X(pts.at(-1).t))} ${n1(zero)}Z`;
    const days = this.shown = this.days.filter((d) => d.to > a), top = Math.max(1e-9, ...days.map((d) => Math.abs(d.change))), by = (box.mid + 14 + box.low) / 2, half = (box.low - box.mid - 14) / 2;
    const bar = (d) => { const x = Math.max(box.left, X(d.from)), e = Math.min(w - box.right, X(d.to)), t = Math.max(1, (Math.abs(d.change) / top) * half), g = e - x > 5 ? 1 : 0; return `<rect class="${cls(d.change)}${d.key === this.day ? ' on' : ''}" x="${n1(x + g)}" y="${n1(d.change >= 0 ? by - t : by)}" width="${n1(Math.max(1, Math.min(40, e - x - 2 * g)))}" height="${n1(t)}" rx="1"/>`; };
    const ticks = roundSteps(lo, hi, 4), dec = ticks.some((v) => v % 1) ? 2 : 0, shownDays = (z - a) / DAY, every = Math.max(1, Math.ceil(shownDays / Math.max(2, Math.floor((w - box.left) / 90)))), marks = [];
    for (let t = startOf(dayKey(a)); t <= z; t = startOf(dayKey(t + every * DAY + DAY / 2))) if (t >= a) marks.push(t);
    const dots = this.trades.filter((t) => t.t1 >= a && t.t1 <= z), at = (t) => { let i = 0, j = l.length - 1; while (j - i > 1) { const m = (i + j) >> 1; if (l[m].t <= t) i = m; else j = m; } return l[j].t - t < t - l[i].t ? l[j] : l[i]; };
    const svg = this.plot.querySelector('svg');
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.innerHTML = `<defs><clipPath id="bc-a"><rect x="0" y="0" width="${w}" height="${n1(Math.max(0, zero))}"/></clipPath><clipPath id="bc-b"><rect x="0" y="${n1(zero)}" width="${w}" height="${n1(Math.max(0, h - zero))}"/></clipPath></defs>
      ${ticks.map((v) => `<path class="grid" d="M${box.left} ${n1(Y(v))}H${w - box.right}"/><text x="${box.left - 6}" y="${n1(Y(v) + 4)}" text-anchor="end">${esc(signed(v, dec))}</text>`).join('')}
      <path class="zero" d="M${box.left} ${n1(zero)}H${w - box.right}"/><path class="fill up" clip-path="url(#bc-a)" d="${area}"/><path class="fill down" clip-path="url(#bc-b)" d="${area}"/><path class="gap" d="${gaps}"/>
      <path class="line up" clip-path="url(#bc-a)" d="${line}"/><path class="line down" clip-path="url(#bc-b)" d="${line}"/>
      ${dots.length <= 80 ? dots.map((t) => `<circle class="${cls(t.pnl)}" cx="${n1(X(t.t1))}" cy="${n1(Y(at(t.t1).profit))}" r="3.5"/>`).join('') : ''}
      <text x="${box.left - 6}" y="${n1(by + 4)}" text-anchor="end">Per day</text>${days.map(bar).join('')}
      ${marks.map((t) => `<text x="${n1(Math.min(w - box.right - 16, Math.max(box.left + 16, X(t))))}" y="${h - 5}" text-anchor="middle">${esc(new Date(t).toLocaleDateString(locale, { day: 'numeric', month: 'short' }))}</text>`).join('')}`;
    const r = this.el.querySelector('.bt-sort');
    r.innerHTML = Object.entries(RANGES).map(([k, v]) => `<button type="button" data-range="${k}" aria-pressed="${k === this.range}">${v}</button>`).join('');
    this.read();
  }

  read() {
    if (!this.X || !this.el?.isConnected) return;
    const hit = this.hit(), p = hit?.p || this.list.at(-1), d = hit?.day || this.days.at(-1), out = this.el.querySelector('.bc-read'), over = this.plot.querySelector('.bc-over');
    const since = p.profit - this.list[0].profit, best = [...(d?.trades || [])].sort((a, b) => Math.abs(b.pnl) - Math.abs(a.pnl)), name = (x) => x.replace(/USD[TC]$/, '');
    const day = new Date(p.t).toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }), time = new Date(p.t).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
    out.innerHTML = `<div><b>${hit ? `${esc(day)}, ${esc(time)}` : 'Now'}</b><span>Total <b class="big ${cls(p.profit)}">${signed(p.profit)} USDT</b> <b class="${cls(p.pct)}">(${signed(p.pct)}%)</b></span><span>Balance <b>${formatNumber(p.balance, 2)}</b></span>${!hit && this.range !== 'all' ? `<span>In these ${RANGES[this.range]} <b class="${cls(since)}">${signed(since)}</b></span>` : ''}</div>
      <div>${d ? `<span>${hit ? 'That day' : 'Today'} <b class="${cls(d.change)}">${signed(d.change)} (${signed(d.pct)}%)</b></span><span>${best.length ? `Closed: ${best.slice(0, 4).map((t) => `${esc(name(t.symbol))} <b class="${cls(t.pnl)}">${signed(t.pnl)}</b>`).join(', ')}${best.length > 4 ? ` and ${best.length - 4} more` : ''}` : 'No trades closed'}</span>` : ''}</div>`;
    over.innerHTML = hit ? `<i class="cx" style="left:${(this.X(p.t) / this.w) * 100}%"></i><i class="dot ${cls(p.profit)}" style="left:${(this.X(p.t) / this.w) * 100}%;top:${(this.Y(p.profit) / this.h) * 100}%"></i>` : '';
    this.plot.setAttribute('aria-label', `Profit over time. ${out.textContent.replace(/\s+/g, ' ').trim()}. Left and right arrow: another day. Enter: its trades.`);
  }
}
