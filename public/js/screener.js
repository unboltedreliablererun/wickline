// The Screener panel. Its Crypto tab (futures and spot) is crypto-screener.js; this file has the Stocks tab:
// ready-made ideas (gainers, unusual volume, breakouts, oversold...),
// filters, a sortable table with signal tags, and market insights, for the US or another stock
// market. Data comes from the server's /api/screener?market= (lib/screener.mjs); clicking a row
// opens it on the active chart.

import { apiUrl, dataMode } from './env.js';
import { $, esc, store, formatVolume, fixed, copyText } from './util.js';
import { t, locale } from './i18n.js';
import { appZone, instantText } from './time-display.js';
import { CryptoScreener } from './crypto-screener.js';
import { momentOf, TYPES } from './event-moves.js';
import { logged, activeEvent, eventIdeas, eventOptions, eventTag, sinceText } from './screener-events.js';
import { NEWS_KINDS, StockNews, bigNews, newsTag } from './stock-news.js';
import { ACTIVE, LINKED, STANDS, fitsTheme, heardOf, partsOf, placeAll, standOf, themeNews, viewsOf, yearOf } from './themes.js';
import { MoveReasons, pickStock, reasonKind, searchFor } from './move-reasons.js';
import { later } from './background-timer.js';
import { groupName as sectorName, MARKETS as HEATMAP_MARKETS, tileCode } from './heatmap.js';

/** Markets: the heatmap's stock markets ('us' is every US-listed stock; the others, a market's largest companies). */
export const MARKETS = HEATMAP_MARKETS.filter(([k]) => k !== 'crypto');
const marketName = (id) => MARKETS.find(([k]) => k === id)?.[1] || id;
// The US list holds every listed stock, so it starts at sizeable, traded ones; the other lists are already the largest.
const marketDefaults = (id) => (id === 'us' ? { cap: 2e9, vol: 5e5 } : { cap: 0, vol: 0 });

const has = (r, ...tags) => tags.some((g) => r.sig.includes(g));
const between = (v, lo, hi) => v != null && v >= lo && v <= hi;

const EVENT_MOVE = 5; // % since an event that earns a stock its tag

/** What the "Big themes" tab shows: every stock with a place in the picked theme (themes.js). */
const THEME_IDEA = { id: 'chain', filter: (r) => !!r.place, sort: ['y1', -1] };
/** Ready-made screens. sort: [column, direction] (-1 = largest first). */
export const IDEAS = [
  { id: 'gainers', label: t('sc.idea.gainers'), hint: t('sc.idea.gainersHint'), filter: (r) => r.c > 0, sort: ['c', -1] },
  { id: 'losers', label: t('sc.idea.losers'), hint: t('sc.idea.losersHint'), filter: (r) => r.c < 0, sort: ['c', 1] },
  { id: 'unusual', label: t('sc.idea.unusual'), hint: t('sc.idea.unusualHint'), filter: (r) => r.rv >= 2, sort: ['rv', -1] },
  { id: 'highs', label: t('sc.idea.highs'), hint: t('sc.idea.highsHint'), filter: (r) => has(r, 'new-high', 'breakout'), sort: ['c', -1] },
  { id: 'lows', label: t('sc.idea.lows'), hint: t('sc.idea.lowsHint'), filter: (r) => has(r, 'new-low', 'breakdown'), sort: ['c', 1] },
  { id: 'uptrend', label: t('sc.idea.uptrend'), hint: t('sc.idea.uptrendHint'), filter: (r) => has(r, 'uptrend') && between(r.rsi, 50, 70), sort: ['r1m', -1] },
  { id: 'downtrend', label: t('sc.idea.downtrend'), hint: t('sc.idea.downtrendHint'), filter: (r) => has(r, 'downtrend'), sort: ['r1m', 1] },
  { id: 'oversold', label: t('sc.idea.oversold'), hint: t('sc.idea.oversoldHint'), filter: (r) => has(r, 'oversold'), sort: ['rsi', 1] },
  { id: 'fallen', label: 'Fallen big names', hint: 'Large companies 30% or more under their 52-week high, those that may be turning first', cap: 1e10, filter: (r) => !!r.fall, sort: ['stage', -1] },
  { id: 'overbought', label: t('sc.idea.overbought'), hint: t('sc.idea.overboughtHint'), filter: (r) => has(r, 'overbought'), sort: ['rsi', -1] },
  ...eventIdeas(EVENT_MOVE),
  { id: 'gaps', label: t('sc.idea.gaps'), hint: t('sc.idea.gapsHint'), filter: (r) => has(r, 'gap-up', 'gap-down'), sort: ['gapAbs', -1] },
  { id: 'crosses', label: t('sc.idea.crosses'), hint: t('sc.idea.crossesHint'), filter: (r) => has(r, 'golden-cross', 'death-cross'), sort: ['d50', -1] },
  { id: 'earnings', label: t('sc.idea.earnings'), hint: t('sc.idea.earningsHint'), filter: (r) => has(r, 'earnings'), sort: ['er', 1] },
  { id: 'all', label: t('sc.idea.all'), hint: t('sc.idea.allHint'), filter: () => true, sort: ['m', -1] },
];

const CAPS = [[0, t('sc.anySize')], [3e8, '≥ $300M'], [2e9, '≥ $2B'], [1e10, '≥ $10B'], [2e11, '≥ $200B']];
const VOLS = [[0, t('sc.anyVolume')], [1e5, t('sc.volPerDay', { v: '100K' })], [5e5, t('sc.volPerDay', { v: '500K' })],
  [1e6, t('sc.volPerDay', { v: '1M' })], [5e6, t('sc.volPerDay', { v: '5M' })]];

const COLUMNS = [
  ['s', t('common.symbol')], ['p', t('common.price')], ['c', t('common.changePct')], ['rv', t('sc.col.relVol')], ['v', t('common.volume')],
  ['m', t('sc.col.mktCap')], ['d50', t('sc.col.vs50')], ['d200', t('sc.col.vs200')], ['h52', t('sc.col.from52h')], ['rsi', 'RSI'],
  ['r1m', t('sc.col.r1m')], ['sig', t('sc.col.signals')],
];

