// "Good to know" in My plans (option-plans.js): what else there is to know before buying an option. None of it counts
// as a sign: a test on past prices found no rule in it that could be trusted. A practice trade keeps what it said at
// the time (snapshot), so that a review can tell whether any of it helped. Node runs the first half in the unit test.

import { apiUrl, dataMode } from './env.js';
import { store } from './util.js';
import { cleanLog, labelOf, unixOf } from './event-moves.js';
import { isSold, kindOf } from './option-kinds.js';
import { LISTICLE, NEWS_KINDS, names } from './stock-news.js';

const DAY = 86400;
/** The kinds a plan looks for besides the Screener's: money borrowed or raised, and products, breakthroughs and contracts. */
export const PLAN_KINDS = [
  ...NEWS_KINDS.slice(0, 5),
  ['debt', 'Debt or raising money', /\b(debts?|(?:convertible|senior|secured) (?:notes?|bonds?)|notes offering|bond sale|borrow\w*|loans?|credit facility|refinanc\w*|(?:share|stock|equity|public) offering|at-the-market|dilut\w*|raises? \$|bankruptcy|chapter 11|going concern|default(?:s|ed)?)\b/i],
  NEWS_KINDS[5],
  ['tech', 'Product, breakthrough or contract', /\b(breakthrough|unveils?|launch(?:es|ed)?|new (?:chip|gpu|model|product|platform)|patent|fda|approv(?:al|es|ed)|contracts?|partnership|partners with|signs? .{0,40}(?:deal|agreement)|data cent(?:er|re))\b/i],
  ...NEWS_KINDS.slice(6, 7),
];

/** How much a price moved, as a yearly volatility (0.5 = 50%), over the last n closes; null with too few. */
export function moved(closes, n, perYear = 252) {
  const c = closes.slice(-n - 1).map((x) => x.c), r = c.slice(1).map((x, i) => Math.log(x / c[i])), m = r.reduce((s, x) => s + x, 0) / r.length;
  return r.length < n * 0.8 || r.length < 20 ? null : Math.sqrt(r.reduce((s, x) => s + (x - m) ** 2, 0) / (r.length - 1) * perYear);
}

