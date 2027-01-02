// The Screener's "Big themes" (public/js/themes.js): what the daily prices of the US stocks say about news that moves
// several industries at once. Pure functions over a year of daily closes; server.mjs feeds them.
//   linkScores  how closely each stock moved with a theme's leaders, apart from the whole market
//   pulseOf     how far those leaders ran ahead of the market lately, against what is usual for them
//   shocksOf    the days on which several industries moved far more than usual: that needs no list, so it also finds new things
//   jumpsOf     single stocks that moved far more than usual in a day (a drug result, a big contract)

const DAYS = 120, LEAST = 80;

const mean = (v) => v.reduce((a, b) => a + b, 0) / v.length;
const middle = (v) => { const s = [...v].sort((a, b) => a - b), n = s.length; return n ? (s[(n - 1) >> 1] + s[n >> 1]) / 2 : NaN; };
const r1 = (v) => Math.round(v * 1000) / 10; // a fraction → %, one decimal
const dateOf = (d) => new Date(d * 86400000).toISOString().slice(0, 10);

/** Map symbol → { times (unix seconds), closes } → Map symbol → Map day number → that day's move (a log return). */
export function movesOf(series) {
  const out = new Map();
  for (const [s, x] of series) {
    const m = new Map();
    let last = null;
    (x?.closes || []).forEach((c, i) => { if (!(c > 0)) return; if (last) m.set(Math.floor(x.times[i] / 86400), Math.log(c / last)); last = c; });
    out.set(s, m);
  }
  return out;
}

/** The average move of some stocks on each day on which at least half of them have one. */
export function averageOf(moves, list) {
  const sum = new Map();
  for (const s of list) for (const [d, v] of moves.get(s) || []) { const x = sum.get(d) || [0, 0]; x[0] += v; x[1]++; sum.set(d, x); }
  return new Map([...sum].filter(([, x]) => x[1] >= list.length / 2).map(([d, x]) => [d, x[0] / x[1]]));
}

/** What is left of y after the part that follows x; both the same length. */
function without(y, x) {
  const my = mean(y), mx = mean(x), b = x.reduce((s, v, i) => s + (v - mx) * (y[i] - my), 0) / (x.reduce((s, v) => s + (v - mx) ** 2, 0) || 1);
  return y.map((v, i) => v - my - b * (x[i] - mx));
}
function correlation(a, b) {
  const ma = mean(a), mb = mean(b), s = (v, m) => Math.sqrt(v.reduce((t, x) => t + (x - m) ** 2, 0));
  const d = s(a, ma) * s(b, mb);
  return d > 0 ? a.reduce((t, x, i) => t + (x - ma) * (b[i] - mb), 0) / d : null;
}
const ready = (moves, leaders) => leaders.filter((s) => (moves.get(s)?.size || 0) >= LEAST);

/**
 * moves: movesOf(); leaders and market: symbols whose average moves stand for the theme and for the whole market.
 * → Map symbol → −100…100 over the last six months. A leader is compared with the others.
 */
export function linkScores(moves, leaders, market) {
  const own = ready(moves, leaders), out = new Map();
  if (own.length < 3 || market.length < 20) return out;
  const all = averageOf(moves, market.filter((s) => !own.includes(s))), theme = averageOf(moves, own), last = [...all.keys()].sort((a, b) => a - b).slice(-DAYS);
  for (const [s, m] of moves) {
    const t = own.includes(s) ? averageOf(moves, own.filter((x) => x !== s)) : theme, at = last.filter((d) => m.has(d) && t.has(d));
    if (at.length < LEAST) continue;
    const mk = at.map((d) => all.get(d)), c = correlation(without(at.map((d) => m.get(d)), mk), without(at.map((d) => t.get(d)), mk));
    if (c != null) out.set(s, Math.round(c * 100));
  }
  return out;
}

/** The leaders against the market over the last month: { month (% ahead of it), times (how many times its usual size) }, or null. */
export function pulseOf(moves, leaders, market) {
  const own = ready(moves, leaders);
  if (own.length < 3 || market.length < 20) return null;
  const all = averageOf(moves, market.filter((s) => !own.includes(s))), theme = averageOf(moves, own), days = [...all.keys()].filter((d) => theme.has(d)).sort((a, b) => a - b);
  if (days.length < LEAST) return null;
  const gap = days.map((d) => theme.get(d) - all.get(d)), late = gap.slice(-21), before = gap.slice(0, -21), usual = Math.sqrt(mean(before.map((v) => v * v)));
  const sum = late.reduce((a, b) => a + b, 0);
  return { month: r1(Math.exp(sum) - 1), times: Math.round(sum / (usual * Math.sqrt(21)) * 10) / 10 };
}

const HIT = 3.5, HIT_MIN = 0.015; // an industry is hit by a day: this many times its usual gap to the market, and at least 1.5%

