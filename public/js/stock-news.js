// Big news about single stocks: the mark in the Screener's "Fallen big names", and the alert for the watchlist.
// The headlines are the app's own per stock (/api/news?symbol=); what kind they are is read from their words, so a
// story can be missed or a small one marked. Information only.

import { apiUrl, dataMode } from './env.js';
import { esc, store } from './util.js';
import { later } from './background-timer.js';

const DAY = 86400, WEEK = 7 * DAY, KEEP_MS = 30 * 60000, GAP_MS = 700;
/** [id, label, the words]: the first that fits counts. */
export const NEWS_KINDS = [
  ['leader', 'CEO or leadership', /\b(ceo|cfo|coo|chief executive|chief financial|chairman|founder)\b.*\b(steps? down|resigns?|resignation|ousted|fired|appoint\w*|names?|named|returns?|rehir\w*|hires?|reinstat\w*|replac\w*|dies|quits?|successor|retir\w*|back)\b|\b(names?|appoints?|hires?|rehires?|fires?|ousts?|reinstates?|brings? back)\b.*\b(ceo|cfo|chief executive|chairman)\b/i],
  ['deal', 'Buyout or merger', /\b(acquires?|acquisition|acquired|merger|merges?|buyout|takeover|to buy .+ for|bid for|go(?:ing)? private|spin-?off|stake in)\b/i],
  ['buyback', 'Share buyback', /\b(buy-?backs?|share repurchase|repurchase program|stock split|special dividend)\b/i],
  ['probe', 'Investigation or lawsuit', /\b(investigat\w*|probe[sd]?|lawsuits?|sues?|sued|antitrust|subpoena\w*|fraud|recalls?|fined?|settle(?:s|ment)|doj|ftc|export (?:ban|curbs?|controls?|license))\b/i],
  ['drug', 'Drug or trial result', /\b(fda|ema|(?:phase|stage) (?:\d|i+)\w*|(?:late|mid|early)-stage|clinical|trial (?:results?|data|success|failure)|(?:drug|vaccine|therapy|treatment|pill|shot)\b.{0,60}\b(?:trial|approv\w*|results?|data|effective|works|cuts?|reduc\w*|fails?|failed)|efficacy|placebo)\b/i],
  ['earnings', 'Earnings or guidance', /\b(earnings|quarterly results|results|revenue|guidance|outlook|forecasts?|profit warning|eps|beats? (?:estimates|expectations)|misses (?:estimates|expectations))\b/i],
  ['rating', 'Analyst rating', /\b(upgrad\w*|downgrad\w*|price target|initiates? coverage|overweight|underweight|outperform|underperform|(?:buy|sell|hold) rating)\b/i],
  ['win', 'Breakthrough or contract', /\b(breakthrough|(?:wins?|won|awarded|lands?|secures?|signs?)\b.{0,50}\b(?:contracts?|orders?|deal|agreement))\b/i],
];
export const LISTICLE = /\b(should you|is it time|stocks? to (?:buy|watch)|best .{0,20}stocks?|millionaire|here'?s (?:why|what|how)|prediction|could (?:soar|make)|ahead of|what to expect|preview|\d+ (?:stocks|reasons|things))\b/i;
export const kindOf = (title) => (LISTICLE.test(title) ? null : NEWS_KINDS.find(([, , re]) => re.test(title)) || null);

const DULL = new Set('the inc corp corporation company co group holdings holding international global united american national first general new advanced applied'.split(' '));
/** Whether a headline names the company: its ticker, or the first telling word of its name. */
export function names(title, symbol, name) {
  const words = String(name || '').toLowerCase().replace(/[^a-z0-9& ]+/g, ' ').split(/\s+/).filter((w) => w.length > 2), word = words.find((w) => !DULL.has(w)) || words[0], text = title.toLowerCase();
  const whole = (w) => new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`).test(text);
  return (symbol.length > 2 && new RegExp(`(^|[^A-Za-z0-9])${symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^A-Za-z0-9]|$)`).test(title)) || (!!word && whole(word)) || (words.length > 1 && DULL.has(words[0]) && text.includes(words.slice(0, 2).join(' ')));
}

/** The week's big news about a stock, newest first: [{ id, label, title, source, t, link, outlets }]. */
export function bigNews(stories, symbol, name, now = Date.now() / 1000) {
  const out = [];
  for (const s of stories || []) {
    const kind = now - s.t < WEEK && names(s.title, symbol, name) ? kindOf(s.title) : null;
    if (kind) out.push({ id: kind[0], label: kind[1], title: s.title, source: s.source, t: s.t, link: s.link, outlets: s.sources?.length || 1 });
  }
  return out.sort((a, b) => b.t - a.t);
}

const when = (t) => new Date(t * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
/** The tag for the most reported of them, with the headline in its hint. */
export function newsTag(list) {
  if (!list?.length) return '';
  const top = [...list].sort((a, b) => b.outlets - a.outlets || b.t - a.t)[0], more = list.filter((x) => x !== top).slice(0, 3);
  return `<span class="sc-tag info" title="${esc([`${top.title} (${top.source}, ${when(top.t)})`, ...more.map((x) => `${x.label}: ${x.title} (${x.source}, ${when(x.t)})`)].join('\n'))}">News: ${esc(top.label)}</span>`;
}

/** Reads stocks' headlines one after the other and keeps them for half an hour. */
export class StockNews {
  constructor(onNews) { this.onNews = onNews; this.kept = new Map(); this.queue = []; this.busy = false; }

  get(symbol) { return this.kept.get(symbol)?.stories || null; }

  /** list: the symbols wanted now, most important first; earlier wishes are dropped. */
  want(list, force = false) {
    this.queue = list.filter((s) => force || !(this.kept.get(s)?.t > Date.now() - KEEP_MS));
    return this.run();
  }

  async run() {
    if (this.busy) return;
    this.busy = true;
    let misses = 0;
    try {
      while (this.queue.length && misses < 4) {
        const s = this.queue.shift();
        try {
          const r = await fetch(apiUrl(`api/news?symbol=${encodeURIComponent(s)}`));
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          this.kept.set(s, { t: Date.now(), stories: (await r.json()).stories || [] });
          misses = 0;
          this.onNews?.(s);
        } catch { misses++; this.kept.set(s, { t: Date.now() - KEEP_MS + 120000, stories: this.get(s) || [] }); }
        await new Promise((ok) => { later(ok, GAP_MS); });
      }
    } finally { this.busy = false; }
  }
}

/** "Alert me about big news in my watchlist": looked for every 10 minutes while the app is open. */
export class NewsAlerts {
  /** stocks(): the watchlist's [{ s, n }]; show(symbol, news): tells the reader. */
  constructor({ stocks, show }) {
    Object.assign(this, { stocks, show });
    this.state = { on: false, since: 0, seen: [], ...store.get('newsAlerts', {}) };
    this.news = new StockNews((s) => this.look(s));
    later(() => this.tick(), 60000);
  }

  get on() { return this.state.on === true; }

  setOn(on) {
    this.state.on = on;
    if (on) this.state.since = Date.now() / 1000; // what is already out isn't news
    store.set('newsAlerts', this.state);
    if (on) this.check();
  }

  async tick() { if (this.on) await this.check(); later(() => this.tick(), 10 * 60000); }
  async check() { if ((await dataMode()) === 'server') await this.news.want(this.stocks().map((x) => x.s).slice(0, 60), true); }

  look(symbol) {
    if (!this.on) return;
    const x = this.stocks().find((w) => w.s === symbol), fresh = bigNews(this.news.get(symbol), symbol, x?.n).filter((n) => n.t > this.state.since && !this.state.seen.includes(n.link));
    if (!fresh.length) return;
    this.state.seen = [...this.state.seen, ...fresh.map((n) => n.link)].slice(-300);
    store.set('newsAlerts', this.state);
    this.show(symbol, fresh[0], fresh.length - 1);
  }
}
