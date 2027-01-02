// The event log's figures (event-log.js): how far a price went after an event, from daily closes, and what
// similar events have in common. No browser-only imports: node runs this module in the unit test.
//
// An event: { id, name, type, date: 'YYYY-MM-DD', t: unix seconds or null, note, link, symbol }.
// With a time, moves count from the last close before that moment; without one, from the last close before that date.

import { tzOffset } from './tz.js';
import { closesEarly } from './us-session.js';

const DAY = 86400;
export const TYPES = Object.freeze({
  war: 'War or military action', bank: 'Central bank', trade: 'Trade and tariffs', politics: 'Politics', crisis: 'Financial crisis',
  crypto: 'Crypto', energy: 'Oil, gas and energy', tech: 'Breakthrough or product', leader: 'Company leadership', company: 'Other company news', health: 'Health or disaster', other: 'Other',
});
/** id → [label, days after the event]. d1 is the first close after it. */
export const SPANS = Object.freeze({ d1: ['First close', 1], w1: ['1 week', 7], m1: ['1 month', 30], m3: ['3 months', 91] });

export const dayOf = (t) => new Date(t * 1000).toISOString().slice(0, 10);
export const unixOf = (date) => Date.parse(`${date}T00:00:00Z`) / 1000;
export const isDate = (d) => typeof d === 'string' && /^(19|20)\d\d-\d\d-\d\d$/.test(d) && Number.isFinite(unixOf(d)) && dayOf(unixOf(d)) === d;

/** When a daily bar's close happened: midnight UTC for coins, else New York's close. */
export function closeTime(date, symbol) {
  const d = unixOf(date);
  if (/-USD$/.test(symbol)) return d + DAY;
  const wall = d + (/=F$/.test(symbol) ? 17 : closesEarly(d) ? 13 : 16) * 3600;
  return wall - (tzOffset('America/New_York', wall) ?? -5 * 3600);
}

/** Daily bars → [{ d: date, c: close }], finished days only, oldest first. */
export function closesOf(bars, symbol, now = Date.now() / 1000) {
  const out = [];
  for (const b of bars) {
    const d = dayOf(b.time);
    if (b.close > 0 && closeTime(d, symbol) <= now && !(out.length && out.at(-1).d >= d)) out.push({ d, c: b.close });
  }
  return out;
}

/**
 * { before, d1, w1, m1, m3, low, high, back } in % from the last close before the event; null where the time hasn't
 * come yet. low and high: the lowest and highest close of the first 30 days. back: after a lower first
 * close, the days until the price was where it had been (null while it isn't); 0 when the first close wasn't lower. null when the symbol has no price from just before the event.
 */
export function movesAfter(closes, symbol, ev, now = Date.now() / 1000) {
  const isBefore = (x) => (ev.t != null ? closeTime(x.d, symbol) <= ev.t : x.d < ev.date);
  let lo = 0, hi = closes.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (isBefore(closes[m])) lo = m + 1; else hi = m; }
  const k = lo - 1, start = unixOf(ev.date);
  if (k < 0 || start - unixOf(closes[k].d) > 10 * DAY) return null;
  const p = closes[k].c, pct = (c) => (c / p - 1) * 100, after = closes.slice(k + 1), last = after.length ? unixOf(after.at(-1).d) : 0;
  const out = { before: p, d1: after.length && unixOf(after[0].d) - start <= 10 * DAY ? pct(after[0].c) : null };
  for (const id of ['w1', 'm1', 'm3']) {
    const end = start + SPANS[id][1] * DAY, x = after.filter((a) => unixOf(a.d) <= end).at(-1);
    out[id] = x && (last >= end || now > end + 5 * DAY) ? pct(x.c) : null; // a weekend or holiday at the end: once the next close is there
  }
  const month = after.filter((a) => unixOf(a.d) <= start + 30 * DAY).map((a) => a.c);
  out.low = month.length ? pct(Math.min(...month)) : null;
  out.high = month.length ? pct(Math.max(...month)) : null;
  const again = after.find((a) => a.c >= p);
  out.back = !after.length ? null : after[0].c >= p ? 0 : again ? Math.round((unixOf(again.d) - start) / DAY) : null;
  return out;
}