/**
 * info: Map symbol → { ind, sec }. → the days of the last `days` sessions on which at least 3 industries of 2 sectors were hit, newest first:
 * [{ d: 'YYYY-MM-DD', n (industries hit), groups: [{ g, pct (against the market), up }], stocks: { symbol: [that day's %, % since] } }].
 * stocks: those of the industries hit, and others that moved as unusually on that day (their industry didn't).
 */
export function shocksOf(moves, info, { days = 30, max = 4 } = {}) {
  const list = [...moves].filter(([s, m]) => info.has(s) && m.size >= LEAST), groups = new Map();
  for (const [s, m] of list) { const g = info.get(s).ind; if (g) groups.set(g, [...(groups.get(g) || []), m]); }
  for (const [g, l] of groups) if (l.length < 4) groups.delete(g);
  const count = new Map();
  for (const [, m] of list) for (const d of m.keys()) count.set(d, (count.get(d) || 0) + 1);
  const cal = [...count].filter(([, n]) => n >= Math.max(20, list.length / 2)).map(([d]) => d).sort((a, b) => a - b);
  if (cal.length < LEAST + 1 || groups.size < 6) return [];
  const at = (l, d) => { const v = l.map((m) => m.get(d)).filter((x) => x !== undefined); return v.length >= 3 ? middle(v) : NaN; };
  const market = new Map(cal.map((d) => [d, at(list.map(([, m]) => m), d)])), hits = new Map(), from = Math.max(LEAST, cal.length - days);
  const secOf = (g) => list.find(([s]) => info.get(s).ind === g) && info.get(list.find(([s]) => info.get(s).ind === g)[0]).sec;
  for (const [g, l] of groups) {
    const gap = cal.map((d) => at(l, d) - market.get(d));
    for (let i = from; i < cal.length; i++) {
      const usual = Math.max(0.004, 1.4826 * middle(gap.slice(Math.max(0, i - 120), i).filter(Number.isFinite).map(Math.abs)));
      if (Math.abs(gap[i]) >= HIT_MIN && Math.abs(gap[i]) >= HIT * usual) hits.set(i, [...(hits.get(i) || []), { g, pct: r1(gap[i]), up: gap[i] > 0 }]);
    }
  }
  const found = [...hits].filter(([, h]) => h.length >= 3 && new Set(h.map((x) => secOf(x.g))).size >= 2).sort((a, b) => b[1].length - a[1].length || b[0] - a[0]), kept = [];
  for (const [i, h] of found) if (kept.length < max && !kept.some((k) => Math.abs(k.i - i) <= 1)) kept.push({ i, h }); // the day after is mostly the same news
  return kept.sort((a, b) => b.i - a.i).map(({ i, h }) => {
    const d = cal[i], names = new Set(h.map((x) => x.g)), stocks = {};
    for (const [s, m] of list) {
      const v = m.get(d);
      if (v === undefined) continue;
      const gap = v - market.get(d);
      if (!names.has(info.get(s).ind) && !(Math.abs(gap) >= 0.03 && Math.abs(gap) >= 5 * usualOf(m, d))) continue;
      stocks[s] = [r1(Math.exp(v) - 1), r1(Math.exp(since(m, d)) - 1)];
    }
    return { d: dateOf(d), n: h.length, groups: h.sort((a, b) => b.pct - a.pct), stocks };
  });
}
/** A stock's middle move, up or down, in the 60 sessions before a day. */
function usualOf(m, d) { return Math.max(0.003, middle([...m].filter(([x]) => x < d).slice(-60).map(([, v]) => Math.abs(v)))); }
const since = (m, d) => [...m].reduce((t, [x, v]) => (x > d ? t + v : t), 0);

/**
 * Stocks that rose or fell at least `least` % in a day and 5 times their usual move, in the last `days` sessions, one day each (the latest), newest first:
 * [{ s, d, pct, since, peers (the middle move of its industry's others that day, or null) }].
 */
export function jumpsOf(moves, info, { days = 20, least = 10 } = {}) {
  const cal = [...new Set([...moves.values()].flatMap((m) => [...m.keys()].slice(-days)))].sort((a, b) => a - b).slice(-days), out = [], groups = new Map();
  for (const [s, x] of info) if (x.ind && moves.has(s)) groups.set(x.ind, [...(groups.get(x.ind) || []), s]);
  for (const [s, m] of moves) {
    if (!info.has(s) || m.size < 40) continue;
    for (const d of cal.toReversed()) {
      const v = m.get(d), pct = (Math.exp(v) - 1) * 100;
      if (v === undefined || Math.abs(pct) < least || Math.abs(v) < 5 * usualOf(m, d)) continue;
      const peers = (groups.get(info.get(s).ind) || []).filter((x) => x !== s).map((x) => moves.get(x).get(d)).filter((x) => x !== undefined);
      out.push({ s, d: dateOf(d), pct: r1(pct / 100), since: r1(Math.exp(since(m, d)) - 1), peers: peers.length >= 3 ? r1(Math.exp(middle(peers)) - 1) : null });
      break;
    }
  }
  return out.sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : Math.abs(b.pct) - Math.abs(a.pct)));
}
