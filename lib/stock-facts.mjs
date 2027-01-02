// What "My plans" says about a stock's company (public/js/option-context.js): when it reports next, how the last
// reports went, its cash, debt and growth, and how many of the big names of its industry and of the whole US
// market are above their 50-day average. From Yahoo's free figures, which can be a quarter old or missing.

const KEEP_MS = 3 * 3600000, PRICES_MS = 15 * 60000;
const MODULES = 'calendarEvents,earningsHistory,financialData,assetProfile,quoteType';
const num = (v) => { const x = v !== null && typeof v === 'object' ? v.raw : v; return typeof x === 'number' && Number.isFinite(x) ? x : null; };

/** Yahoo's quoteSummary answer → the facts; null where it has none (a fund has no reports). now: unix seconds. */
export function readFacts(json, now = Date.now() / 1000) {
  const r = json?.quoteSummary?.result?.[0];
  if (!r) return null;
  const f = r.financialData || {}, cal = r.calendarEvents?.earnings || {}, days = (cal.earningsDate || []).map(num).filter((t) => t > now - 43200).sort((a, b) => a - b);
  const reports = (r.earningsHistory?.history || []).map((h) => ({ t: num(h.quarter), actual: num(h.epsActual), estimate: num(h.epsEstimate) })).filter((h) => h.t && h.actual != null && h.estimate != null).sort((a, b) => a.t - b.t).slice(-4);
  return {
    name: String(r.quoteType?.shortName || r.quoteType?.longName || '').slice(0, 80), fund: /ETF|FUND/i.test(r.quoteType?.quoteType || ''), sector: String(r.assetProfile?.sector || ''), industry: String(r.assetProfile?.industry || ''),
    // Two dates are a window: the company hasn't said which day.
    report: days.length ? { t: days[0], until: days.at(-1), sure: cal.isEarningsDateEstimate !== true && days.length === 1 } : null,
    reports, cash: num(f.totalCash), debt: num(f.totalDebt), ebitda: num(f.ebitda), freeCash: num(f.freeCashflow), growth: num(f.revenueGrowth), margin: num(f.profitMargins), currency: String(f.financialCurrency || 'USD').slice(0, 5),
  };
}

/** The largest companies of the same industry, without the stock itself; rows: the US list ({ s, m, ind }). */
export function peersOf(rows, symbol, max = 12) {
  const own = rows.find((r) => r.s === symbol);
  return own?.ind ? rows.filter((r) => r.ind === own.ind && r.s !== symbol && r.m > 0).sort((a, b) => b.m - a.m).slice(0, max).map((r) => r.s) : [];
}

/** { n, above, up, down }: how many of these stocks are above their 50-day average, and which. */
export function breadth(symbols, quotes) {
  const up = [], down = [];
  for (const s of symbols) { const q = quotes.get(s), p = num(q?.regularMarketPrice), m = num(q?.fiftyDayAverage); if (p > 0 && m > 0) (p > m ? up : down).push(s); }
  return { n: up.length + down.length, above: up.length, up: up.slice(0, 12), down: down.slice(0, 12) };
}

/** deps: { getYahooSession, quotes(symbols) → rows, list() → the US list, fetchImpl, UA }. */
export function stockFacts({ getYahooSession, quotes, list, fetchImpl = fetch, UA = 'Mozilla/5.0', now = Date.now }) {
  const kept = new Map(); // key → { t, v }
  const keep = async (key, ms, read) => {
    const have = kept.get(key);
    if (have && now() - have.t < ms) return have.v;
    try {
      const v = await read();
      if (kept.size > 300) kept.clear();
      kept.set(key, { t: now(), v });
      return v;
    } catch (e) { if (have) return have.v; throw e; }
  };
  const summary = async (symbol, retry = true) => {
    const s = await getYahooSession();
    const r = await fetchImpl(`https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?${new URLSearchParams({ modules: MODULES, formatted: 'false', crumb: s.crumb })}`, { headers: { 'User-Agent': UA, Cookie: s.cookie, Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
    if ((r.status === 401 || r.status === 403) && retry) { await getYahooSession(true); return summary(symbol, false); }
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`Yahoo answered ${r.status}`);
    return readFacts(await r.json(), now() / 1000);
  };
  const above = (symbols) => quotes(symbols).then((l) => breadth(symbols, new Map(l.map((q) => [q.symbol, q]))));
  return async (symbol) => {
    const [facts, peers, market] = await Promise.allSettled([
      keep(`f ${symbol}`, KEEP_MS, () => summary(symbol)),
      keep(`p ${symbol}`, PRICES_MS, async () => { const p = peersOf(await list(), symbol); return p.length >= 4 ? above(p) : null; }),
      keep('market', PRICES_MS, async () => above([...await list()].filter((r) => r.m > 0).sort((a, b) => b.m - a.m).slice(0, 100).map((r) => r.s))),
    ]);
    const v = (x) => (x.status === 'fulfilled' ? x.value : null);
    return { symbol, facts: v(facts), problem: facts.status === 'rejected' ? facts.reason.message : null, peers: v(peers), market: v(market) };
  };
}