/** What a list of moves has in common: { n, mid, up, min, max }, or null. */
export function typical(values) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b), n = v.length;
  if (!n) return null;
  return { n, mid: n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2, up: v.filter((x) => x > 0).length, min: v[0], max: v[n - 1] };
}

/**
 * Days of the last `days` with a move of at least 2% (or least(symbol)) and `times` the symbol's usual one, without an event on or next to
 * them: [{ d, moves: [{ s, pct }] }], newest first. prices: Map symbol → closesOf().
 */
export function bigMoves(prices, events, { now = Date.now() / 1000, days = 120, max = 10, times = 5, least = () => 2 } = {}) {
  const from = dayOf(now - days * DAY), near = new Set(), found = new Map();
  for (const e of events) for (const k of [-1, 0, 1, 2]) near.add(dayOf(unixOf(e.date) + k * DAY));
  for (const [s, c] of prices) {
    for (let i = c.length - 1; i > 30 && c[i].d >= from; i--) {
      const r = (c[i].c / c[i - 1].c - 1) * 100, usual = typical(Array.from({ length: 30 }, (_, j) => Math.abs(c[i - 1 - j].c / c[i - 2 - j]?.c - 1) * 100));
      if (Math.abs(r) >= least(s) && usual && Math.abs(r) >= times * usual.mid && !near.has(c[i].d)) found.set(c[i].d, [...(found.get(c[i].d) || []), { s, pct: r }]);
    }
  }
  return [...found].map(([d, moves]) => ({ d, moves: moves.sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct)) })).sort((a, b) => (a.d < b.d ? 1 : -1)).slice(0, max);
}

const NAMES = { BTC: 'BTC-USD', BITCOIN: 'BTC-USD', GOLD: 'GC=F', OIL: 'CL=F', SP500: '^GSPC', 'S&P500': '^GSPC', SPX: '^GSPC', NASDAQ: '^IXIC', NDX: '^NDX', VIX: '^VIX', DXY: 'DX-Y.NYB' };
const COINS = new Set('ETH SOL BNB XRP DOGE ADA AVAX LINK LTC BCH DOT TRX ETC XLM'.split(' '));
/** What was typed → a Yahoo symbol: "btc", "ETHUSDT" and "sol" are coins, "gold" is the future; else the ticker itself. '' when it can't be one. */
export function toSymbol(text) {
  const s = String(text || '').trim().toUpperCase().replace(/^YAHOO:/, '').replace(/\s+/g, '');
  if (Object.hasOwn(NAMES, s)) return NAMES[s];
  if (COINS.has(s)) return `${s}-USD`;
  const coin = /^(?:BINANCEF?:)?([A-Z0-9]{2,12})USDT$/.exec(s);
  if (coin) return `${coin[1]}-USD`;
  return /^[\^A-Z0-9][A-Z0-9.=^-]{0,19}$/.test(s) ? s : '';
}
const LABELS = { '^GSPC': 'S&P 500', '^IXIC': 'Nasdaq', '^NDX': 'Nasdaq 100', '^VIX': 'VIX', 'GC=F': 'Gold', 'CL=F': 'Oil', 'DX-Y.NYB': 'Dollar' };
export const labelOf = (s) => (Object.hasOwn(LABELS, s) ? LABELS[s] : s.replace(/-USD$/, ''));