const SYM = ['s', t('common.symbol')], PRICE = ['p', t('common.price')], CHG = ['c', t('common.changePct')], HIGH = ['h52', t('sc.col.from52h')], MONTH = ['r1m', t('sc.col.r1m')], CAP = ['m', t('sc.col.mktCap')], STAND = ['stand', 'Now'];
const DAY_TIP = 'The stock\'s whole move that day, the market included', AFTER = ['after', 'Since', 'From that day\'s close to the latest one'];
/** The columns of "Big themes", by the kind of view, and how each is sorted at first. */
const VIEW_COLUMNS = {
  theme: [SYM, PRICE, CHG, ['part', 'What it does'], ['link', 'Link', 'How closely its daily moves followed the theme\'s leaders over six months, apart from the whole market: 100 is exactly, 0 not at all, below 0 the other way. From 40 on it is clear'], MONTH, ['y1', '1 year'], HIGH, STAND, CAP, ['news', 'Last week\'s news']],
  shock: [SYM, PRICE, ['part', 'Industry'], ['day', 'That day', DAY_TIP], AFTER, MONTH, HIGH, STAND, CAP, ['news', 'Last week\'s news']],
  jumps: [SYM, PRICE, ['jd', 'Day'], ['day', 'Move', DAY_TIP], AFTER, ['peers', 'Its industry', 'The middle move of the other stocks of its industry that day: when they moved too, the news may reach further than one company'], ['part', 'Industry'], CAP, ['why', 'Most reported that day']],
};
const VIEW_SORTS = { theme: ['y1', -1], shock: ['day', -1], jumps: ['jd', -1] };
/** The sort buttons of "Big themes"; a click on a column does the same. */
const SORT_BUTTONS = {
  theme: [['y1', -1, 'Best year'], ['r1m', -1, 'Best month'], ['r1m', 1, 'Worst month'], ['c', -1, 'Best today'], ['h52', 1, 'Most fallen'], ['stand', -1, 'Best trend'], ['link', -1, 'Strongest link'], ['m', -1, 'Largest company']],
  shock: [['day', -1, 'Rose most that day'], ['day', 1, 'Fell most that day'], ['after', -1, 'Best since'], ['after', 1, 'Worst since'], ['r1m', -1, 'Best month'], ['m', -1, 'Largest company']],
  jumps: [['jd', -1, 'Newest'], ['day', -1, 'Biggest rise'], ['day', 1, 'Biggest drop'], ['after', -1, 'Best since'], ['after', 1, 'Worst since'], ['peers', -1, 'Industry rose too'], ['m', -1, 'Largest company']],
};
const THEME_FILTERS = { cap: 2e9, vol: 5e5, sector: '', ind: '', effect: '', from: '', stand: '', why: '', strong: false, told: false, q: '', priceMin: 0 };
const CARD_ORDERS = [['', 'Most unusual first'], ['best', 'Best month first'], ['worst', 'Worst month first'], ['name', 'A to Z']];

// Signal ids (from lib/screener.mjs) → [label in the UI language, tone].
const TAGS = {
  'new-high': [t('sc.tag.newHigh'), 'up'], breakout: [t('sc.tag.breakout'), 'up'], 'new-low': [t('sc.tag.newLow'), 'down'],
  breakdown: [t('sc.tag.breakdown'), 'down'], uptrend: [t('sc.tag.uptrend'), 'up'], downtrend: [t('sc.tag.downtrend'), 'down'],
  'golden-cross': [t('sc.tag.goldenCross'), 'up'], 'death-cross': [t('sc.tag.deathCross'), 'down'],
  oversold: [t('sc.idea.oversold'), 'info'], overbought: [t('sc.idea.overbought'), 'info'], 'unusual-volume': [t('common.volume'), 'info'],
  'gap-up': [t('sc.tag.gapUp'), 'up'], 'gap-down': [t('sc.tag.gapDown'), 'down'], earnings: [t('sc.tag.earnings'), 'info'],
};

/** Stages of a fall (lib/screener.mjs, markFallen) → [label, tone, what it means]. */
export const STAGES = [
  ['Still falling', 'down', 'Made a new low in the last 10 sessions'],
  ['No turn yet', 'info', 'No new low for over 10 sessions, but still under its 50-day average'],
  ['Selling is weakening', 'info', 'Its latest low was lower than the one before, but with a higher RSI: it fell with less force'],
  ['Back above 50-day average', 'up', 'The price is above its average of the last 50 sessions again'],
];
const sessions = (n) => (n === 0 ? 'today' : `${n} session${n === 1 ? '' : 's'} ago`);
function fallTags(r) {
  const [label, tone, what] = STAGES[r.fall.stage], ago = r.fall.ago;
  const when = ago == null ? '' : r.fall.stage === 3 ? ` Crossed it ${sessions(ago)}.` : ` Lowest close: ${sessions(ago)}.`;
  return `<span class="sc-tag ${tone}" title="${esc(`${what}.${when}`)}">${esc(label)}</span>${r.fall.peers ? '<span class="sc-tag info" title="Most of its industry stopped falling clearly earlier">Industry holding up</span>' : ''}`;
}

/** The day `n` trading days ago, about (holidays aren't known). */
function sessionDay(n, now = Date.now()) {
  const d = new Date(now);
  for (let k = n; k > 0 || [0, 6].includes(d.getUTCDay());) { d.setUTCDate(d.getUTCDate() - 1); if (![0, 6].includes(d.getUTCDay())) k--; }
  return d.getTime() / 1000;
}
/** The warning about a jump that hasn't held yet. news: the week's big news; events: the event log's. */
export function jumpTag(r, news, events) {
  const j = r.fall?.jump;
  if (!j) return '';
  const day = sessionDay(j.ago), ev = events.find((e) => e.symbol === r.s && Math.abs(momentOf(e) - day) <= 3 * 86400), story = news?.find((n) => Math.abs(n.t - day) <= 2.5 * 86400);
  const why = ev?.name || story?.title;
  return `<span class="sc-tag down" title="${esc(`Rose ${pct(j.pct, 1)} in a day, ${sessions(j.ago)}, and hasn't closed at or above that price 5 days in a row since. Jumps like this often fade.${why ? ` ${why}` : ''}`)}">${why ? 'Jumped on news' : 'Jumped'} ${pct(j.pct, 0)}, not held</span>`;
}

