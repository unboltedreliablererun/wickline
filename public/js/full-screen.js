// Every panel, the side panel and the charts can fill the window, and the charts can be closed to give the panels
// their room. One thing is full at a time; opening another panel, picking a symbol or Esc ends it. Not remembered:
// the app always starts with everything in its place. (The trading bot has its own button for this, bot.js.)

const ICON = (d) => `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
export const GROW = ICON('M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5');
export const SHRINK = ICON('M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5');
const fit = () => dispatchEvent(new Event('resize'));

export class FullScreen {
  /** charts: their element; side: the side panel; closeSide(): hides it. */
  constructor({ charts, side, closeSide }) {
    Object.assign(this, { charts, side });
    this.full = null;
    this.workspace = charts.parentElement;
    for (const el of this.workspace.querySelectorAll(':scope > .editor:not(#bot-panel)')) {
      const close = el.querySelector('.ed-bar > button[id$="-close"]');
      if (close) close.before(this.button(el));
    }
    const box = document.createElement('span');
    box.className = 'side-size';
    const x = Object.assign(document.createElement('button'), { type: 'button', className: 'tb-btn icon', title: 'Close the side panel', textContent: '×' });
    x.setAttribute('aria-label', x.title);
    x.addEventListener('click', () => { this.leave(); closeSide(); });
    box.append(this.button(side), x);
    side.querySelector('.side-tabs').append(box);
    this.back = document.createElement('div');
    this.back.className = 'charts-back';
    this.back.innerHTML = '<span>The charts are closed.</span><button type="button" class="btn-ghost">Show the charts</button>';
    this.back.hidden = true;
    this.back.querySelector('button').addEventListener('click', () => this.closeCharts(false));
    charts.before(this.back);
    // A panel that is opened while something else is full has to be seen; one that closes can't stay full.
    this.seen = new MutationObserver((list) => {
      for (const { target: el } of list) {
        if (!el.classList.contains('editor')) continue;
        if (this.full === el ? el.hidden : this.full && !el.hidden) this.leave();
      }
    });
    this.seen.observe(this.workspace, { subtree: true, attributes: true, attributeFilter: ['hidden'] });
  }

  button(el) {
    const b = Object.assign(document.createElement('button'), { type: 'button', className: 'tb-btn icon fs-btn' });
    b.addEventListener('click', () => this.toggle(el));
    el.fsButton = b;
    this.paint(el, false);
    return b;
  }

  paint(el, on) {
    const b = el.fsButton, text = on ? 'Back to normal size (Esc)' : 'Fill the window';
    if (!b) return;
    b.innerHTML = on ? SHRINK : GROW;
    b.title = text;
    b.setAttribute('aria-label', text);
    b.setAttribute('aria-pressed', String(on));
  }

  toggle(el) { if (this.full === el) this.leave(); else this.enter(el); }

  enter(el) {
    this.leave();
    if (el === this.charts) this.closeCharts(false);
    this.full = el;
    el.classList.add('is-full');
    document.body.dataset.full = el === this.charts ? 'charts' : el === this.side ? 'side' : 'panel';
    this.paint(el, true);
    fit();
  }

  /** Back to normal. Returns whether anything was full. */
  leave() {
    const el = this.full;
    if (!el) return false;
    this.full = null;
    el.classList.remove('is-full');
    delete document.body.dataset.full;
    this.paint(el, false);
    fit();
    return true;
  }

  closeCharts(on) {
    if (on && this.full === this.charts) this.leave();
    document.body.classList.toggle('charts-off', on);
    this.back.hidden = !on;
    fit();
  }

  /** A symbol was picked in a panel: its chart has to be seen. */
  showCharts() {
    if (this.full && this.full !== this.charts) this.leave();
    if (document.body.classList.contains('charts-off')) this.closeCharts(false);
  }
}
