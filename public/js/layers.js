// The Layers tab of the details under the watchlist (details.js): every drawing and indicator on the
// active chart, to find, hide, lock or remove one. It holds nothing itself: the chart does.

import { TOOLS, PRICE_ONLY } from './drawings.js';
import { isHidden } from './entry-visibility.js';
import { displayTicker } from './datafeed.js';
import { esc } from './util.js';
import { locale } from './i18n.js';

const svg = (inside) => `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${inside}</g></svg>`;
const eye = (off) => svg(`<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>${off ? '<path d="M4 4l16 16"/>' : ''}`);
const lock = (on) => svg(`<rect x="5" y="11" width="14" height="9" rx="1.5"/><path d="M8 11V8a4 4 0 0 1 ${on ? '8 0v3' : '7.5-2'}"/>`);
const GEAR = svg('<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>');
const BIN = svg('<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.8 12.5h9.4L17.5 7"/>');

export const LAYERS_CSS = `
.sd-tabs { flex: none; display: flex; gap: 4px; margin: 0 14px 8px; padding: 2px; border-radius: 8px; background: var(--panel-2); }
.sd-tabs button { flex: 1; padding: 4px 8px; border-radius: 6px; color: var(--muted); font-size: 12px; font-weight: 600; }
.sd-tabs button.on { background: var(--panel); color: var(--text-strong); }
.sd.closed .sd-tabs { display: none; }
.ly-head { display: flex; align-items: center; justify-content: space-between; min-height: 28px; margin-top: 8px; font-size: 12.5px; font-weight: 600; color: var(--text-strong); }
.ly-head:first-child { margin-top: 0; }
.ly-head button { padding: 3px 6px; border-radius: 5px; color: var(--muted); font-size: 12px; } .ly-head button:hover { background: var(--panel-2); color: var(--text-strong); }
.ly-row { display: flex; align-items: center; gap: 8px; min-height: 36px; padding: 0 2px 0 6px; margin: 0 -6px; border-radius: 6px; }
.ly-row:hover { background: var(--panel-2); } .ly-row.on { background: var(--accent-soft); }
.ly-row > i { flex: none; width: 9px; height: 9px; border-radius: 50%; }
.ly-name { flex: 1; min-width: 0; padding: 4px 0; text-align: left; line-height: 1.25; }
.ly-name b, .ly-name small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ly-name b { font-size: 12.5px; font-weight: 600; color: var(--text-strong); } .ly-name small { font-size: 11px; color: var(--muted); }
.ly-row.off .ly-name, .ly-row.off > i { opacity: 0.45; }
.ly-acts { flex: none; display: flex; } .ly-acts button { width: 26px; height: 28px; display: grid; place-items: center; border-radius: 5px; color: var(--muted); }
.ly-acts button:hover { background: var(--panel); color: var(--text-strong); } .ly-acts button.set { color: var(--accent-text); }
.ly-none { color: var(--muted); font-size: 12px; padding: 4px 0 6px; }
`;

const shorten = (s, n = 60) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** What a drawing is called and where it is: { name, note }. price and date: how the chart writes them. */
export function describe(d, price, date) {
  const tool = TOOLS[d.type]?.label || d.type, own = String((d.type === 'text' ? d.text : d.label || d.text) || '').trim();
  let at = '';
  if (d.pane) at = 'on an indicator';
  else if (d.p1) {
    if (d.type === 'vline' || d.type === 'avwap') at = date(d.p1.time);
    else if (d.type === 'vprofile') at = `${date(d.p1.time)} to ${date(d.p2.time)}`;
    else if (d.type === 'long' || d.type === 'short') at = `entry ${price(d.p1.price)}, target ${price(d.p2.price)}`;
    else at = (TOOLS[d.type]?.points ?? 0) > 1 && d.p2 ? `${price(d.p1.price)} to ${price(d.p2.price)}` : price(d.p1.price);
  }
  return own ? { name: shorten(own), note: [tool, at].filter(Boolean).join(' · ') } : { name: tool, note: at };
}

export class LayersView {
  /** getView: the active chart; onShowDrawings: shows them again when all are hidden; onAdd: opens the list of indicators. */
  constructor({ getView, onShowDrawings, onAdd }) { Object.assign(this, { getView, onShowDrawings, onAdd }); }

  entries(view) { return [...view.live.values()].filter((e) => !e.offChart); }

  count() {
    const v = this.getView();
    return v ? v.drawings.items.length + this.entries(v).length : 0;
  }

