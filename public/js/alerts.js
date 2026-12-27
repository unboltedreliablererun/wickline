// Price alerts: checked against live prices while Wickline is open in a browser tab.

import { QuoteStream } from './datafeed.js';
import { store, uid } from './util.js';
import { t } from './i18n.js';
import { alertLineStyle } from './alert-line-style.js';

/** Condition id -> its label (the ids are what alerts store). */
export const CONDITIONS = { cross: t('alert.cond.cross'), up: t('alert.cond.up'), down: t('alert.cond.down') };

const TEXT = {
  cross: (v) => t('alert.text.cross', v),
  up: (v) => t('alert.text.up', v),
  down: (v) => t('alert.text.down', v),
};
/** What an alert waits for, as a sentence: "AAPL crossing up 190.50". */
export const alertText = (condition, symbol, price) => (TEXT[condition] || TEXT.cross)({ symbol, price });

export class AlertManager {
  /** evaluate: false in pop-out windows, so only the main window fires alerts. */
  constructor({ onTrigger, onChange, evaluate = true }) {
    this.items = store.get('alerts', []);
    this.onTrigger = onTrigger;
    this.onChange = onChange;
    this.evaluate = evaluate;
    this.last = new Map();
    this.stream = evaluate ? new QuoteStream((full, q) => this.check(full, q.price)) : null;
    window.addEventListener('storage', (e) => {
      if (e.key !== 'wickline.alerts') return;
      this.items = store.get('alerts', []);
      this.sync();
    });
    this.sync();
  }

  get activeCount() { return this.items.filter((a) => a.active).length; }

  add({ symbol, condition, price, message, line }) {
    const a = { id: uid(), symbol, condition, price: Number(price), message: message || '',
      line: alertLineStyle(line), active: true, created: Date.now() };
    this.items.unshift(a);
    this.save();
    return a;
  }

  /** Appearance only: never re-arm, reset the observed price, or change the alert condition. */
  updateLine(id, patch) {
    const a = this.items.find((x) => x.id === id);
    if (!a) return false;
    a.line = alertLineStyle({ ...alertLineStyle(a.line), ...patch });
    this.save();
    return true;
  }

  remove(id) { this.items = this.items.filter((a) => a.id !== id); this.save(); }

  rearm(id) {
    const a = this.items.find((x) => x.id === id);
    if (!a) return;
    Object.assign(a, { active: true, triggeredAt: null, triggerPrice: null });
    this.last.delete(a.symbol);
    this.save();
  }

  clearTriggered() { this.items = this.items.filter((a) => a.active); this.save(); }

  save() {
    store.set('alerts', this.items);
    this.sync();
  }

  sync() {
    this.stream?.setSymbols([...new Set(this.items.filter((a) => a.active).map((a) => a.symbol))]);
    this.onChange?.(this.items);
  }

  check(full, price) {
    if (!Number.isFinite(price)) return;
    const prev = this.last.get(full);
    this.last.set(full, price);
    if (prev == null || prev === price) return;
    let fired = false;
    for (const a of this.items) {
      if (!a.active || a.symbol !== full) continue;
      const up = prev < a.price && price >= a.price;
      const down = prev > a.price && price <= a.price;
      if ((a.condition === 'cross' && (up || down)) || (a.condition === 'up' && up) || (a.condition === 'down' && down)) {
        Object.assign(a, { active: false, triggeredAt: Date.now(), triggerPrice: price });
        fired = true;
        this.onTrigger?.(a);
      }
    }
    if (fired) this.save();
  }
}

/**
 * The alert sound: a two-tone chime, twice (no audio files needed). A new audio context each time: one kept
 * for hours can stay silent after the PC slept or changed its speakers. → false when the browser blocks sound.
 */
export async function chime() {
  try {
    const ctx = new AudioContext();
    if (ctx.state !== 'running') await Promise.race([ctx.resume(), new Promise((ok) => { setTimeout(ok, 800); })]);
    if (ctx.state !== 'running') { ctx.close(); return false; }
    const t = ctx.currentTime + 0.15; // speakers that were asleep swallow the first moment
    [[880, 0], [1320, 0.18], [880, 0.6], [1320, 0.78]].forEach(([f, d]) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = f;
      o.type = 'sine';
      g.gain.setValueAtTime(0.0001, t + d);
      g.gain.exponentialRampToValueAtTime(0.5, t + d + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.4);
      o.connect(g).connect(ctx.destination);
      o.start(t + d);
      o.stop(t + d + 0.42);
    });
    setTimeout(() => ctx.close().catch(() => {}), 2500);
    return true;
  } catch { return false; }
}

/**
 * Shows an alert outside the window: the desktop apps' own pop-up (desktop/toast.mjs, desktop/lite.cs), else a
 * system notification. onClick: it was clicked. → false when nothing could be shown.
 */
export function popUp(title, body, onClick, tag) {
  const own = globalThis.wicklineDesktop?.notify || globalThis.wicklineLite?.notify;
  if (own) { own(title, body).then((r) => { if (r?.clicked) onClick?.(); }).catch(() => {}); return true; }
  if (!('Notification' in globalThis) || Notification.permission !== 'granted') return false;
  try {
    const n = new Notification(`Wickline: ${title}`, { body, tag });
    n.onclick = () => { window.focus(); onClick?.(); };
    return true;
  } catch { return false; }
}