export const SYMBOLS = Object.freeze(['^GSPC', '^IXIC', 'NVDA', 'BTC-USD', 'ETH-USD', 'GC=F', 'CL=F']);
const s = (date, type, name, time = null) => ({ id: `start-${date}-${type}`, date, type, name, t: time ? Date.parse(`${date}T${time}:00Z`) / 1000 : null });
/** The log starts with these. Times are UTC, only where the news came between two closes of the same day or after one. */
export const STARTERS = Object.freeze([
  s('2001-09-11', 'war', 'September 11 attacks'), s('2003-03-20', 'war', 'US invades Iraq'),
  s('2008-09-15', 'crisis', 'Lehman Brothers fails'), s('2011-08-06', 'crisis', 'US loses its AAA credit rating'), s('2016-06-24', 'politics', 'UK votes to leave the EU'),
  s('2020-01-03', 'war', 'US kills Iranian general Soleimani'), s('2020-03-11', 'health', 'COVID-19 declared a pandemic'), s('2021-09-24', 'crypto', 'China bans crypto trading'),
  s('2022-02-24', 'war', 'Russia invades Ukraine'), s('2022-05-09', 'crypto', 'Terra (UST, LUNA) collapses'), s('2022-11-08', 'crypto', 'FTX collapses'),
  s('2023-03-10', 'crisis', 'Silicon Valley Bank fails'), s('2023-10-07', 'war', 'Hamas attacks Israel'), s('2024-01-10', 'crypto', 'US approves spot Bitcoin ETFs', '21:00'),
  s('2024-04-13', 'war', 'Iran attacks Israel'), s('2024-11-06', 'politics', 'Trump wins the US election'), s('2025-01-27', 'company', 'DeepSeek shakes AI stocks'),
  s('2025-04-02', 'trade', 'US announces "Liberation Day" tariffs', '20:00'), s('2025-04-09', 'trade', 'US pauses most of those tariffs for 90 days'),
  s('2025-06-13', 'war', 'Israel strikes Iran'), s('2025-06-21', 'war', 'US strikes Iran\'s nuclear sites'), s('2025-10-10', 'trade', 'US threatens China with 100% tariffs; crypto crash'),
  s('2026-01-03', 'war', 'US strikes Venezuela'), s('2026-02-28', 'war', 'US and Israel attack Iran'),
]);

/** The move in % that makes an event big enough for a symbol: 5 for stocks, coins, oil and gas, less for what moves less. */
export const bigFor = (symbol) => (/^\^(?!VIX)/.test(symbol) ? 1.5 : symbol === 'GC=F' ? 2.5 : symbol === 'DX-Y.NYB' ? 1 : 5);
/** Watched for big days besides the log's own columns: gas prices and the largest technology companies. */
export const WATCH = Object.freeze(['RB=F', 'NG=F', 'AAPL', 'MSFT', 'GOOGL', 'AMZN', 'META', 'TSLA', 'AMD', 'AVGO', 'TSM', 'INTC', 'MU', 'PLTR']);
const ASK = { '^GSPC': 'stock market', '^IXIC': 'Nasdaq stocks', '^NDX': 'Nasdaq stocks', 'BTC-USD': 'Bitcoin', 'ETH-USD': 'Ethereum', 'SOL-USD': 'Solana crypto', 'XRP-USD': 'XRP crypto', 'GC=F': 'gold price', 'CL=F': 'oil prices', 'RB=F': 'gasoline prices', 'NG=F': 'natural gas prices',
  NVDA: 'Nvidia', AAPL: 'Apple stock', MSFT: 'Microsoft', GOOGL: 'Google Alphabet', AMZN: 'Amazon stock', META: 'Meta Platforms', TSLA: 'Tesla', AMD: 'AMD stock', AVGO: 'Broadcom', TSM: 'TSMC', INTC: 'Intel stock', MU: 'Micron', PLTR: 'Palantir' };
