// What an option plan would give (option-plans.js): dates along the bottom, the stock's price up the side, green where
// closing there makes money and red where it loses. Pointing anywhere, or the arrow keys, reads out that day and price.

import { esc, fixed } from './util.js';
import { locale } from './i18n.js';
import { labelOf } from './event-moves.js';
import { evenAt, isCoin, priceRange, resultAt } from './option-plan.js';
import { kindOf } from './option-kinds.js';

const DAY = 86400000, STEP = 4; // px of one painted block
const cash = (v) => { const a = Math.abs(v), d = a >= 1000 ? 0 : 2; return `$${a.toLocaleString(locale, { minimumFractionDigits: d, maximumFractionDigits: d })}`; };
const pct = (v) => { const n = Math.round(v); return `${n > 0 ? '+' : n < 0 ? '−' : ''}${fixed(Math.abs(n), 0)}%`; };
/** A day of the chart: counted back from the expiry's own date, so that the last one is that date. */
const dayOfPlan = (p, left) => new Date(Date.parse(`${p.expiry}T00:00:00Z`) - left * DAY).toLocaleDateString(locale, { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });

/** A handful of round prices between two: 80, 100, 120… */
export function roundSteps(lo, hi, about = 6) {
  const raw = (hi - lo) / about, p = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map((k) => k * p).find((s) => s >= raw), out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(Number(v.toPrecision(10)));
  return out;
}

/** The prices shown, moved by some dollars; never under zero. */
export function shifted([lo, hi], by) { const d = Math.max(by, 0.0001 - lo); return [lo + d, hi + d]; }
/** The prices shown, `by` times as many, around a place in the picture (0 at the bottom, 1 at the top). */
export function zoomed([lo, hi], by, at = 0.5) {
  const mid = lo + (hi - lo) * at, size = Math.min(Math.max((hi - lo) * by, mid * 0.02), mid * 20), low = Math.max(0.0001, mid - size * at);
  return [low, low + size];
}

/** The first of each month within `days` from now: [{ day, label }], thinned to at most `max`; the years where they change. */
export function monthMarks(days, now = Date.now(), max = 12) {
  const out = [], d = new Date(now);
  d.setHours(0, 0, 0, 0);
  for (let m = new Date(d.getFullYear(), d.getMonth() + 1, 1); (m - now) / DAY <= days; m = new Date(m.getFullYear(), m.getMonth() + 1, 1)) out.push({ day: (m - now) / DAY, at: m });
  const every = Math.ceil(out.length / max);
  return out.filter((_, i) => i % every === 0).map((x, i) => ({ day: x.day, label: x.at.toLocaleDateString(locale, { month: 'short', ...((i === 0 || x.at.getMonth() < every) && { year: 'numeric' }) }) }));
}

