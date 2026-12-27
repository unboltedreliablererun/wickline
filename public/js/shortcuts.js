// Keyboard shortcuts the user can change: Settings > Keyboard shortcuts, or "?" on the chart. app.js gives
// the functions; this file has the keys, finds what a keypress means and draws the settings.

import { esc, store } from './util.js';

const ARROWS = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' };
const MODS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'Dead', 'Process', 'Unidentified']);
// Taken by the app itself, by typing, or by Windows.
const TAKEN = new Set(['Ctrl+A', 'Ctrl+C', 'Ctrl+V', 'Ctrl+X', 'Ctrl+Z', 'Ctrl+Y', 'Ctrl+D', 'Ctrl+R', 'Ctrl+W', 'Ctrl+Shift+Z', 'Ctrl++', 'Ctrl+-', 'Ctrl+=', 'Ctrl+0', 'Alt+F4', 'Alt+Enter', 'Alt+Space',
  'F5', 'F11', 'F12', 'Ctrl+Shift+I', 'Shift+→', 'Shift+↓']);

/** A keypress in words, "Alt+Shift+W"; null while only Ctrl, Alt or Shift is down. */
export function comboOf(e) {
  if (typeof e.key !== 'string' || MODS.has(e.key)) return null;
  // With Alt or Shift a key may give another character (Shift+1 is "!"): letters and digits go by the key itself.
  const byCode = /^(?:Key|Digit)([A-Z0-9])$/.exec(e.code || '')?.[1];
  let key = /^[a-z0-9]$/i.test(e.key) ? e.key.toUpperCase() : ARROWS[e.key] || (e.key === ' ' ? 'Space' : e.key), shift = e.shiftKey;
  if (key.length === 1 && !/[A-Z0-9↑↓←→]/.test(key)) { if ((e.altKey || e.ctrlKey || e.metaKey) && byCode) key = byCode; else shift = false; }
  return [e.ctrlKey && 'Ctrl', e.metaKey && 'Cmd', e.altKey && 'Alt', shift && 'Shift', key].filter(Boolean).join('+');
}

/** Why a combination can't be used, or null. */
export function refusal(combo) {
  if (TAKEN.has(combo)) return `${combo} is already used by the app or Windows`;
  if (/^(Shift\+)?[A-Z0-9]$/.test(combo)) return `Add Ctrl or Alt: ${combo} alone opens the search`;
  if (/^(Shift\+)?(↑|↓|←|→|Enter|Space|Tab|Escape|Delete|Backspace)$/.test(combo)) return `Add Ctrl or Alt to ${combo}`;
  return null;
}

const CSS_TEXT = `
.ks-list { display: grid; margin-top: 8px; } .ks-group { margin: 10px 0 2px; color: var(--muted); font-size: 12px; font-weight: 600; }
.settings-card .ks-row { display: flex; align-items: center; gap: 10px; min-height: 32px; border-bottom: 1px solid var(--panel-2); font-size: 13px; color: var(--text); }
.ks-row span { flex: 1; } .ks-row button { min-width: 104px; height: 26px; padding: 0 10px; border-radius: 6px; background: var(--panel-2); color: var(--text-strong); font: 600 12px var(--mono); text-align: center; }
.ks-row button.none { color: var(--muted); font-weight: 400; } .ks-row button:hover { box-shadow: inset 0 0 0 1px var(--muted); } .ks-row button.wait { box-shadow: inset 0 0 0 2px var(--accent); color: var(--text-strong); }
.ks summary { cursor: pointer; } .ks-say { min-height: 18px; }
`;

export class Shortcuts {
  /** actions: [{ id, label, group, key, run }]; key: what it starts with, '' for none. onChange: a key was changed. */
  constructor(actions, onChange = () => {}) {
    Object.assign(this, { actions, onChange });
    const saved = store.get('shortcuts', {});
    this.own = saved && typeof saved === 'object' && !Array.isArray(saved) ? Object.fromEntries(Object.entries(saved).filter(([, v]) => typeof v === 'string')) : {};
  }