const big = (v) => { const a = Math.abs(v), [d, u] = a >= 1e12 ? [1e12, ' trillion'] : a >= 1e9 ? [1e9, ' billion'] : [1e6, ' million'], x = a / d; return `$${x >= 100 ? x.toFixed(0) : x.toFixed(1)}${u}`; };
const pc = (v) => `${Math.round(Math.abs(v) * 100)}%`;
const many = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const dayText = (t, zone = 'America/New_York') => new Date(t * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: zone });
const ago = (t, now) => { const d = Math.floor((now - t) / DAY); return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`; };

/** The company's money in words: { tone, say, level: 'net cash' | 'light' | 'some' | 'heavy' } or null. A bank's debt is its business: no verdict. */
export function moneyOf(f) {
  if (f?.cash == null || f.debt == null) return null;
  const net = f.debt - f.cash, left = f.freeCash < 0 ? f.cash / -f.freeCash : null, foreign = f.currency !== 'USD' ? ` (in ${f.currency})` : '';
  const burn = f.freeCash == null ? '' : f.freeCash < 0 ? ` It spends ${big(f.freeCash)} a year more than it brings in${left < 10 ? `: its cash covers about ${left < 1 ? `${Math.max(1, Math.round(left * 12))} months` : many(Math.round(left), 'year')}` : ''}.` : ` It brings in ${big(f.freeCash)} a year more than it spends.`;
  const have = `${big(f.debt)} of debt and ${big(f.cash)} of cash${foreign}.`;
  if (/financial/i.test(f.sector)) return { tone: '', level: 'bank', say: `${have} For a bank or lender that is normal.` };
  if (net <= 0) return { tone: left != null && left < 1 ? 'bad' : 'good', level: 'net cash', say: `More cash than debt: ${have}${burn}` };
  const years = f.ebitda > 0 ? net / f.ebitda : Infinity, level = years > 4 ? 'heavy' : years > 2 ? 'some' : 'light';
  return { tone: level === 'heavy' || (left != null && left < 1) ? 'bad' : level === 'light' ? 'good' : '', level, say: `${{ heavy: 'Heavy debt', some: 'Some debt', light: 'Little debt for what it earns' }[level]}: ${have}${burn}` };
}

/** The next report seen from an option: { t, days, inside (before the expiry), sure } or null. */
export function reportOf(facts, expiry, now = Date.now() / 1000) {
  const r = facts?.report;
  return r ? { t: r.t, days: Math.max(0, Math.round((r.t - now) / DAY)), inside: r.t < unixOf(expiry) + 21 * 3600, sure: r.sure } : null;
}

/** What the alert says a week before a report that falls before the expiry, or null; told: the report day it was said for. */
export function reportSoon(p, facts, now = Date.now() / 1000) {
  const r = p.alert ? reportOf(facts, p.expiry, now) : null;
  if (!r?.inside || r.t < now || r.days > 7) return null;
  const day = new Date(r.t * 1000).toISOString().slice(0, 10);
  if (p.report && Math.abs(unixOf(p.report) - unixOf(day)) < 21 * DAY) return null; // the same report, its date moved
  return { day, text: `${labelOf(p.symbol)} reports its earnings ${r.sure ? 'on' : 'around'} ${dayText(r.t)}, before your ${p.strike} ${p.type === 'C' ? 'call' : 'put'} expires. Option prices often drop right after a report.` };
}

/** How dear the option is against how much its stock really moved: { level: 'dear' | 'normal' | 'cheap', iv, now, year } or null. */
export function dearness(iv, closes, coin) {
  const a = closes ? moved(closes, 63, coin ? 365 : 252) : null, b = closes ? moved(closes, 252, coin ? 365 : 252) : null;
  if (!(iv > 0) || a == null) return null;
  return { iv, now: a, year: b, level: iv > 1.2 * Math.max(a, b ?? 0) ? 'dear' : iv < 0.9 * Math.min(a, b ?? a) ? 'cheap' : 'normal' };
}

/** The news of the last 30 days a plan shows: one story per kind first, the most reported ones. */
export function planNews(stories, symbol, name, now = Date.now() / 1000, max = 5) {
  const out = [], seen = new Set();
  for (const s of stories || []) {
    if (!(now - s.t < 31 * DAY) || seen.has(s.title) || !names(s.title, symbol, name)) continue;
    const k = LISTICLE.test(s.title) ? null : PLAN_KINDS.find(([, , re]) => re.test(s.title));
    if (k) { seen.add(s.title); out.push({ id: k[0], label: k[1], title: s.title, link: s.link, source: s.source, t: s.t, outlets: s.outlets ?? s.sources?.length ?? 1 }); }
  }
  out.sort((a, b) => b.outlets - a.outlets || b.t - a.t);
  const first = out.filter((x, i) => out.findIndex((y) => y.id === x.id) === i);
  return [...first, ...out.filter((x) => !first.includes(x))].slice(0, max).sort((a, b) => b.t - a.t);
}

/** The event log's entries a plan shows: the stock's own of 60 days, and wars, central banks, trade and crises of 14. */
export function planEvents(items, symbol, now = Date.now() / 1000) {
  const wide = new Set(['war', 'bank', 'trade', 'crisis', 'politics']);
  return (items || []).map((e) => ({ ...e, at: e.t ?? unixOf(e.date) })).filter((e) => e.at <= now && ((e.symbol === symbol && now - e.at < 60 * DAY) || (wide.has(e.type) && now - e.at < 14 * DAY))).sort((a, b) => (b.symbol === symbol) - (a.symbol === symbol) || b.at - a.at).slice(0, 3);
}

/**
 * The rows: [{ id, label, tone ('good' | 'bad' | ''), say, tip }]. data: { facts, problem, peers, market } of /api/stock/facts, iv,
 * closes, versus and vix (daily closes); what isn't there yet is left out.
 */
export function readings(p, { data, iv, closes, versus, vix, coin }, now = Date.now() / 1000) {
  const sold = isSold(p), out = [], f = data?.facts, add = (id, label, say, tone = '', tip = '') => out.push({ id, label, tone, say, tip }), left = (unixOf(p.expiry) + 21 * 3600 - now) / DAY;
  const top = kindOf(p) === 'covered' && closes?.length >= 120 ? Math.max(...closes.slice(-252).map((x) => x.c)) : 0, under = top ? 1 - closes.at(-1).c / top : 0;
  if (under >= 0.3) add('fallen', 'Far under its high', `${pc(under)} under its high of the past year. A covered call keeps the rest of a fall and gives away a strong recovery.`, 'bad', 'In tests, covered calls on stocks that had fallen 30% did no better than holding them, and much worse when they recovered');
  const r = reportOf(f, p.expiry, now);
  if (r) add('report', 'Next report', `${r.sure ? '' : 'Around '}${dayText(r.t)}, ${r.days ? `in ${many(r.days, 'day')}` : 'today'}${r.sure ? '' : ' (not confirmed)'}. ${r.inside ? `Before this option expires.${sold ? ' The price can jump past your strike.' : left < 75 ? ' Short options often drop right after a report, even when you guess the direction right.' : ''}` : 'After this option expires.'}`, r.inside && (sold || left < 75) ? 'bad' : '');
  else if (f && !f.fund) add('report', 'Next report', 'No date known yet.');
  if (f?.reports.length) {
    const won = f.reports.filter((x) => x.actual > x.estimate).length, last = f.reports.at(-1), by = last.estimate ? (last.actual - last.estimate) / Math.abs(last.estimate) : 0;
    add('beats', 'Last reports', `Profit beat the estimates in ${won} of ${f.reports.length}. The latest was ${Math.abs(by) < 0.005 ? 'as expected' : `${Math.abs(by) > 1 ? 'far' : pc(by)} ${by > 0 ? 'better' : 'worse'} than expected`}.`, won === f.reports.length ? 'good' : won <= f.reports.length / 2 ? 'bad' : '', 'Most companies beat the estimates most of the time');
  }
  const m = moneyOf(f);
  if (m) add('money', 'Cash and debt', m.say, m.tone, 'From its latest quarterly figures');
  if (f?.growth != null || f?.margin != null) add('growth', 'Sales and profit', [f.growth != null ? `Sales ${f.growth >= 0 ? 'up' : 'down'} ${pc(f.growth)} in a year` : '', f.margin != null ? (f.margin >= 0 ? `keeps ${pc(f.margin)} of sales as profit` : 'loses money') : ''].filter(Boolean).join(', ').replace(/^./, (x) => x.toUpperCase()) + '.', f.growth < 0 || f.margin < 0 ? 'bad' : f.growth > 0.1 && f.margin > 0 ? 'good' : '');
  if (data && !f) add('problem', 'Company figures', data.problem ? `Couldn't be read: ${data.problem}` : 'None found for this symbol.');
  const d = dearness(iv, closes, coin);
  if (d) add('price', 'Option price', `${{ dear: 'Expensive', normal: 'About normal', cheap: 'On the cheap side' }[d.level]}${sold && d.level === 'dear' ? ', which is good for a seller' : ''}: priced for moves of ${pc(d.iv)} a year. It really moved ${pc(d.now)} in the last 3 months${d.year != null ? ` and ${pc(d.year)} in the last year` : ''}.`, d.level === 'normal' ? '' : (d.level === 'dear') === sold ? 'good' : 'bad');
  if (data?.peers?.n >= 4) { const b = data.peers; add('peers', 'Its industry', `${b.above} of its ${b.n} biggest rivals are above their 50-day average${b.above / b.n < 0.3 ? ': the whole industry is weak, not only this stock' : b.above / b.n > 0.6 ? ': the industry is doing better than a fallen stock in it' : ''}.`, '', `Above: ${b.up.join(', ') || 'none'}\nBelow: ${b.down.join(', ') || 'none'}`); }
  if (data?.market?.n >= 50) { const b = data.market, s = b.above / b.n; add('market', 'Big US stocks', `${Math.round(s * 100)} of every 100 are above their 50-day average: ${s < 0.3 ? 'most are weak' : s < 0.6 ? 'mixed' : 'most are strong'}.`, '', 'In tests, buying fallen big stocks while most others were weak too did better over 12 months than at other times. 2008 was the exception. Few cases: a hint, not a rule.'); }
  if (versus?.length >= 50) { const c = versus.map((x) => x.c), a = c.slice(-50).reduce((s, x) => s + x, 0) / 50, v = (c.at(-1) / a - 1); add('versus', labelOf(p.versus), `${pc(v)} ${v >= 0 ? 'above' : 'below'} its 50-day average.`); }
  if (vix?.length >= 120) { const c = vix.slice(-252).map((x) => x.c), v = c.at(-1), q = Math.round((c.filter((x) => x < v).length / c.length) * 100); add('fear', 'Market fear (VIX)', `${v.toFixed(0)}, higher than on ${q}% of days in the past year: ${v >= 30 ? 'high' : v >= 20 ? 'raised' : 'calm'}.`, '', 'How much movement the options on the S&P 500 are priced for. High fear makes all options dearer.'); }
  return out;
}