  html() {
    const view = this.getView();
    if (!view) return '';
    const layer = view.drawings, all = layer.items, inds = this.entries(view);
    const date = (time) => new Date(time * 1000).toLocaleString(locale, { timeZone: 'UTC', day: 'numeric', month: 'short', ...(view.tf.sec < 86400 ? { hour: '2-digit', minute: '2-digit' } : { year: 'numeric' }) });
    const btn = (act, label, icon, on = false) => `<button type="button" data-ly="${act}" title="${label}" aria-label="${label}"${on ? ' class="set"' : ''}>${icon}</button>`;
    const drawings = [...all].reverse().map((d) => { // the newest, on top, first
      const { name, note } = describe(d, (p) => view.formatPrice(p), date), off = !!d.off || layer.hidden;
      return `<div class="ly-row${off ? ' off' : ''}${d.id === layer.selectedId ? ' on' : ''}" data-drawing="${esc(d.id)}"><i style="background:${esc(/^#[0-9a-f]{3,8}$/i.test(d.color || '') ? d.color : TOOLS[d.type]?.color || 'var(--muted)')}"></i>
        <button type="button" class="ly-name" data-ly="go" title="Show it on the chart"><b>${esc(name)}</b><small>${esc(note)}</small></button>
        <span class="ly-acts">${btn('eye', off ? 'Show' : 'Hide', eye(off))}${btn('lock', d.locked ? 'Unlock' : 'Lock in place', lock(d.locked), !!d.locked)}${btn('remove', 'Remove', BIN)}</span></div>`;
    }).join('');
    const indicators = inds.map((e) => {
      const off = isHidden(e.inst), color = [...Object.values(e.inst.colors || {}), ...(e.def?.plots || []).map((x) => x.color)].find((c) => /^#[0-9a-f]{3,8}$/i.test(c)), kind = e.script ? 'Script' : e.def && !e.def.overlay ? 'Own pane' : 'On the price';
      return `<div class="ly-row${off ? ' off' : ''}" data-ind="${esc(e.inst.id)}"><i style="background:${color || 'var(--muted)'}"></i>
        <button type="button" class="ly-name" data-ly="settings" title="Settings"><b>${esc(view.entryLabel(e))}</b><small>${e.error ? `⚠ ${esc(shorten(String(e.error)))}` : kind}</small></button>
        <span class="ly-acts">${btn('eye', off ? 'Show' : 'Hide', eye(off))}${btn('settings', 'Settings', GEAR)}${btn('remove', 'Remove', BIN)}</span></div>`;
    }).join('');
    const anyDrawing = !layer.hidden && all.some((d) => !d.off), anyInd = inds.some((e) => !isHidden(e.inst));
    return `<div class="ly-head"><span>Drawings (${all.length})</span>${all.length ? `<button type="button" data-ly="all-drawings">${anyDrawing ? 'Hide all' : 'Show all'}</button>` : ''}</div>
      ${drawings || `<div class="ly-none">Nothing drawn on ${esc(displayTicker(view.state.symbol))} yet.</div>`}
      <div class="ly-head"><span>Indicators (${inds.length})</span>${inds.length ? `<button type="button" data-ly="all-inds">${anyInd ? 'Hide all' : 'Show all'}</button>` : ''}</div>
      ${indicators || '<div class="ly-none">None on this chart.</div>'}<div class="ly-head"><button type="button" data-ly="add">+ Add an indicator</button></div>`;
  }

  /** A click in the tab. → whether something was done. */
  click(e) {
    const b = e.target.closest('[data-ly]'), view = this.getView();
    if (!b || !view) return false;
    const act = b.dataset.ly, layer = view.drawings;
    const drawing = b.closest('[data-drawing]')?.dataset.drawing, ind = b.closest('[data-ind]')?.dataset.ind;
    if (act === 'add') this.onAdd();
    else if (act === 'all-drawings') {
      const hide = !layer.hidden && layer.items.some((d) => !d.off);
      if (layer.hidden) this.onShowDrawings();
      layer.setOff(null, hide);
    } else if (act === 'all-inds') view.setAllIndicatorsHidden(this.entries(view).some((x) => !isHidden(x.inst)));
    else if (drawing) {
      const d = layer.items.find((x) => x.id === drawing);
      if (!d) return true;
      if (act === 'remove') layer.remove(drawing);
      else if (act === 'lock') layer.setLocked(drawing, !d.locked);
      else if (act === 'eye') {
        if (layer.hidden) { this.onShowDrawings(); layer.setOff(drawing, false); } else layer.setOff(drawing, !d.off);
      } else this.go(view, d);
    } else if (ind) {
      if (act === 'remove') view.removeIndicator(ind);
      else if (act === 'eye') view.setIndicatorHidden(ind, !isHidden(view.live.get(ind)?.inst));
      else view.openSettings(ind, b);
    }
    return true;
  }

  /** Brings a drawing into view, keeping the zoom, and selects it. A hidden one stays hidden. */
  go(view, d) {
    const layer = view.drawings, ts = view.chart.timeScale(), range = ts.getVisibleLogicalRange();
    if (range && d.p1 && d.type !== 'hline') {
      const at = [d.p1, d.p2, d.p3].filter(Boolean).map((p) => layer.logicalFromTime(p.time)).filter(Number.isFinite);
      const lo = Math.min(...at), hi = Math.max(...at), wide = range.to - range.from;
      // A line that goes on to the right is seen anywhere after its start.
      const seen = ['hray', 'ray', 'avwap'].includes(d.type) ? lo < range.to - wide * 0.05 : d.type === 'extended' || (hi > range.from + wide * 0.02 && lo < range.to - wide * 0.02);
      if (at.length && !seen) { const mid = hi - lo < wide ? (lo + hi) / 2 : lo + wide * 0.4; ts.setVisibleLogicalRange({ from: mid - wide / 2, to: mid + wide / 2 }); }
    }
    if (!d.pane && d.type !== 'vline' && !PRICE_ONLY.has(d.type) && !view.state.lockScale) requestAnimationFrame(() => { // and its price, if that is off the screen
      const ps = view.main?.priceScale?.(), now = ps?.getVisibleRange?.();
      if (!now || view.destroyed) return;
      const ps1 = [d.p1, d.p2].filter(Boolean).map((p) => p.price), lo = Math.min(...ps1), hi = Math.max(...ps1);
      if (!(lo > now.to || hi < now.from) || view.scaleModeApplied() === 'percent' || view.scaleModeApplied() === 'indexed') return;
      const from = Math.min(now.from, lo), to = Math.max(now.to, hi), pad = (to - from) * 0.06;
      ps.setAutoScale(false); // a double click on the price scale fits it again
      view.setPriceRange({ from: from > 0 ? Math.max(from - pad, from * 0.5) : from - pad, to: to + pad });
    });
    if (!d.off && !layer.hidden) layer.select(d.id);
  }
}