const pct = (v, d = 2) => (v == null ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${fixed(Math.abs(v), d)}%`);
const whole = (v) => pct(v == null ? null : Math.round(v), 0); // no "−0%"
const cls = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : '');
export function fmtCap(m, cur = 'USD') {
  if (!m) return '—';
  if (cur !== 'USD') return new Intl.NumberFormat(locale, { style: 'currency', currency: cur, notation: 'compact', maximumFractionDigits: 1 }).format(m);
  if (m >= 1e12) return `$${fixed(m / 1e12, 2)}T`;
  if (m >= 1e9) return `$${fixed(m / 1e9, m >= 1e11 ? 0 : 1)}B`;
  return `$${(m / 1e6).toFixed(0)}M`;
}
const day = (ts) => new Date(ts * 1000).toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short' });

function tag(r, id) {
  const [label, tone] = Object.hasOwn(TAGS, id) ? TAGS[id] : [id, 'info'];
  let text = label, title = '';
  if (id === 'unusual-volume') text = t('sc.tag.vol', { x: fixed(r.rv, 1) });
  if (id === 'gap-up' || id === 'gap-down') text = t('sc.tag.gap', { pct: pct(r.gap, 1) });
  if (id === 'earnings' && r.er) { text = t('sc.tag.earningsOn', { date: day(r.er) }); title = t('sc.tag.earningsTitle'); }
  if (id === 'golden-cross' || id === 'death-cross') title = r.cross?.daysAgo === 0 ? t('sc.tag.today') : t('sc.tag.sessionsAgo', { n: r.cross?.daysAgo });
  return `<span class="sc-tag ${tone}"${title ? ` title="${esc(title)}"` : ''}>${esc(text)}</span>`;
}

/**
 * Rows that pass an idea and the filters, sorted. Exported for tests. fx: dollars per unit of the
 * market caps' currency (the size filter is in dollars); null when unknown, which skips that filter.
 */
export function applyScreen(rows, { idea = 'gainers', cap = 0, vol = 0, sector = '', ind = '', stage = '', part = '', tech = false, priceMin = 0, fx = 1 } = {}, sort = null) {
  const def = idea === 'chain' ? THEME_IDEA : IDEAS.find((x) => x.id === idea) || IDEAS[0];
  const [key, dir] = sort || def.sort;
  const val = (r) => (key === 'gapAbs' ? Math.abs(r.gap ?? 0) : key === 'stage' || (key === 'sig' && def.id === 'fallen') ? r.fall?.stage : key === 'sig' ? r.sig.length : key === 'part' ? r.place?.label : key === 'stand' ? STAND_ORDER.indexOf(r.stand) : key === 'news' ? r.demand ?? null : r[key]), chain = (r) => def.id !== 'chain' || (!!r.place && (part ? r.place.part === part : tech || !r.place.tech));
  return rows
    .filter((r) => (!cap || fx == null || (r.m || 0) * fx >= cap) && ((r.av ?? r.v) || 0) >= vol && (!sector || r.sec === sector) && (!ind || r.ind === ind) && (def.id !== 'fallen' || stage === '' || r.fall?.stage === Number(stage)) && (r.p || 0) >= priceMin && def.filter(r) && chain(r))
    .sort((a, b) => {
      const x = val(a), y = val(b);
      if (x == null && y == null) return 0;
      if (x == null) return 1; // missing values last, whatever the direction
      if (y == null) return -1;
      return typeof x === 'string' ? dir * x.localeCompare(y) : dir * (x - y) || (def.id === 'fallen' ? (b.m || 0) - (a.m || 0) : 0);
    });
}

const ROWS = 300;
const STAND_ORDER = Object.keys(STANDS).reverse();
const NOTES = {
  theme: 'A list to research, not stocks to buy: it is hand-made, and what is connected also falls together. In tests on large US stocks, those strongest over a year did only a little better than the rest in the next one.',
  shock: 'Found from prices alone. In a test on 2010–2017 the clearest such days were real news (the US downgrade, Brexit, the 2016 election), but buying what rose that day didn\'t pay: a month later it stood no better than the market.',
  jumps: 'In a test on large US stocks of 2009–2017, a stock that jumped or dropped this much did better than the market a month later about half the time. The headline is the one most outlets had, which isn\'t always the reason.',
};
const FALLEN_NOTE = 'A watchlist, not a buy signal. When tested on the 100 most traded US stocks of 2010–2017, every stage did about the same: roughly 60% stood higher three months later, and 43–50% first fell 10% or more.';

export class Screener {
  constructor({ onPick, getActiveSymbol }) {
    this.onPick = onPick;
    this.getActiveSymbol = getActiveSymbol;
    this.el = $('#screener');
    this.body = $('#sc-body');
    this.data = null;
    this.timer = null;
    this.selected = -1;
    this.shown = [];
    this.all = [];
    this.limit = ROWS; // rows drawn; "Show all" lifts it until the market or idea changes
    const saved = store.get('screener', {});
    this.state = { market: 'us', idea: 'gainers', cap: 2e9, vol: 5e5, sector: '', priceMin: 0, ...saved };
    if (!MARKETS.some(([k]) => k === this.state.market)) this.state.market = 'us';
    this.news = new StockNews(() => this.paintSoon(1500));
    this.reasons = new MoveReasons(() => this.paintSoon(800));
    // "Big themes" has filters of its own; it was one of the Stocks tab's ideas before.
    const old = this.state.idea === 'chain' ? { theme: this.state.theme, tech: this.state.tech } : {};
    if (this.state.idea === 'chain') { this.state.idea = 'gainers'; if (this.state.tab === 'stocks') this.state.tab = 'themes'; }
    this.state.themes = { ...THEME_FILTERS, theme: '', part: '', tech: false, order: '', sorts: {}, ...old, ...(this.state.themes || {}) };
    this.themes = null; // what /api/screener/themes said
    this.sort = null; // column clicked by the user (else the idea's own order)

    // The Crypto tab has a body of its own, so each tab keeps its place.
    this.state.futures = { ...(this.state.futures || {}) };
    const cryptoBody = document.createElement('div');
    cryptoBody.className = 'sc-body';
    cryptoBody.hidden = true;
    this.body.after(cryptoBody);
    this.crypto = new CryptoScreener({ body: cryptoBody, onPick, getActiveSymbol, state: this.state.futures, save: () => this.save(), onMarket: () => this.renderSub() });
    this.tabs = document.createElement('div');
    this.tabs.className = 'st-tabs';
    this.tabs.setAttribute('role', 'tablist');
    this.tabs.innerHTML = '<button role="tab" data-sctab="stocks">Stocks</button><button role="tab" data-sctab="futures">Crypto</button><button role="tab" data-sctab="themes" title="News that moves several industries at once (AI, war, oil, a drug result…): what it helps, what it hurts, and days that stand out by themselves">Big themes</button>';
    this.el.querySelector('.ed-title').after(this.tabs);
    this.tabs.addEventListener('click', (e) => {
      const tab = e.target.closest('[data-sctab]')?.dataset.sctab;
      if (!tab || tab === this.state.tab) return;
      this.state.tab = tab;
      this.save();
      this.showTab();
    });

    this.el.querySelector('#sc-close').addEventListener('click', () => this.close());
    this.el.addEventListener('click', (e) => this.onClick(e));
    this.el.addEventListener('change', (e) => this.onChange(e));
    this.el.addEventListener('input', (e) => { if (e.target.dataset?.f === 'q') this.onChange(e); });
    this.el.addEventListener('keydown', (e) => this.onKey(e));
    const handle = this.el.querySelector('.ed-resize');
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const move = (ev) => this.setHeight(window.innerHeight - ev.clientY - 28);
      const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.dispatchEvent(new Event('resize')); };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });
    this.setHeight(store.get('screenerHeight', 430), false);
    this.renderSub();
  }

  get onThemes() { return this.state.tab === 'themes'; }
  /** The filters of the open tab, and its market. */
  get filters() { return this.onThemes ? this.state.themes : this.state; }
  get market() { return this.onThemes ? 'us' : this.state.market; }
  /** The order of "Big themes": the one picked for this kind of view, else its usual one. */
  get themeSort() { return this.filters.sorts[this.view.kind] || VIEW_SORTS[this.view.kind]; }

  /** Draws again in a moment, but not under an open list. */
  paintSoon(ms) {
    this.newsPaint ||= setTimeout(() => {
      this.newsPaint = null;
      if (document.querySelector('.ts-menu')) this.paintSoon(1000); else if (this.state.tab !== 'futures') this.render();
    }, ms);
  }

  /** The title bar's note: which market, and how to use the table. */
  renderSub() {
    const sub = this.el.querySelector('.sc-sub');
    const m = this.market;
    if (sub && this.onThemes) { sub.textContent = 'What moves several industries at once · click a row to open its chart'; return; }
    if (sub && this.state.tab === 'futures') { sub.textContent = `USDT and USDC ${this.state.futures.market === 'spot' ? 'spot pairs' : 'perpetual futures'} · ${t('sc.subHint')}`; return; }
    if (sub) sub.textContent = m === 'us' ? t('app.sc.sub') : `${marketName(m)} · ${t('sc.subHint')}`;
  }

  showScanning() {
    const m = this.market;
    this.body.innerHTML = m === 'us'
      ? `<div class="st-empty"><b>${t('sc.scanning')}</b><span>${t('sc.scanningBody')}</span></div>`
      : `<div class="st-empty"><b>${esc(marketName(m))}</b><span>${esc(t('hm.loadingMarket', { market: marketName(m) }))}</span></div>`;
  }

  get isOpen() { return !this.el.hidden; }

  setHeight(h, save = true) {
    const height = Math.round(Math.max(220, Math.min(window.innerHeight * 0.85, h)));
    this.el.style.height = `${height}px`;
    if (save) store.set('screenerHeight', height);
  }

  async open() {
    this.el.hidden = false;
    document.body.classList.add('screener-open');
    window.dispatchEvent(new Event('resize'));
    // Stocks need the app's server, so a website opens on crypto until a tab is picked.
    const mode = await dataMode();
    if (!this.state.tab) this.state.tab = mode === 'server' ? 'stocks' : 'futures';
    if (this.isOpen) this.showTab();
  }

  async showTab() {
    const futures = this.state.tab === 'futures';
    this.tabs.querySelectorAll('[data-sctab]').forEach((b) => {
      b.classList.toggle('on', b.dataset.sctab === this.state.tab);
      b.setAttribute('aria-selected', String(b.dataset.sctab === this.state.tab));
    });
    this.body.hidden = futures;
    this.crypto.body.hidden = !futures;
    this.renderSub();
    clearTimeout(this.timer);
    if (futures) { this.crypto.start(); return; }
    this.crypto.stop();
    if ((await dataMode()) !== 'server') {
      this.body.innerHTML = `<div class="st-empty"><b>${t('sc.desktopOnly')}</b>
        <span>${t('sc.desktopOnlyBody')}</span></div>`;
      return;
    }
    Object.assign(this, { sort: null, limit: ROWS, selected: -1 });
    if (this.data && this.data.market !== this.market) this.data = null;
    if (this.data) this.render(); else this.showScanning();
    this.load();
  }

  close() {
    this.el.hidden = true;
    document.body.classList.remove('screener-open');
    clearTimeout(this.timer);
    this.crypto.stop();
    window.dispatchEvent(new Event('resize'));
  }

  toggle() { if (this.isOpen) this.close(); else this.open(); }

  async load() {
    clearTimeout(this.timer);
    const market = this.market;
    try {
      const r = await fetch(apiUrl(`api/screener?market=${encodeURIComponent(market)}`));
      const j = await r.json();
      if (market !== this.market) return; // another market was picked meanwhile (its load is under way)
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      this.data = j;
      this.render();
    } catch (e) {
      if (market !== this.market) return;
      if (!this.data) this.body.innerHTML = `<div class="st-empty"><b>${t('sc.loadError')}</b><span>${esc(e.message)}</span></div>`;
    }
    if (!this.isOpen || this.state.tab === 'futures') return;
    // Faster while the trend metrics are still being calculated.
    const busy = this.data && this.data.tech.done < this.data.tech.total;
    this.timer = setTimeout(() => this.load(), busy ? 15000 : 60000);
  }

  /** The closes before the picked event, to show every stock's move since; asked again while the metrics still come in. */
  async loadSince() {
    const ev = this.since, done = this.data?.tech.done;
    if (!ev || !done || this.sinceAsk === `${ev.id}|${momentOf(ev)}|${done}|${this.state.market}`) return;
    this.sinceAsk = `${ev.id}|${momentOf(ev)}|${done}|${this.state.market}`;
    const ask = this.sinceAsk;
    try {
      const r = await fetch(apiUrl(`api/screener/since?t=${momentOf(ev)}`)), j = await r.json();
      if (!r.ok) throw new Error(j.error);
      if (ask === this.sinceAsk) { this.base = j.base; this.baseOf = ev.id; this.render(); }
    } catch { if (ask === this.sinceAsk) this.sinceAsk = null; /* the next refresh asks again */ }
  }

  /** What the prices say about themes; asked again every 10 minutes, and while the closes still come in. */
  async loadThemes() {
    const key = `${this.data?.tech.done}|${Math.floor(Date.now() / 600000)}`;
    if (this.themesAsk === key) return;
    this.themesAsk = key;
    try {
      const r = await fetch(apiUrl('api/screener/themes')), j = await r.json();
      if (!r.ok) throw new Error(j.error);
      this.themes = j;
      this.render();
    } catch { if (this.themesAsk === key) later(() => { if (this.themesAsk === key) this.themesAsk = null; }, 15000); }
  }

  save() { store.set('screener', this.state); }

  onChange(e) {
    const k = e.target.dataset?.f;
    if (!k) return;
    if (k === 'market') {
      const m = e.target.value;
      Object.assign(this.state, { market: m, sector: '', ind: '', priceMin: 0 }, marketDefaults(m));
      this.save();
      this.sort = null;
      this.limit = ROWS;
      this.selected = -1;
      this.data = null;
      this.renderSub();
      this.showScanning();
      this.load();
      return;
    }
    if (this.onThemes) {
      const f = this.state.themes, v = e.target.value;
      f[k] = typeof THEME_FILTERS[k] === 'boolean' || k === 'tech' ? e.target.checked : typeof THEME_FILTERS[k] === 'number' ? Number(v) || 0 : v;
      if (k === 'sector') f.ind = '';
      this.save();
      this.selected = -1;
      this.render();
      return;
    }
    this.state[k] = k === 'sector' || k === 'ind' || k === 'stage' || k === 'since' ? e.target.value : Number(e.target.value) || 0;
    if (k === 'sector') this.state.ind = '';
    if (k === 'since') this.sort = e.target.value && e.target.value !== 'none' && !['evup', 'evdown'].includes(this.state.idea) ? ['se', -1] : null;
    if (k === 'cap') delete this.state.capBefore;
    this.save();
    this.selected = -1;
    this.render();
  }

  onClick(e) {
    const idea = e.target.closest('[data-idea]');
    if (idea) { this.setIdea(idea.dataset.idea); this.sort = null; this.limit = ROWS; this.selected = -1; this.save(); this.render(); return; }
    const sector = e.target.closest('[data-sector]');
    if (sector) { this.state.sector = this.state.sector === sector.dataset.sector ? '' : sector.dataset.sector; this.state.ind = ''; this.save(); this.render(); return; }
    const view = e.target.closest('[data-view]');
    if (view) { this.state.themes.theme = view.dataset.view; this.state.themes.part = ''; this.sort = null; this.limit = ROWS; this.selected = -1; this.save(); this.render(); return; }
    const part = e.target.closest('[data-part]');
    if (part) { this.state.themes.part = this.state.themes.part === part.dataset.part ? '' : part.dataset.part; this.limit = ROWS; this.selected = -1; this.save(); this.render(); return; }
    const by = e.target.closest('[data-by]');
    if (by) { this.sortThemes(by.dataset.by, Number(by.dataset.dir)); return; }
    if (e.target.closest('[data-reset]')) { Object.assign(this.state.themes, THEME_FILTERS, { part: '' }); this.limit = ROWS; this.selected = -1; this.save(); this.render(); return; }
    if (e.target.closest('[data-more]')) { this.limit = Infinity; this.render(); return; }
    const copy = e.target.closest('[data-copy]');
    if (copy) { this.copySymbols(copy); return; }
    const th = e.target.closest('[data-sort]');
    if (th) {
      const key = th.dataset.sort;
      const cur = this.onThemes ? this.themeSort : this.sort || IDEAS.find((x) => x.id === this.state.idea).sort;
      const dir = cur[0] === key ? -cur[1] : key === 's' || key === 'sec' ? 1 : -1;
      if (this.onThemes) { this.sortThemes(key, dir); return; }
      this.sort = [key, dir];
      this.render();
      return;
    }
    const row = e.target.closest('[data-row]');
    if (row && !e.target.closest('a')) this.pick(Number(row.dataset.row));
  }

  sortThemes(key, dir) {
    this.filters.sorts = { ...this.filters.sorts, [this.view.kind]: [key, dir] };
    this.selected = -1;
    this.save();
    this.render();
  }

  /** An idea with a company size of its own sets that filter; leaving the idea puts the old one back. */
  setIdea(id) {
    const st = this.state, own = IDEAS.find((x) => x.id === id)?.cap;
    if (st.capBefore != null) { st.cap = st.capBefore; delete st.capBefore; }
    st.idea = id;
    if (own && st.cap < own) { st.capBefore = st.cap; st.cap = own; }
  }

  /** Copies every match's symbol (not just the drawn rows), one per line. */
  async copySymbols(btn) {
    const list = this.all.map((r) => r.s);
    if (!list.length) return;
    if (!(await copyText(list.join('\n'), btn))) return;
    btn.textContent = t('sc.copied', { n: list.length.toLocaleString(locale) });
    clearTimeout(this.copyTimer);
    this.copyTimer = setTimeout(() => { if (btn.isConnected) btn.textContent = t('sc.copy'); }, 1500);
  }

  onKey(e) {
    if (!e.target.closest('.sc-table-wrap') || !this.shown.length) return;
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    e.stopPropagation();
    const next = Math.max(0, Math.min(this.shown.length - 1, this.selected + (e.key === 'ArrowDown' ? 1 : -1)));
    this.pick(next);
  }

  pick(i) {
    const r = this.shown[i];
    if (!r) return;
    this.selected = i;
    this.body.querySelectorAll('[data-row]').forEach((el) => el.classList.toggle('active', Number(el.dataset.row) === i));
    this.body.querySelector(`[data-row="${i}"]`)?.scrollIntoView({ block: 'nearest' });
    // Holding an arrow key flips through rows quickly; load the chart once it settles.
    clearTimeout(this.pickTimer);
    this.pickTimer = setTimeout(() => this.onPick(`YAHOO:${r.s}`), 120);
  }

  /** "Big themes": what there is to look at, then the parts of the picked one and what to know about it. */
  chainHtml(d, log, count) {
    const v = this.view, on = this.filters.part, parts = partsOf(d.rows.filter((r) => r.m >= (this.filters.cap || 0)), v), picked = parts.find((p) => p.id === on);
    const dayText = (x) => new Date(`${x}T00:00:00Z`).toLocaleDateString(locale, { timeZone: 'UTC', day: 'numeric', month: 'short' }), some = (l) => l.slice(0, 2).map((g) => esc(g.g)).join(', ');
    const card = (x) => {
      const sel = x.id === v.id;
      let name = esc(x.label), a = '', b = '', tip = '';
      if (x.kind === 'shock') {
        const up = x.shock.groups.filter((g) => g.up), down = x.shock.groups.filter((g) => !g.up).reverse();
        name = `${dayText(x.shock.d)}: ${x.shock.n} industries moved`;
        a = up.length ? `<i class="up">▲</i> ${some(up)}` : ''; b = down.length ? `<i class="down">▼</i> ${some(down)}` : ''; tip = 'A day on which several industries moved far more than usual against the market';
      } else if (x.kind === 'jumps') { a = 'Drug results, buyouts, contracts'; b = 'Last 20 sessions'; tip = 'Stocks worth $2B or more that rose or fell 10% or more in a day, at least 5 times their usual move'; } else {
        const p = x.pulse, now = p && Math.abs(p.times) >= ACTIVE;
        a = p ? `1 month <i class="${cls(Math.round(p.month))}">${whole(p.month)}</i> vs market` : '…'; b = p ? (now ? `<b class="sc-now">Moving now</b>` : 'Nothing unusual') : ''; tip = `${x.theme.about}.${p ? ` Its leaders' month against the market is ${Math.abs(p.times)} times its usual size.` : ''}`;
      }
      return `<button data-view="${esc(x.id)}" class="${sel ? 'on' : ''}" aria-pressed="${sel}" title="${esc(tip)}"><b>${name}</b><span>${a}</span><span>${b}</span></button>`;
    };
    let note = '';
    if (v.kind === 'shock') {
      const near = log.items.find((e) => !e.symbol && Math.abs(Date.parse(e.date) - Date.parse(v.shock.d)) <= 86400000), s = this.reasons.get(v.id);
      note = near ? `<b>In your event log:</b> ${esc(near.name)} (${esc(near.date)}). ` : s ? `<b>Most reported that day:</b> <a href="${esc(s.link)}" target="_blank" rel="noopener">${esc(s.title)}</a> (${esc(s.source)}). ` : '';
    } else if (v.kind === 'theme') note = `${esc(v.theme.about)}. `;
    if (picked) note = `<b>${esc(picked.label)}:</b> ${esc(picked.why)}. ${note}`;
    const busy = !this.themes ? 'Reading a year of prices…' : this.themes.done < Math.min(200, this.themes.total) ? 'Still reading prices: days that stand out and links appear in a few minutes.' : '';
    return `<div class="sc-views" role="group" aria-label="Themes">${this.views.map(card).join('')}</div>
      <div class="sc-chain${v.kind === 'theme' ? ' flow' : ''}" role="group" aria-label="Who it reaches">${parts.map((p) => `<button data-part="${esc(p.id)}" class="${p.id === on ? 'on' : ''}" aria-pressed="${p.id === on}" title="${esc(`${p.why}. The figures are the middle stock's.`)}"><b>${esc(p.label)}${v.kind === 'theme' && p.hurt ? ' <em>usually hurt</em>' : ''}</b><span>${p.n} stock${p.n === 1 ? '' : 's'}</span>${p.figures.map(([k, x]) => `<span>${k} <i class="${cls(Math.round(x))}">${whole(x)}</i></span>`).join('')}</button>`).join('')}</div>
      ${this.themeBar(d, count)}
      <div class="sc-note">${busy ? `${busy} ` : ''}${note}${NOTES[v.kind]}</div>`;
  }

  /** Sort buttons and filters. */
  themeBar(d, count) {
    const f = this.filters, v = this.view, theme = v.kind === 'theme', [key, dir] = this.themeSort, here = d.rows.filter((r) => r.place);
    const pick = (k, label, list, tip = label) => `<select class="select" data-f="${k}" aria-label="${esc(label)}" title="${esc(tip)}">${list.map(([x, l]) => `<option value="${esc(x)}"${String(f[k]) === String(x) ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
    const check = (k, label, tip) => `<label class="sc-check" title="${esc(tip)}"><input type="checkbox" data-f="${k}"${f[k] ? ' checked' : ''}> ${esc(label)}</label>`;
    const counted = (k, rows) => { const n = new Map(); for (const r of rows) if (r[k]) n.set(r[k], (n.get(r[k]) || 0) + 1); if (f[k] && !n.has(f[k])) n.set(f[k], 0); return [...n].sort((a, b) => a[0].localeCompare(b[0])); };
    const changed = f.part || Object.keys(THEME_FILTERS).some((k) => f[k] !== THEME_FILTERS[k]);
    return `<div class="pl-sort sc-sortbar" role="group" aria-label="Sort"><span>Sort</span>${SORT_BUTTONS[v.kind].map(([k, x, label]) => `<button data-by="${k}" data-dir="${x}" aria-pressed="${k === key && x === dir}">${label}</button>`).join('')}<span class="spacer"></span><span>Themes</span>${pick('order', 'Order of the themes', CARD_ORDERS)}</div>
      <div class="sc-filters sc-themefilters">
        <input type="search" class="sc-find" data-f="q" value="${esc(f.q)}" placeholder="Ticker or name" aria-label="Ticker or name" autocomplete="off" spellcheck="false">
        ${pick('effect', 'Effect', theme ? [['', 'Helped and hurt'], ['up', 'Usually helped'], ['down', 'Usually hurt']] : [['', 'Rose and fell'], ['up', 'Only those that rose'], ['down', 'Only those that fell']])}
        ${theme ? pick('from', 'Where a stock comes from', [['', 'Listed and found'], ['list', 'Only the theme\'s list'], ['found', 'Only found from prices']]) : ''}
        ${v.kind === 'jumps' ? pick('why', 'Kind of news', [['', 'Any news'], ...NEWS_KINDS.map(([id, label]) => [id, label])], 'The kind of news in the headline. Headlines are looked up for the first 40 stocks') : pick('stand', 'Where the price stands', [['', 'Any trend'], ...Object.entries(STANDS).map(([id, x]) => [id, x[0]])])}
        ${pick('sector', t('sc.sectorLabel'), [['', t('sc.allSectors')], ...counted('sec', here).map(([x, n]) => [x, `${sectorName(x)} (${n})`])])}
        ${pick('ind', 'Industry', [['', 'All industries'], ...counted('ind', here.filter((r) => !f.sector || r.sec === f.sector)).map(([x, n]) => [x, `${x} (${n})`])])}
        ${pick('cap', t('sc.capLabel'), CAPS)}
        ${pick('vol', t('sc.volLabel'), VOLS)}
        ${theme ? check('strong', 'Strong link only', 'Only stocks whose price really followed the theme, or went against it: a link of 40 or more, either way') : ''}
        ${theme ? check('told', 'In the news', 'Only stocks with a headline about this theme in the last week. Read for the first 60 stocks, one after the other') : ''}
        ${v.id === 'ai' ? check('tech', 'Also the chip and computer companies', 'The names everyone knows, hidden at first') : ''}
        <label class="sc-price">${t('sc.priceMin')} <input type="number" min="0" step="1" data-f="priceMin" value="${Number(f.priceMin) || ''}" placeholder="0"></label>
        ${changed ? '<button class="sc-stat link" data-reset>Reset filters</button>' : ''}
        ${count}
      </div>`;
  }

  /** The picked view, its rows' places and the headlines it needs. */
  placeRows(d) {
    this.views = viewsOf(this.themes, this.filters.order);
    this.view = this.views.find((x) => x.id === this.filters.theme) || this.views.find((x) => x.kind === 'theme');
    placeAll(d.rows, this.view, this.themes, new Date(sessionDay(0) * 1000).toISOString().slice(0, 10));
    const y = yearOf(d.rows.filter((r) => r.m >= 2e9)), v = this.view;
    for (const r of d.rows) if (r.place) { r.stand = standOf(r, y); r.demand = this.news.get(r.s) && v.theme ? themeNews(this.news.get(r.s), v.theme).length : null; const x = v.kind === 'jumps' && this.reasons.get(`${r.s} ${r.jd}`); r.why = x ? reasonKind(x.title)?.[0] || '' : null; }
  }

  render() {
    const d = this.data;
    if (!d || !this.isOpen) return;
    const chain = this.onThemes, st = chain ? { ...this.state.themes, idea: 'chain', market: 'us' } : this.state;
    if (d.market && d.market !== st.market) return; // the other tab's market: its own is being read
    const log = logged();
    this.since = chain ? null : activeEvent(log.items, st.since, st.idea);
    const base = this.since && this.baseOf === this.since.id ? this.base : null;
    for (const r of d.rows) {
      const [before, first] = base?.[r.s] || [];
      r.se = before > 0 && r.p > 0 ? (r.p / before - 1) * 100 : null;
      r.ef = before > 0 && first > 0 ? (first / before - 1) * 100 : null;
    }
    if (!this.since && this.sort?.[0] === 'se') this.sort = null;
    this.loadSince();
    if (chain) { this.placeRows(d); this.loadThemes(); }
    const view = chain ? this.view : null;
    const columns = chain ? VIEW_COLUMNS[view.kind] : this.since ? COLUMNS.toSpliced(3, 0, ['se', 'Since event']) : COLUMNS;
    const rows = applyScreen(d.rows, { ...st, fx: d.fx === undefined ? 1 : d.fx }, chain ? this.themeSort : this.sort), some = chain ? rows.filter((r) => fitsTheme(r, view, st)) : rows;
    const all = chain ? some.filter((r) => heardOf(r, view, st)) : some;
    const capCur = d.capCur || 'USD';
    this.all = all;
    this.shown = all.slice(0, this.limit);
    if (st.idea === 'fallen' && (st.market === 'us')) this.news.want(this.shown.slice(0, 80).map((r) => r.s));
    if (chain) { // what the filters on news would leave out is still read
      if (view.kind !== 'jumps') this.news.want(some.slice(0, 60).map((r) => r.s));
      const ask = view.kind === 'jumps' ? some.slice(0, 40).map((r) => ({ key: `${r.s} ${r.jd}`, q: searchFor(r.s, r.n), day: r.jd, pick: (l) => pickStock(l, r.s, r.n, r.day > 0) }))
        : view.kind === 'shock' ? [{ key: view.id, q: 'stock market', day: view.shock.d, pick: (l) => l.find((x) => x.outlets >= 2) || l[0] || null }] : [];
      this.reasons.want(ask);
    }
    const news = (r) => (st.idea === 'fallen' || chain ? bigNews(this.news.get(r.s), r.s, r.n) : null);
    const sort = chain ? this.themeSort : this.sort || IDEAS.find((x) => x.id === st.idea).sort;
    const sectors = [...new Set(d.rows.map((r) => r.sec).filter(Boolean))].sort();
    const inds = new Map(); // the industries of the picked sector, with their number of stocks
    for (const r of d.rows) if (r.ind && (!st.sector || r.sec === st.sector)) inds.set(r.ind, (inds.get(r.ind) || 0) + 1);
    if (st.ind && !inds.has(st.ind)) inds.set(st.ind, 0);
    const fallen = st.idea === 'fallen';
    const active = this.getActiveSymbol?.();
    const i = d.insights;
    const breadth = i.up + i.down ? Math.round((i.up / (i.up + i.down)) * 100) : 50;
    const option = (list, cur) => list.map(([v, l]) => `<option value="${v}"${Number(cur) === v ? ' selected' : ''}>${l}</option>`).join('');
    const sectorChip = (s) => `<button class="sc-sector${st.sector === s.sec ? ' on' : ''}" data-sector="${esc(s.sec)}" title="${esc(t('sc.sectorTitle', { up: s.up, down: s.down }))}">
        ${esc(sectorName(s.sec))} <b class="${cls(s.change)}">${pct(s.change)}</b></button>`;
    const cell = (r, key) => {
      switch (key) {
        case 's': {
          const code = tileCode(r.s, st.market);
          return `<td class="sc-sym" title="${esc([code !== r.s && r.s, r.n, r.sec && sectorName(r.sec), r.ind].filter(Boolean).join(' · '))}"><b>${esc(code)}</b><span>${esc(r.n || '')}</span></td>`;
        }
        case 'p': return `<td>${r.p != null ? r.p.toLocaleString(locale, { maximumFractionDigits: r.p < 1 ? 4 : 2, minimumFractionDigits: 2 }) : '—'}</td>`;
        case 'day': case 'after': case 'peers': case 'se': case 'c': case 'd50': case 'd200': case 'h52': case 'r1m': case 'y1': return `<td class="${cls(r[key])}">${pct(r[key])}</td>`;
        case 'rv': return `<td class="${r.rv >= 2 ? 'hot' : ''}">${r.rv != null ? `${fixed(r.rv, 2)}×` : '—'}</td>`;
        case 'v': return `<td>${r.v != null ? formatVolume(r.v) : '—'}</td>`;
        case 'm': return `<td>${fmtCap(r.m, capCur)}</td>`;
        case 'rsi': return `<td class="${r.rsi > 70 ? 'down' : r.rsi < 30 ? 'up' : ''}">${r.rsi != null ? r.rsi.toFixed(0) : '—'}</td>`;
        case 'part': { const x = r.place; return `<td class="sc-part" title="${esc(x.does)}"><b>${esc(x.label)}</b><span>${esc(x.does)}</span></td>`; }
        case 'link': return `<td class="${Math.abs(r.link) >= LINKED ? 'sc-strong' : 'muted'}">${r.link == null ? '—' : String(r.link).replace('-', '−')}</td>`;
        case 'jd': return `<td>${new Date(`${r.jd}T00:00:00Z`).toLocaleDateString(locale, { timeZone: 'UTC', day: 'numeric', month: 'short' })}</td>`;
        case 'why': { const x = this.reasons.get(`${r.s} ${r.jd}`), k = x && reasonKind(x.title); return `<td class="sc-why">${x ? `${k ? `<span class="sc-tag info">${esc(k[1])}</span> ` : ''}<a href="${esc(x.link)}" target="_blank" rel="noopener" title="${esc(`${x.title} (${x.source})`)}">${esc(x.title)}</a>` : x === null ? '<span class="muted">No headline found</span>' : '<span class="muted">…</span>'}</td>`; }
        case 'stand': { const x = STANDS[r.stand]; return `<td class="sc-left">${x ? `<span class="sc-tag ${x[1]}" title="${esc(x[2])}">${x[0]}</span>` : '—'}</td>`; }
        case 'news': { const n = view.theme ? themeNews(this.news.get(r.s), view.theme) : []; return `<td class="sc-left">${n.length ? `<span class="sc-tag up" title="${esc(n.slice(0, 4).map((x) => `${x.title} (${x.source})`).join('\n'))}">About this theme</span>` : ''}${newsTag(news(r)) || (this.news.get(r.s) && !n.length ? '<span class="muted">—</span>' : '')}</td>`; }
        case 'sec': return `<td class="sc-sec">${esc(sectorName(r.sec))}</td>`;
        case 'sig': return `<td class="sc-tags">${eventTag(r, this.since, EVENT_MOVE)}${log.own.has(r.s) ? `<span class="sc-tag info" title="${esc(`${log.own.get(r.s).name} (${log.own.get(r.s).date}, event log)`)}">${esc(TYPES[log.own.get(r.s).type])}</span>` : ''}${fallen && r.fall ? fallTags(r) + jumpTag(r, news(r), log.items) + newsTag(news(r)) : ''}${r.sig.slice(0, fallen ? 1 : this.since ? 2 : 3).map((id) => tag(r, id)).join('')}</td>`;
        default: return '<td></td>';
      }
    };
    // Keep the table's scroll position and keyboard focus across refreshes.
    const oldWrap = this.body.querySelector('.sc-table-wrap');
    const scroll = oldWrap?.scrollTop || 0;
    const focused = !!oldWrap && document.activeElement === oldWrap;
    const typing = document.activeElement?.matches('#sc-body [data-f=q]') ? document.activeElement : null, caret = typing?.selectionStart;
    const down = this.body.scrollTop;
    this.body.classList.toggle('themes', chain);
    const strips = ['.sc-ideas', '.sc-views', '.sc-chain'].map((x) => [x, this.body.querySelector(x)?.scrollLeft || 0]);
    const updated = instantText(d.updated, appZone(), locale, true);
    const techNote = d.tech.done < d.tech.total ? ` · ${t('sc.calcTrends', { done: d.tech.done.toLocaleString(locale), total: d.tech.total.toLocaleString(locale) })}` : '';
    const count = all.length > this.shown.length
      ? `${t('sc.matchesCapped', { n: all.length.toLocaleString(locale), max: this.shown.length })} <button class="sc-stat link" data-more>${t('sc.showAll')}</button>`
      : t('sc.matches', { n: all.length.toLocaleString(locale) });
    const counts = `<span class="muted sc-count">${count}</span>
        ${all.length ? `<button class="sc-stat link" data-copy title="${esc(t('sc.copyTitle', { n: all.length.toLocaleString(locale) }))}">${t('sc.copy')}</button>` : ''}
        <span class="spacer"></span>
        <span class="muted sc-updated">${d.limited ? `${t('sc.limited')} · ` : ''}${t('sc.updated', { time: updated })}${techNote}</span>`;
    this.body.innerHTML = `
      ${chain ? this.chainHtml(d, log, counts) : `<div class="sc-insights">
        <div class="sc-breadth" title="${esc(t('sc.breadthTitle'))}">
          <span class="up">${t('sc.up', { n: i.up.toLocaleString(locale) })}</span>
          <span class="sc-bar"><i style="width:${breadth}%"></i></span>
          <span class="down">${t('sc.down', { n: i.down.toLocaleString(locale) })}</span>
        </div>
        <span class="sc-stat" title="${esc(t('sc.above50Title'))}">${t('sc.above50')} <b>${i.above50 ?? '—'}%</b></span>
        <span class="sc-stat" title="${esc(t('sc.above200Title'))}">${t('sc.above200')} <b>${i.above200 ?? '—'}%</b></span>
        <button class="sc-stat link" data-idea="highs">${t('sc.highs')} <b class="up">${i.newHighs}</b></button>
        <button class="sc-stat link" data-idea="lows">${t('sc.lows')} <b class="down">${i.newLows}</b></button>
        <button class="sc-stat link" data-idea="unusual">${t('sc.idea.unusual')} <b>${i.unusualVolume}</b></button>
        <button class="sc-stat link" data-idea="earnings">${t('sc.idea.earnings')} <b>${i.earnings}</b></button>
      </div>
      <div class="sc-sectors">${i.sectors.slice(0, 4).map(sectorChip).join('')}<span class="sc-dots">…</span>${i.sectors.slice(-3).map(sectorChip).join('')}</div>
      <div class="sc-ideas" role="tablist">${IDEAS.map((x) => `<button data-idea="${x.id}" class="${x.id === st.idea ? 'on' : ''}" title="${esc(x.hint)}">${esc(x.label)}</button>`).join('')}</div>
      <div class="sc-filters">
        <select class="select" data-f="market" aria-label="${esc(t('hm.market'))}" title="${esc(t('hm.market'))}">${MARKETS.map(([k, name]) => `<option value="${k}"${k === st.market ? ' selected' : ''}>${esc(name)}</option>`).join('')}</select>
        <select class="select" data-f="cap" aria-label="${esc(t('sc.capLabel'))}">${option(CAPS, st.cap)}</select>
        <select class="select" data-f="vol" aria-label="${esc(t('sc.volLabel'))}">${option(VOLS, st.vol)}</select>
        <select class="select" data-f="sector" aria-label="${esc(t('sc.sectorLabel'))}"><option value="">${t('sc.allSectors')}</option>${sectors.map((s) => `<option value="${esc(s)}"${s === st.sector ? ' selected' : ''}>${esc(sectorName(s))}</option>`).join('')}</select>
        ${inds.size ? `<select class="select" data-f="ind" aria-label="Industry" title="Industry"><option value="">All industries</option>${[...inds.keys()].sort().map((x) => `<option value="${esc(x)}"${x === st.ind ? ' selected' : ''}>${esc(x)}</option>`).join('')}</select>` : ''}
        ${fallen ? `<select class="select" data-f="stage" aria-label="Stage" title="How far the fall has come"><option value="">All stages</option>${STAGES.map(([label], n) => `<option value="${n}"${String(st.stage ?? '') === String(n) ? ' selected' : ''}>${esc(label)}</option>`).reverse().join('')}</select>` : ''}
        ${log.items.length ? `<select class="select" data-f="since" aria-label="Move since an event" title="How far every stock went since an event of your event log (News, Event log). Events of the past year.">${eventOptions(log.items, st.since)}</select>` : ''}
        <label class="sc-price">${t('sc.priceMin')} <input type="number" min="0" step="1" data-f="priceMin" value="${Number(st.priceMin) || ''}" placeholder="0"></label>
        ${counts}
      </div>`}
      ${this.since ? `<div class="sc-note">${sinceText(this.since, all, base)}</div>` : ''}
      ${fallen ? `<div class="sc-note">${FALLEN_NOTE}</div>` : ''}
      <div class="sc-table-wrap" tabindex="0" aria-label="${esc(t('sc.tableLabel'))}">
        ${this.shown.length ? `<table class="sc-table">
          <thead><tr>${columns.map(([k, label, tip]) => `<th data-sort="${k}"${chain && ['part', 'stand', 'news', 'why'].includes(k) ? ' data-left' : ''}${tip ? ` title="${esc(tip)}"` : ''} class="${sort[0] === k ? `sorted ${sort[1] > 0 ? 'asc' : 'desc'}` : ''}">${label}</th>`).join('')}</tr></thead>
          <tbody>${this.shown.map((r, n) => `<tr data-row="${n}" class="${r.s === active ? 'current ' : ''}${n === this.selected ? 'active' : ''}">${columns.map(([k]) => cell(r, k)).join('')}</tr>`).join('')}</tbody>
        </table>` : `<div class="st-empty"><b>${t('sc.noMatch')}</b><span>${t('sc.noMatchHint')}</span></div>`}
      </div>`;
    const wrap = this.body.querySelector('.sc-table-wrap');
    wrap.scrollTop = scroll;
    this.body.scrollTop = down;
    if (focused) wrap.focus({ preventScroll: true });
    for (const [x, left] of strips) if (left) { const el = this.body.querySelector(x); if (el) el.scrollLeft = left; }
    if (typing) { const el = this.body.querySelector('[data-f=q]'); el?.focus({ preventScroll: true }); el?.setSelectionRange(caret, caret); }
  }
}