/** What was known when a practice order was placed, small enough to keep with the trade. */
export function snapshot(p, x, signs, news, events, now = Date.now() / 1000) {
  const r = reportOf(x.data?.facts, p.expiry, now), d = dearness(x.iv, x.closes, x.coin), share = (b) => (b?.n ? Math.round((b.above / b.n) * 100) : null), v = {
    signs: signs.length ? `${signs.filter((s) => s.ok).length} of ${signs.length}` : null, report: r ? r.days : null, reportInside: r ? Number(r.inside) : null, priced: d?.level ?? null, iv: d ? Math.round(d.iv * 100) : null, moved: d ? Math.round(d.now * 100) : null,
    money: moneyOf(x.data?.facts)?.level ?? null, growth: x.data?.facts?.growth != null ? Math.round(x.data.facts.growth * 100) : null, peers: share(x.data?.peers), market: share(x.data?.market), vix: x.vix?.length ? Math.round(x.vix.at(-1).c * 10) / 10 : null,
    news: [...new Set(news.map((n) => n.id))].join(' ') || null, events: [...new Set(events.map((e) => e.type))].join(' ') || null,
  };
  return Object.fromEntries(Object.entries(v).filter(([, y]) => y != null));
}

const NEWS_WORDS = '(earnings OR guidance OR debt OR offering OR launch OR breakthrough OR contract OR CEO OR lawsuit OR acquisition)';
/** A company's name as headlines write it: "NVIDIA Corporation" → "NVIDIA". */
export const plainName = (n) => String(n || '').replace(/[,.]/g, ' ').replace(/\b(inc|corp(?:oration)?|co|company|ltd|limited|plc|holdings?|group|n\s?v|s\s?a|adr|class [a-c]|common stock)\b.*$/i, '').replace(/["()]/g, '').trim();

/** Reads it all and keeps it: company facts for an hour, news for half an hour. */
export class PlanContext {
  /** price(symbol), closes(symbol): the plans' own; draw(): something new to show. */
  constructor({ price, closes, draw }) { Object.assign(this, { price, closes, draw }); this.data = new Map(); this.stories = new Map(); }

  factsOf(symbol) { return this.data.get(symbol)?.v || null; }

  async readFacts(symbol) {
    const have = this.data.get(symbol);
    if (have && Date.now() - have.t < (have.v?.facts ? 3600000 : 120000)) return;
    let v = have?.v || null;
    try {
      const r = await fetch(apiUrl(`api/stock/facts?symbol=${encodeURIComponent(symbol)}`)), j = await r.json();
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      v = j;
    } catch (e) { v ||= { problem: e.message }; }
    this.data.set(symbol, { t: Date.now(), v });
  }

  async readNews(symbol, coin) {
    const have = this.stories.get(symbol);
    if (have && Date.now() - have.t < (have.failed ? 120000 : 1800000)) return;
    const name = coin ? labelOf(symbol) : plainName(this.factsOf(symbol)?.facts?.name) || symbol, now = Math.floor(Date.now() / 1000), list = [];
    let failed = 0;
    for (const path of [`api/news/find?${new URLSearchParams({ q: `"${name}" ${NEWS_WORDS}`, from: String(now - 30 * DAY), to: String(now + 3600) })}`, ...(coin ? [] : [`api/news?symbol=${encodeURIComponent(symbol)}`])]) {
      try { const r = await fetch(apiUrl(path)); if (!r.ok) throw new Error(`HTTP ${r.status}`); list.push(...((await r.json()).stories || [])); } catch { failed++; }
    }
    this.stories.set(symbol, { t: Date.now(), name, failed: failed > 0, list: list.length || !have ? list : have.list });
  }

  /** Everything for one plan. */
  async want(p, coin) {
    if ((await dataMode()) !== 'server') return;
    await Promise.all([coin ? null : this.readFacts(p.symbol), this.price('^VIX')]);
    this.draw();
    await this.readNews(p.symbol, coin);
    this.draw();
  }

  news(symbol) { const s = this.stories.get(symbol); return s ? planNews(s.list, symbol, s.name) : null; }
  events(symbol) { return planEvents(cleanLog(store.get('events', null))?.items, symbol); }
  parts(p, iv, coin) { return { data: this.factsOf(p.symbol), iv, closes: this.closes(p.symbol), versus: this.closes(p.versus), vix: this.closes('^VIX'), coin }; }
  seen(p, iv, coin, signs) { return snapshot(p, this.parts(p, iv, coin), signs, this.news(p.symbol) || [], this.events(p.symbol)); }
}
export { ago, dayText };