export class PlanChart {
  constructor() {
    this.views = new Map(); // plan id → the prices it was moved to
    this.held = null; // the plan whose chart was clicked: only then scrolling and dragging move it
    document.addEventListener('pointerdown', (e) => { if (this.held && !e.target.closest?.('.pl-plot, .pl-move')) this.hold(null); }, true);
    this.spot = null; // what is pointed at: { id, x, y }, each 0..1
    new ResizeObserver(() => this.draw()).observe(document.documentElement);
    new MutationObserver(() => this.draw()).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] });
  }

  /** A bought option by itself: no shares or cash in it. */
  get plain() { return ['call', 'put'].includes(kindOf(this.now.p)); }

  html(p, price, days, iv) {
    this.now = { p, price, days, iv, range: this.views.get(p.id) || priceRange(p, price) };
    return `<div class="pl-chart"><h4>What you would have if you ${this.plain ? 'closed it' : 'closed all of it'}</h4><div class="pl-read" aria-live="polite"></div>
      <div class="pl-move" role="group" aria-label="Prices shown"><span class="pl-how"></span><button type="button" data-move="up" title="Higher prices" aria-label="Higher prices">↑</button><button type="button" data-move="down" title="Lower prices" aria-label="Lower prices">↓</button><button type="button" data-move="in" title="Zoom in" aria-label="Zoom in">+</button><button type="button" data-move="out" title="Zoom out" aria-label="Zoom out">−</button><button type="button" data-move="reset" title="Back to the default view">Reset view</button></div>
      <div class="pl-plot" tabindex="0" role="application" aria-label="Dates from today to expiry against the price of ${esc(labelOf(p.symbol))}. Use the arrow keys."><canvas></canvas></div>
      <div class="pl-key"><span><i style="background:var(--up)"></i>Makes money</span><span><i style="background:var(--down)"></i>Loses money</span><span><i style="height:2px;vertical-align:3px;background:var(--text-strong)"></i>Break-even on each day</span><span>Stronger color: more</span></div></div>`;
  }

  mount(el) {
    this.el = el;
    if (!el || !this.now) return;
    const plot = el.querySelector('.pl-plot'), at = (e) => { const r = plot.getBoundingClientRect(); this.point((e.clientX - r.left) / r.width, 1 - (e.clientY - r.top) / r.height); };
    let drag = null;
    plot.addEventListener('pointerdown', (e) => {
      at(e);
      if (e.button || (e.pointerType !== 'mouse' && !this.holds)) return; // a finger first has to tap: until then it scrolls the page
      this.hold(this.now.p.id);
      drag = { y: e.clientY, range: this.now.range, moved: false };
      plot.setPointerCapture(e.pointerId);
    });
    plot.addEventListener('pointermove', (e) => {
      if (drag && (drag.moved ||= Math.abs(e.clientY - drag.y) > 4)) {
        const [lo, hi] = drag.range;
        plot.classList.add('drag');
        this.look(shifted([lo, hi], ((e.clientY - drag.y) / plot.getBoundingClientRect().height) * (hi - lo)));
      }
      at(e);
    });
    for (const end of ['pointerup', 'pointercancel']) plot.addEventListener(end, () => { drag = null; plot.classList.remove('drag'); });
    plot.addEventListener('click', () => this.hold(this.now.p.id));
    plot.addEventListener('wheel', (e) => {
      if (!this.holds || e.ctrlKey || !e.deltaY) return;
      e.preventDefault();
      const r = plot.getBoundingClientRect();
      this.look(zoomed(this.now.range, e.deltaY > 0 ? 1.15 : 1 / 1.15, 1 - (e.clientY - r.top) / r.height));
      at(e);
    }, { passive: false });
    plot.addEventListener('dblclick', () => this.look(null));
    el.querySelector('.pl-move').addEventListener('click', (e) => {
      const m = e.target.closest('[data-move]')?.dataset.move, [lo, hi] = this.now.range, step = (hi - lo) * 0.25;
      if (m) this.look(m === 'reset' ? null : m === 'up' ? shifted([lo, hi], step) : m === 'down' ? shifted([lo, hi], -step) : zoomed([lo, hi], m === 'in' ? 0.7 : 1 / 0.7));
    });
    plot.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse' && document.activeElement !== plot) { this.spot = null; this.read(); } });
    plot.addEventListener('blur', () => { this.spot = null; this.read(); });
    plot.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.holds) { e.stopPropagation(); this.hold(null); return; }
      const m = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
      if (!m) return;
      e.preventDefault();
      e.stopPropagation(); // not the chart's own arrow keys
      const s = this.spot || this.rest(), { days } = this.now;
      this.point(s.x + (m[0] * (e.shiftKey ? 30 : 7)) / Math.max(1, days), s.y + m[1] * (e.shiftKey ? 0.1 : 0.02));
    });
    this.hold(this.held);
    this.draw();
  }

  get holds() { return this.held !== null && this.held === this.now?.p.id; }
  /** Lets scrolling and dragging move this plan's chart, until a click elsewhere or Escape (null). */
  hold(id) {
    this.held = id;
    this.el?.querySelector('.pl-plot')?.classList.toggle('held', this.holds);
    const how = this.el?.querySelector('.pl-how');
    if (how) how.textContent = this.holds ? 'Drag up or down, scroll to zoom. Click outside the chart to stop' : 'Click the chart to move or zoom it';
  }

  /** Shows other prices: [lowest, highest], or null for the ones it chooses itself. Kept for this plan until the app closes. */
  look(range) {
    const { p, price } = this.now;
    if (range) this.views.set(p.id, range); else this.views.delete(p.id);
    this.now.range = range || priceRange(p, price);
    if (this.spot) { const [lo, hi] = this.now.range; this.spot.y = Math.min(1, Math.max(0, this.spot.y)); if (!(hi > lo)) this.spot = null; }
    this.draw();
  }

  /** Where it stands while nothing is pointed at: today, at the price now. */
  rest() { const { price, range: [lo, hi] } = this.now; return { x: 0, y: (price - lo) / (hi - lo), off: price < lo || price > hi }; }

  point(x, y) {
    const clip = (v) => Math.min(1, Math.max(0, v));
    this.spot = { id: this.now.p.id, x: clip(x), y: clip(y) };
    this.read();
  }

  /** The line above the chart and the crosshair. */
  read() {
    const plot = this.el?.querySelector('.pl-plot');
    if (!plot) return;
    const { p, price, days, iv, range: [lo, hi] } = this.now;
    if (this.spot && this.spot.id !== p.id) this.spot = null;
    const s = this.spot || this.rest(), day = Math.round(s.x * days), at = lo + s.y * (hi - lo), r = resultAt(p, at, days - day, iv), k = r.gain > 0.005 ? 'up' : r.gain < -0.005 ? 'down' : '', move = (at / price - 1) * 100;
    this.el.querySelector('.pl-read').innerHTML = `<span><b>${esc(day === 0 ? 'Today' : `${dayOfPlan(p, days - day)}${day === days ? ', expiry' : ''}`)}</b></span>
      <span>${esc(labelOf(p.symbol))} at <b>${cash(at)}</b> (${pct(move)})</span><span class="big ${k}"><b class="${k}">${k === 'up' ? '+' : k ? '−' : ''}${cash(r.gain)}</b> (${pct(r.pct)})</span><span>${this.plain ? `You would get <b>${cash(r.total)}</b>, ${cash(r.value)} a ${isCoin(p.symbol) ? 'coin' : 'share'}` : `Worth <b>${cash(r.total)}</b> in all, the option ${cash(r.value)} a share`}</span>${this.spot ? '' : '<span class="muted">Point at the chart for any date and price</span>'}`;
    for (const x of plot.querySelectorAll('.cx, .cy, .dot')) x.remove();
    const put = (c, css) => { const i = document.createElement('i'); i.className = c; Object.assign(i.style, css); plot.append(i); };
    if (this.spot) { put('cx', { left: `${s.x * 100}%` }); put('cy', { top: `${(1 - s.y) * 100}%` }); }
    if (!s.off) put('dot', { left: `${s.x * 100}%`, top: `${(1 - s.y) * 100}%` });
  }

  draw() {
    const plot = this.el?.isConnected ? this.el.querySelector('.pl-plot') : null, cv = plot?.querySelector('canvas');
    if (!cv) return;
    const w = plot.clientWidth, h = plot.clientHeight;
    if (w < 40 || h < 40) return;
    const { p, price, days, iv, range: [lo, hi] } = this.now, dpr = window.devicePixelRatio || 1, css = getComputedStyle(document.documentElement), color = (n) => css.getPropertyValue(n).trim(), g = cv.getContext('2d');
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = color('--panel-2');
    g.fillRect(0, 0, w, h);
    // Full red at a total loss, full green from three times the money; with shares or cash in it, much less is a lot.
    const full = this.plain ? [200, 100] : [20, 40];
    for (const [sign, name] of [[1, '--up'], [-1, '--down']]) {
      g.fillStyle = color(name);
      for (let x = 0; x < w; x += STEP) {
        const left = days * (1 - Math.min(1, (x + STEP / 2) / w));
        for (let y = 0; y < h; y += STEP) {
          const r = resultAt(p, hi - ((y + STEP / 2) / h) * (hi - lo), x + STEP >= w ? 0 : left, iv).pct;
          if (Math.sign(r) !== sign) continue;
          g.globalAlpha = 0.08 + 0.72 * Math.min(1, Math.abs(r) / full[sign > 0 ? 0 : 1]);
          g.fillRect(x, y, STEP, STEP);
        }
      }
    }
    g.globalAlpha = 1;
    const Y = (v) => h * (1 - (v - lo) / (hi - lo));
    const line = (pts, style, width, dash = []) => { g.strokeStyle = style; g.lineWidth = width; g.setLineDash(dash); g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke(); g.setLineDash([]); };
    for (const m of monthMarks(days)) line([[(m.day / days) * w, 0], [(m.day / days) * w, h]], color('--border'), 1);
    line([[0, Y(price)], [w, Y(price)]], color('--text'), 1, [4, 4]);
    const even = [];
    for (let x = 0; x <= w; x += 6) { const e = evenAt(p, days * (1 - x / w), iv); if (e != null) even.push([x, Y(e)]); }
    const last = evenAt(p, 0, iv);
    if (last != null) even.push([w, Y(last)]);
    line(even, color('--bg'), 4);
    line(even, color('--text-strong'), 2);
    for (const x of plot.querySelectorAll('span')) x.remove();
    const put = (c, text, style) => { const s = document.createElement('span'); s.className = c; s.textContent = text; Object.assign(s.style, style); plot.append(s); };
    for (const v of roundSteps(lo, hi)) put('y', `$${v.toLocaleString(locale)}`, { top: `${Y(v)}px` });
    for (const m of monthMarks(days, Date.now(), Math.max(3, Math.floor(w / 62)))) if (m.day / days < 0.97) put('x', m.label, { left: `${(m.day / days) * 100}%` });
    const inView = (v) => v >= lo && v <= hi, edge = (v) => `${Math.min(h - 10, Math.max(10, Y(v)))}px`;
    put('tag', `Now ${cash(price)}${inView(price) ? '' : price > hi ? ' ↑' : ' ↓'}`, { left: '6px', top: edge(price) });
    const reset = this.el.querySelector('[data-move=reset]');
    if (reset) reset.disabled = !this.views.has(p.id);
    if (last != null) put('tag', `Break-even ${cash(last)}${inView(last) ? '' : last > hi ? ' ↑' : ' ↓'}`, { right: '6px', top: `${Math.min(h - 10, Math.max(10, Y(last) - 12))}px` });
    this.read();
  }
}