/** What to search the news for when a symbol had a big day. */
export const askFor = (symbol) => ASK[symbol] || (/-USD$/.test(symbol) ? `${labelOf(symbol)} crypto` : `${symbol} stock`);
/** News that moves everything, searched for by itself: [type, search]. */
export const TOPICS = Object.freeze([
  ['war', '("declares war" OR airstrikes OR bombing OR invasion OR "missile strikes" OR "military strikes")'],
  ['trade', '(tariffs OR sanctions OR "trade war" OR "export controls")'],
  ['bank', '("Federal Reserve" OR "interest rates" OR "rate cut" OR "rate hike")'],
]);
const KINDS = [
  ['leader', /\b(ceo|chief executive|cfo|chairman|founder)\b.*\b(steps? down|resigns?|ousted|fired|appoint\w*|names?|named|returns?|rehir\w*|hires?|reinstat\w*|replac\w*|dies|quits?|back)\b|\b(names?|appoints?|hires?|rehires?|fires?|ousts?|reinstates?|brings? back)\b.*\b(ceo|chief executive)\b/i],
  ['war', /\b(war|invasion|invades?|airstrikes?|air strikes?|bomb(?:s|ed|ing|ings)?|missiles?|troops|military (?:action|strikes?|operation)|ceasefire|nuclear (?:sites?|strike)|drone (?:attacks?|strikes?)|attacks? (?:on )?(?:iran|israel|ukraine|russia|taiwan))\b/i, /\b(trade|price|bidding|chip|ai|console|streaming|talent) wars?\b/i],
  ['trade', /\b(tariffs?|trade (?:war|deal|talks)|sanctions?|export (?:controls?|curbs?|ban)|duties)\b/i],
  ['bank', /\b(fed|fomc|federal reserve|central bank|ecb|boj|bank of japan|rate (?:cut|hike)s?|interest rates?|inflation|cpi|jobs report|payrolls)\b/i],
  ['crypto', /\b(bitcoin|crypto\w*|ethereum|ether|stablecoins?|blockchain|solana|xrp|btc|eth|binance|coinbase)\b/i],
  ['energy', /\b(oil|crude|opec\+?|gasoline|gas prices?|natural gas|lng|refiner(?:y|ies)|energy prices?)\b/i],
  ['crisis', /\b(bank (?:run|failure|collapse)|bankruptcy|chapter 11|defaults?|recession|credit rating|downgrades? us|bailout|liquidity crisis)\b/i],
  ['tech', /\b(breakthrough|fda|(?:phase|stage) (?:\d|i+)\w*|late-stage|(?:clinical|drug|vaccine) trial|trial (?:results?|data)|unveils?|launch(?:es|ed)?|new (?:chip|model|product|gpu|ai)|patent|quantum|approv(?:es|ed|al))\b/i],
  ['health', /\b(pandemic|outbreak|virus|earthquake|hurricane|tsunami|typhoon|wildfires?)\b/i],
  ['politics', /\b(election|president|congress|senate|parliament|government shutdown|prime minister|impeach\w*|supreme court)\b/i],
];
/** The type of event a headline is about; a symbol's own news is company news unless the words say more. */
export function typeOf(title, symbol = '') {
  for (const [id, yes, no] of KINDS) if (yes.test(no ? title.replace(new RegExp(no.source, 'gi'), '') : title)) return id;
  return symbol && !/^\^|=F$|-USD$|^DX/.test(symbol) ? 'company' : /-USD$/.test(symbol) ? 'crypto' : /^(CL|RB|NG)=F$/.test(symbol) ? 'energy' : 'other';
}

/** Whether an event moved anything enough: some symbol's first close, or its week for the slower ones. moves: [[symbol, movesAfter()]]. */
export const wasBig = (moves) => moves.some(([s, m]) => m && (Math.abs(m.d1 ?? 0) >= bigFor(s) || Math.abs(m.w1 ?? 0) >= 2 * bigFor(s)));

/** The moment whose last close before it an event counts from: its time, else the start of its date. */
export const momentOf = (e) => e.t ?? unixOf(e.date);

/** A saved or imported log made safe, or null when it isn't one. */
export function cleanLog(v) {
  if (v === null || typeof v !== 'object' || !Array.isArray(v.items)) return null;
  const str = (x, n) => (typeof x === 'string' ? x.slice(0, n) : ''), ids = new Set(), items = [];
  for (const e of v.items.slice(0, 2000)) {
    if (!e || typeof e !== 'object' || typeof e.id !== 'string' || !e.id || e.id.length > 64 || ids.has(e.id) || !isDate(e.date) || !str(e.name, 200).trim()) continue;
    ids.add(e.id);
    items.push({
      id: e.id, name: str(e.name, 200).trim(), type: Object.hasOwn(TYPES, e.type) ? e.type : 'other', date: e.date, t: Number.isFinite(e.t) ? e.t : null,
      ...(e.auto === true && { auto: true }), note: str(e.note, 2000), link: /^https?:\/\//.test(e.link) ? str(e.link, 1000) : '', symbol: toSymbol(str(e.symbol, 40)),
    });
  }
  const symbols = [...new Set((Array.isArray(v.symbols) ? v.symbols : SYMBOLS).map((x) => toSymbol(str(x, 40))).filter(Boolean))].slice(0, 12);
  const gone = Array.isArray(v.gone) ? v.gone.filter((x) => typeof x === 'string' && x.length <= 64).slice(-1000) : []; // events the app found that were deleted: not added again
  return { items, ...(gone.length && { gone }), symbols: symbols.length ? symbols : [...SYMBOLS] };
}