  keyOf(id) { return Object.hasOwn(this.own, id) ? this.own[id] : this.actions.find((a) => a.id === id)?.key || ''; }

  /** Runs what a keypress stands for. → whether there was something. */
  press(e) {
    const combo = comboOf(e), a = combo && this.actions.find((x) => this.keyOf(x.id) === combo);
    if (!a) return false;
    if (!e.repeat) a.run();
    return true;
  }

  /** Gives a function its key; whatever had it loses it. → that function's name, or null. */
  set(id, combo) {
    const other = combo && this.actions.find((a) => a.id !== id && this.keyOf(a.id) === combo);
    if (other) this.own[other.id] = '';
    this.own[id] = combo;
    this.save();
    return other ? other.label : null;
  }

  reset() { this.own = {}; this.save(); }
  save() { store.set('shortcuts', this.own); this.onChange(); }

  // --- the settings ------------------------------------------------------------------------------
  build(before) {
    const style = document.createElement('style');
    style.textContent = CSS_TEXT;
    document.head.append(style);
    this.box = document.createElement('details');
    this.box.className = 'ks set-sec';
    this.box.innerHTML = '<summary>Keyboard shortcuts</summary><p class="form-note" style="font-weight: 400">Click a key to change it, then press the new keys. Esc cancels, Backspace clears it.</p><p class="form-note ks-say" role="status"></p><div class="ks-list"></div><p class="form-note" style="margin-top: 8px"><button type="button" class="btn-ghost" data-ks-reset>Put back the original keys</button></p>';
    before.before(this.box);
    this.box.addEventListener('click', (e) => {
      if (e.target.closest('[data-ks-reset]')) { this.wait = null; this.reset(); this.paint(); this.say('The original keys are back'); return; }
      const id = e.target.closest('[data-ks]')?.dataset.ks;
      if (id) { this.wait = this.wait === id ? null : id; this.paint(id); this.say(this.wait ? 'Press the new keys…' : ''); }
    });
    this.box.addEventListener('focusout', (e) => { if (this.wait && e.target.dataset?.ks === this.wait && e.relatedTarget) { this.wait = null; this.paint(); this.say(''); } });
    this.box.addEventListener('keydown', (e) => {
      if (!this.wait) return;
      e.preventDefault();
      e.stopPropagation();
      const id = this.wait, combo = comboOf(e), name = this.actions.find((a) => a.id === id).label;
      if (!combo) return;
      if (combo === 'Escape') { this.wait = null; this.paint(id); this.say(''); return; }
      if (combo === 'Backspace' || combo === 'Delete') { this.set(id, ''); this.wait = null; this.paint(id); this.say(`${name} has no key now`); return; }
      const no = refusal(combo);
      if (no) { this.say(no, true); return; }
      const lost = this.set(id, combo);
      this.wait = null;
      this.paint(id);
      this.say(`${name}: ${combo}${lost ? `. "${lost}" had it and has no key now` : ''}`);
    });
    this.paint();
  }

  say(text, bad = false) { const el = this.box.querySelector('.ks-say'); el.textContent = text; el.style.color = bad ? 'var(--down)' : ''; }

  paint(focus) {
    let group = null;
    this.box.querySelector('.ks-list').innerHTML = this.actions.map((a) => {
      const key = this.keyOf(a.id), wait = this.wait === a.id, head = a.group === group ? '' : `<div class="ks-group">${esc(a.group)}</div>`;
      group = a.group;
      return `${head}<div class="ks-row"><span>${esc(a.label)}</span><button type="button" data-ks="${esc(a.id)}" class="${wait ? 'wait' : key ? '' : 'none'}" aria-label="${esc(`${a.label}: ${key || 'no key'}. Change`)}">${wait ? 'Press keys…' : esc(key || 'Set a key')}</button></div>`;
    }).join('');
    if (focus) this.box.querySelector(`[data-ks="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
  }

  /** Opened by its own shortcut: the list unfolded and in view. */
  show() { this.box.open = true; this.box.scrollIntoView({ block: 'start' }); }
}
