// The functions Pine scripts call: ta.*, math.*, str.*, color.*, array.*, map.*, time and so on.
// Everything here works on ONE bar at a time. Functions marked `state` keep what they need from
// earlier bars in the state object they get first; every place a script calls them has its own.

export const isNa = (v) => v === undefined || v === null || v !== v; // eslint-disable-line no-self-compare
const num = (v) => typeof v === 'number' && v === v; // eslint-disable-line no-self-compare
const nzz = (v, d = 0) => (isNa(v) ? d : v);

// --- colors ------------------------------------------------------------------------------
export const COLORS = {
  aqua: '#00BCD4', black: '#363A45', blue: '#2962FF', fuchsia: '#E040FB', gray: '#787B86', green: '#4CAF50',
  lime: '#00E676', maroon: '#880E4F', navy: '#311B92', olive: '#808000', orange: '#FF9800', purple: '#9C27B0',
  red: '#F23645', silver: '#B2B5BE', teal: '#089981', white: '#FFFFFF', yellow: '#FDD835',
};
const rgbCache = new Map();
/** [r, g, b, alpha 0–1] of a color made in here, or null for na. */
export function parseColor(c) {
  if (typeof c !== 'string') return null;
  let v = rgbCache.get(c);
  if (v === undefined) {
    const m = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(c);
    if (m) v = m.slice(1).map(Number);
    else if (/^#([0-9a-f]{6}|[0-9a-f]{8})$/i.test(c)) {
      const x = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
      v = [...x, c.length === 9 ? Math.round((parseInt(c.slice(7), 16) / 255) * 1000) / 1000 : 1];
    } else v = null;
    if (rgbCache.size > 5000) rgbCache.clear();
    rgbCache.set(c, v);
  }
  return v;
}
const byte = (v) => Math.max(0, Math.min(255, Math.round(v)));
export const hex6 = (c) => `#${c.slice(0, 3).map((v) => byte(v).toString(16).padStart(2, '0')).join('')}`;
export const makeColor = (r, g, b, transp = 0) => {
  if (!num(r) || !num(g) || !num(b)) return NaN;
  const a = 1 - Math.max(0, Math.min(100, nzz(transp))) / 100;
  return a >= 1 ? hex6([r, g, b]) : `rgba(${byte(r)}, ${byte(g)}, ${byte(b)}, ${Math.round(a * 1000) / 1000})`;
};
const recolor = (c, transp) => { const v = parseColor(c); return v ? makeColor(v[0], v[1], v[2], transp) : NaN; };
function gradient(v, lo, hi, c1, c2) {
  const a = parseColor(c1), b = parseColor(c2);
  if (!num(v) || !a || !b) return NaN;
  const k = hi === lo ? 1 : Math.max(0, Math.min(1, (v - lo) / (hi - lo)));
  const mix = (i) => a[i] + (b[i] - a[i]) * k;
  return makeColor(mix(0), mix(1), mix(2), (1 - mix(3)) * 100);
}

// --- text --------------------------------------------------------------------------------
export function formatNumber(v, fmt, mintick = 0.01) {
  if (!num(v)) return 'NaN';
  if (fmt === 'format.mintick') return v.toFixed(decimalsOf(mintick));
  if (fmt === 'format.percent') return `${v.toFixed(2)}%`;
  if (fmt === 'format.volume') {
    const a = Math.abs(v);
    for (const [k, s] of [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']]) if (a >= k) return `${trim((v / k).toFixed(3))}${s}`;
    return trim(v.toFixed(3));
  }
  // "#.1" is a common way to ask for one decimal: digits after the point count as #.
  const pattern = typeof fmt === 'string' && /[#0]/.test(fmt) ? fmt.replace(/\.[#0-9]+/, (d) => d.replace(/[1-9]/g, '#')) : '#.##########';
  const m = /^([^#0,.]*)([#0,]*)(?:\.([#0]*))?(.*)$/.exec(pattern);
  const [, pre, int, dec = '', post] = m;
  const percent = post.includes('%') ? 100 : 1;
  let [whole, frac = ''] = Math.abs(v * percent).toFixed(Math.min(20, dec.length)).split('.');
  const need = (dec.match(/0/g) || []).length;
  while (frac.length > need && frac.endsWith('0')) frac = frac.slice(0, -1);
  whole = whole.padStart((int.match(/0/g) || []).length, '0');
  if (int.includes(',')) whole = whole.replace(/\B(?=(\d{3})+$)/g, ',');
  const body = frac ? `${whole}.${frac}` : whole;
  return `${v < 0 && /[1-9]/.test(body) ? '-' : ''}${pre}${body}${post}`;
}
const trim = (s) => (s.includes('.') ? s.replace(/\.?0+$/, '') : s);
export const decimalsOf = (tick) => Math.max(0, Math.min(10, Math.round(-Math.log10(tick))));
export function toText(v, fmt, mintick) {
  if (isNa(v)) return 'NaN';
  if (typeof v === 'number') return formatNumber(v, fmt, mintick);
  if (Array.isArray(v)) return `[${v.map((x) => toText(x, fmt, mintick)).join(', ')}]`;
  return typeof v === 'object' ? '[object]' : String(v);
}

// --- dates -------------------------------------------------------------------------------
const zoneCache = new Map();
/** Milliseconds to add to a UTC time to read it as local time in `tz` ("GMT+3", "UTC-5", "America/New_York"). */
export function zoneOffset(ms, tz) {
  const m = /^(?:UTC|GMT)(?:([+-])(\d{1,2})(?::?(\d{2}))?)?$/i.exec(tz);
  if (m) return m[1] ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] || 0)) * 60000 : 0;
  const key = `${tz}|${Math.floor(ms / 3600000)}`;
  let v = zoneCache.get(key);
  if (v === undefined) {
    let f = zoneCache.get(tz);
    if (!f) {
      try {
        f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
      } catch { throw new Error(`"${tz}" isn't a time zone this app knows`); }
      zoneCache.set(tz, f);
    }
    const o = Object.fromEntries(f.formatToParts(ms).map((x) => [x.type, Number(x.value)]));
    v = Date.UTC(o.year, o.month - 1, o.day, o.hour, o.minute, o.second) - Math.floor(ms / 1000) * 1000;
    zoneCache.set(key, v);
  }
  return v;
}
const DATE_PARTS = {
  year: (d) => d.getUTCFullYear(), month: (d) => d.getUTCMonth() + 1, dayofmonth: (d) => d.getUTCDate(),
  dayofweek: (d) => d.getUTCDay() + 1, hour: (d) => d.getUTCHours(), minute: (d) => d.getUTCMinutes(), second: (d) => d.getUTCSeconds(),
  weekofyear: (d) => {
    const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    x.setUTCDate(x.getUTCDate() + 4 - (x.getUTCDay() || 7));
    return Math.ceil(((x - Date.UTC(x.getUTCFullYear(), 0, 1)) / 86400000 + 1) / 7);
  },
};
export const datePart = (part, localMs) => (num(localMs) ? DATE_PARTS[part](new Date(localMs)) : NaN);

/** Seconds in a Pine timeframe ("5", "240", "D", "2W", "M", "30S"), or NaN. */
export function tfSeconds(tf) {
  const m = /^(\d*)([SDWM]?)$/i.exec(String(tf));
  if (!m || (!m[1] && !m[2])) return NaN;
  const k = Number(m[1] || 1);
  return k * { '': 60, S: 1, D: 86400, W: 604800, M: 2628003 }[m[2].toUpperCase()];
}
export function tfName(sec) {
  if (sec >= 2419200) return `${Math.max(1, Math.round(sec / 2628003))}M`;
  if (sec >= 604800 && sec % 604800 === 0) return `${sec / 604800}W`;
  if (sec >= 86400) return `${Math.round(sec / 86400)}D`;
  return sec >= 60 ? String(Math.round(sec / 60)) : `${sec}S`;
}
/** Which candle of timeframe `tf` a chart time (seconds) falls in: a number that changes when the next one starts. */
export function tfBucket(t, tf, dayStart = 0) {
  const sec = tfSeconds(tf), day = Math.floor(t / 86400), unit = /[SDWM]$/i.exec(String(tf))?.[0].toUpperCase();
  const k = Number(/^\d+/.exec(String(tf))?.[0] || 1);
  if (unit === 'M') { const d = new Date(t * 1000); return Math.floor((d.getUTCFullYear() * 12 + d.getUTCMonth()) / k); }
  if (unit === 'W') return Math.floor((day + 3) / 7 / k);
  if (sec >= 86400) return Math.floor(day / Math.round(sec / 86400));
  return day * 100000 + Math.floor((t - day * 86400 - dayStart) / sec);
}
/** Is a local time inside a session such as "0930-1600" or "0930-1600:23456"? */
export function inSession(localMs, session) {
  const [hours, days] = String(session).split(':');
  const d = new Date(localMs), hm = d.getUTCHours() * 60 + d.getUTCMinutes();
  const min = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(2, 4));
  return hours.split(',').some((part) => {
    if (part === '24x7') return true;
    const m = /^(\d{4})-(\d{4})$/.exec(part.trim());
    if (!m) throw new Error(`"${session}" isn't a session: write it like "0930-1600"`);
    const a = min(m[1]), b = min(m[2]) || 1440;
    const inside = a < b ? hm >= a && hm < b : a === b || hm >= a || hm < b;
    // The part after midnight belongs to the day the session started.
    const wd = ((d.getUTCDay() + (a >= b && hm < b ? 6 : 0)) % 7) + 1;
    return inside && (!days || days.includes(String(wd)));
  });
}

// --- statistics over a list ----------------------------------------------------------------
const clean = (a) => a.filter((v) => num(v));
const sumOf = (a) => a.reduce((x, y) => x + y, 0);
const avgOf = (a) => (a.length ? sumOf(a) / a.length : NaN);
const sorted = (a) => [...a].sort((x, y) => x - y);
const varOf = (a, biased = true) => {
  const k = biased === false ? a.length - 1 : a.length;
  if (k <= 0) return NaN;
  const m = avgOf(a);
  return a.reduce((x, v) => x + (v - m) ** 2, 0) / k;
};
const medianOf = (a) => { const s = sorted(a), h = s.length >> 1; return s.length ? (s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2) : NaN; };
const modeOf = (a) => {
  const c = new Map();
  for (const v of sorted(a)) c.set(v, (c.get(v) || 0) + 1);
  let best = NaN, k = 0;
  for (const [v, m] of c) if (m > k) { best = v; k = m; }
  return best;
};
const pctNearest = (a, p) => { const s = sorted(a); return s.length ? s[Math.max(0, Math.ceil((p / 100) * s.length) - 1)] : NaN; };
const pctLinear = (a, p) => {
  const s = sorted(a);
  if (!s.length) return NaN;
  const r = Math.max(0, Math.min(s.length - 1, (p / 100) * s.length - 0.5)), f = Math.floor(r);
  return s[f] + (r - f) * ((s[f + 1] ?? s[f]) - s[f]);
};

/**
 * All functions, for one run of a script. `rt`: { i (current bar), A (price arrays), n, mintick, offset (seconds), ... }.
 * Returns { name: [parameter names, function, needs state] }.
 */
export function createLib(rt) {
  const { A } = rt;
  // --- state helpers. A call can run more than once on a bar (in a loop): it then replaces that bar's value.
  const sub = (st, k) => (st[k] ||= {});
  /** Moves the state on to this bar: st.p is what st.c was on the last bar it ran. */
  const step = (st) => { if (st.b !== rt.i) { st.b = rt.i; st.p = st.c; st.started = st.seen; st.seen = true; } return st.p; };
  const push = (st, v) => { const a = (st.a ||= []); if (st.pb === rt.i) a[a.length - 1] = v; else { a.push(v); st.pb = rt.i; } return a; };
  const len = (v) => { const k = Math.floor(v); if (num(v) && k < 1) throw new Error(`A length must be at least 1, got ${v}`); return k; };
  /** The last k values, oldest first, or null before there are k (or when one of them is na). */
  const win = (st, v, l) => {
    const a = push(st, v), k = len(l);
    if (!(a.length >= k)) return null;
    const w = a.slice(a.length - k);
    for (const x of w) if (isNa(x)) return null;
    return w;
  };
  /** Like win, but passes over na values. */
  const winNa = (st, v, l) => {
    const a = (st.v ||= []), k = len(l);
    if (st.vb === rt.i) { a.length = st.vl; } else { st.vb = rt.i; st.vl = a.length; }
    if (!isNa(v)) a.push(v);
    return a.length >= k ? a.slice(a.length - k) : null;
  };

  const sma = (st, v, l) => { const w = winNa(st, v, l); return w ? avgOf(w) : NaN; };
  const smooth = (alphaOf) => (st, v, l) => {
    const k = len(l), prev = step(st);
    if (isNa(prev)) {
      const w = winNa(sub(st, 'w'), v, k);
      st.c = w && num(v) ? avgOf(w) : NaN;
    } else st.c = num(v) ? alphaOf(k) * v + (1 - alphaOf(k)) * prev : prev;
    return num(v) ? st.c : NaN;
  };
  const ema = smooth((k) => 2 / (k + 1));
  const rma = smooth((k) => 1 / k);
  const wma = (st, v, l) => {
    const w = win(st, v, l);
    if (!w) return NaN;
    let s = 0;
    for (let j = 0; j < w.length; j++) s += w[j] * (j + 1);
    return s / ((w.length * (w.length + 1)) / 2);
  };
  const stdev = (st, v, l, biased) => { const w = winNa(st, v, l); return w ? Math.sqrt(varOf(w, biased)) : NaN; };
  const dev = (st, v, l) => { const w = win(st, v, l); if (!w) return NaN; const m = avgOf(w); return avgOf(w.map((x) => Math.abs(x - m))); };
  const back = (st, v, k = 1) => { const a = push(st, v), x = a[a.length - 1 - Math.floor(k)]; return x === undefined ? NaN : x; };
  const change = (st, v, k = 1) => { const x = back(st, v, k); return typeof v === 'boolean' ? !isNa(x) && x !== v : v - x; };
  const extreme = (pick, offsetOnly) => (st, v, l) => {
    // A price by name reads the chart's own bars, so it's right even in a block that rarely runs.
    const a = typeof v === 'string' ? A[v] : push(st, v), end = typeof v === 'string' ? rt.i + 1 : a.length, k = len(l);
    if (!(end >= k)) return NaN;
    let best = NaN, at = 0;
    for (let j = 0; j < k; j++) { const x = a[end - 1 - j]; if (num(x) && (isNa(best) || pick(x, best))) { best = x; at = j; } }
    return offsetOnly ? (isNa(best) ? NaN : -at) : best;
  };
  const highest = extreme((x, b) => x > b), lowest = extreme((x, b) => x < b);
  const highestbars = extreme((x, b) => x > b, true), lowestbars = extreme((x, b) => x < b, true);
  const orDefault = (fn, key) => (st, a, b) => (b === undefined ? fn(st, key, a) : fn(st, a, b));
  const trueRange = (handleNa = false) => {
    const i = rt.i, h = A.high[i], l = A.low[i], pc = i > 0 ? A.close[i - 1] : NaN;
    return isNa(pc) ? (handleNa ? h - l : NaN) : Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
  };
  const atr = (st, l) => rma(st, trueRange(true), l);
  const cross = (up, down) => (st, a, b) => {
    const pa = back(sub(st, 'x'), a), pb = back(sub(st, 'y'), b);
    return (up && a > b && pa <= pb) || (down && a < b && pa >= pb);
  };
  const rsi = (st, v, l) => {
    const d = change(sub(st, 'd'), v);
    const u = rma(sub(st, 'u'), isNa(d) ? NaN : Math.max(d, 0), l), w = rma(sub(st, 'w'), isNa(d) ? NaN : Math.max(-d, 0), l);
    return isNa(u) || isNa(w) ? NaN : w === 0 ? 100 : u === 0 ? 0 : 100 - 100 / (1 + u / w);
  };
  const bands = (st, v, l, mult) => { const m = sma(sub(st, 'm'), v, l), d = mult * stdev(sub(st, 's'), v, l); return [m, m + d, m - d]; };
  const keltner = (st, v, l, mult, useTr = true) => {
    const m = ema(sub(st, 'm'), v, l), r = ema(sub(st, 'r'), useTr ? trueRange(true) : A.high[rt.i] - A.low[rt.i], l);
    return [m, m + r * mult, m - r * mult];
  };
  const linreg = (st, v, l, offset = 0) => {
    const w = win(st, v, l);
    if (!w) return NaN;
    const k = w.length, sx = (k * (k - 1)) / 2, sxx = ((k - 1) * k * (2 * k - 1)) / 6;
    let sy = 0, sxy = 0;
    w.forEach((y, j) => { sy += y; sxy += j * y; });
    if (k === 1) return w[0];
    const slope = (k * sxy - sx * sy) / (k * sxx - sx * sx);
    return (sy - slope * sx) / k + slope * (k - 1 - offset);
  };
  const cum = (st, v) => { const p = nzz(step(st)); st.c = p + nzz(v); return st.c; };
  const pivot = (high) => (st, a, b, c) => {
    const own = c === undefined;
    const v = own ? A[high ? 'high' : 'low'][rt.i] : a, left = Math.floor(own ? a : b), right = Math.floor(own ? b : c);
    const s = push(st, v), at = s.length - 1 - right, x = s[at];
    if (at < left || isNa(x)) return NaN;
    for (let j = 1; j <= left; j++) if (!(high ? x > s[at - j] : x < s[at - j])) return NaN;
    for (let j = 1; j <= right; j++) if (!(high ? x >= s[at + j] : x <= s[at + j])) return NaN;
    return x;
  };
  const rising = (dir) => (st, v, l) => {
    const a = push(st, v), k = len(l);
    if (a.length <= k) return false;
    for (let j = 1; j <= k; j++) if (!(dir * v > dir * a[a.length - 1 - j])) return false;
    return true;
  };
  const running = (st, fn) => { const p = step(st); st.c = fn(p); return st.c; };
  const newDay = () => rt.i === 0 || Math.floor(A.time[rt.i] / 86400) !== Math.floor(A.time[rt.i - 1] / 86400);
  const vwap = (st, v, anchor, mult) => {
    const p = step(st) || [0, 0, 0], fresh = anchor === undefined ? newDay() : anchor === true;
    const vol = nzz(A.volume[rt.i]), x = nzz(v);
    const [pv, vv, pp] = fresh || !st.started ? [0, 0, 0] : p;
    st.c = [pv + x * vol, vv + vol, pp + x * x * vol];
    const m = st.c[1] > 0 ? st.c[0] / st.c[1] : v;
    if (mult === undefined) return m;
    const d = st.c[1] > 0 ? Math.sqrt(Math.max(0, st.c[2] / st.c[1] - m * m)) : 0;
    return [m, m + d * mult, m - d * mult];
  };
  const supertrend = (st, factor, l) => {
    const i = rt.i, a = atr(sub(st, 'a'), l), p = step(st);
    if (isNa(a)) { st.c = null; return [NaN, 1]; }
    const mid = (A.high[i] + A.low[i]) / 2, pc = i > 0 ? A.close[i - 1] : A.close[i];
    let up = mid + factor * a, lo = mid - factor * a, dir = 1;
    if (p) {
      lo = lo > p.lo || pc < p.lo ? lo : p.lo;
      up = up < p.up || pc > p.up ? up : p.up;
      dir = p.dir > 0 ? (A.close[i] > up ? -1 : 1) : (A.close[i] < lo ? 1 : -1);
    }
    st.c = { up, lo, dir };
    return [dir < 0 ? lo : up, dir];
  };
  const dmi = (st, diLen, adxLen) => {
    const i = rt.i, up = i ? A.high[i] - A.high[i - 1] : NaN, dn = i ? A.low[i - 1] - A.low[i] : NaN;
    const r = rma(sub(st, 'r'), trueRange(true), diLen);
    const plus = (100 * rma(sub(st, 'p'), isNa(up) ? NaN : up > dn && up > 0 ? up : 0, diLen)) / r;
    const minus = (100 * rma(sub(st, 'm'), isNa(dn) ? NaN : dn > up && dn > 0 ? dn : 0, diLen)) / r;
    const s = plus + minus;
    return [plus, minus, 100 * rma(sub(st, 'x'), Math.abs(plus - minus) / (s === 0 ? 1 : s), adxLen)];
  };
  const sar = (st, start, inc, max) => {
    const i = rt.i, { high, low, close } = A, p = step(st);
    if (i === 0) { st.c = null; return NaN; }
    let { up, ep, sar: s, af } = p || (close[i] >= close[i - 1]
      ? { up: true, ep: high[i - 1], sar: low[i - 1], af: start } : { up: false, ep: low[i - 1], sar: high[i - 1], af: start });
    const j = Math.max(0, i - 2);
    s += af * (ep - s);
    if (up) {
      s = Math.min(s, low[i - 1], low[j]);
      if (low[i] < s) { up = false; s = ep; ep = low[i]; af = start; } else if (high[i] > ep) { ep = high[i]; af = Math.min(af + inc, max); }
    } else {
      s = Math.max(s, high[i - 1], high[j]);
      if (high[i] > s) { up = true; s = ep; ep = high[i]; af = start; } else if (low[i] < ep) { ep = low[i]; af = Math.min(af + inc, max); }
    }
    st.c = { up, ep, sar: s, af };
    return s;
  };
  const ratioOf = (up, down) => (isNa(up) || isNa(down) ? NaN : down === 0 ? 100 : 100 - 100 / (1 + up / down));
  const winSum = (st, v, l) => { const w = win(st, v, l); return w ? sumOf(w) : NaN; };

  const local = (ms, tz) => (isNa(ms) ? NaN : ms + (tz === undefined || isNa(tz) || tz === '' ? rt.offset * 1000 : zoneOffset(ms, tz)));
  const dateFn = (part) => ['time, timezone', (ms, tz) => datePart(part, tz === undefined && ms === rt.timeMs() ? A.time[rt.i] * 1000 : local(ms, tz))];
  const round = (v, d = 0) => { const k = 10 ** d; return Math.sign(v) * Math.round(Math.abs(v) * k + 1e-9) / k; };
  const math1 = Object.fromEntries(['abs', 'acos', 'asin', 'atan', 'ceil', 'cos', 'exp', 'floor', 'log10', 'sin', 'sqrt', 'tan', 'sign', 'log']
    .map((k) => [`math.${k}`, ['number', (v) => (isNa(v) ? NaN : Math[k](v))]]));

  const arr = (a) => { if (!Array.isArray(a)) throw new Error('This array is na: create it with array.new<…>() first'); return a; };
  const at = (a, i) => {
    let k = Math.floor(i);
    if (k < 0) k += arr(a).length;
    if (!(k >= 0 && k < arr(a).length)) throw new Error(`Index ${i} is outside the array (it has ${a.length} values)`);
    return k;
  };
  const newArray = (def) => ['size, initial_value', (size = 0, v = def) => {
    if (size > 100000) throw new Error('An array can have at most 100,000 values');
    return new Array(Math.max(0, Math.floor(size))).fill(v);
  }];
  const order = (o) => (o === 'order.descending' ? -1 : 1);
  const compare = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
  const stat = (fn) => ['id', (a) => fn(clean(arr(a)))];
  const seedRandom = (st, lo = 0, hi = 1, seed = 42) => { // the same numbers on every run, so a chart doesn't change by itself
    st.r = st.r ?? (Math.floor(nzz(seed, 42)) ^ 0x9e3779b9) >>> 0;
    st.r = (st.r + 0x6d2b79f5) >>> 0;
    let x = Math.imul(st.r ^ (st.r >>> 15), 1 | st.r);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return lo + (((x ^ (x >>> 14)) >>> 0) / 4294967296) * (hi - lo);
  };
  const S = true; // marks functions that keep state

  return {
    na: ['x', isNa],
    nz: ['source, replacement', (v, d = 0) => (isNa(v) ? d : v)],
    fixnan: ['source', (st, v) => running(st, (p) => (isNa(v) ? (p === undefined ? NaN : p) : v)), S],
    int: ['x', (v) => (isNa(v) ? NaN : Math.trunc(v))],
    float: ['x', (v) => (isNa(v) ? NaN : Number(v))],
    bool: ['x', (v) => !isNa(v) && !!v],
    string: ['x', (v) => v],
    color: ['x', (v) => v],

    // --- ta
    'ta.sma': ['source, length', sma, S], 'ta.ema': ['source, length', ema, S], 'ta.rma': ['source, length', rma, S],
    'ta.wma': ['source, length', wma, S],
    'ta.hma': ['source, length', (st, v, l) => wma(sub(st, 'o'), 2 * wma(sub(st, 'a'), v, Math.max(1, Math.floor(l / 2))) - wma(sub(st, 'b'), v, l), Math.max(1, Math.floor(Math.sqrt(l)))), S],
    'ta.vwma': ['source, length', (st, v, l) => sma(sub(st, 'a'), v * A.volume[rt.i], l) / sma(sub(st, 'b'), A.volume[rt.i], l), S],
    'ta.swma': ['source', (st, v) => { const w = win(st, v, 4); return w ? (w[0] + 2 * w[1] + 2 * w[2] + w[3]) / 6 : NaN; }, S],
    'ta.alma': ['series, length, offset, sigma, floor', (st, v, l, offset = 0.85, sigma = 6, floor = false) => {
      const w = win(st, v, l);
      if (!w) return NaN;
      const m = floor ? Math.floor(offset * (w.length - 1)) : offset * (w.length - 1), s = w.length / sigma;
      let norm = 0, acc = 0;
      w.forEach((x, j) => { const k = Math.exp(-((j - m) ** 2) / (2 * s * s)); norm += k; acc += x * k; });
      return acc / norm;
    }, S],
    'ta.linreg': ['source, length, offset', linreg, S],
    'ta.stdev': ['source, length, biased', stdev, S],
    'ta.variance': ['source, length, biased', (st, v, l, b) => { const w = winNa(st, v, l); return w ? varOf(w, b) : NaN; }, S],
    'ta.dev': ['source, length', dev, S],
    'ta.median': ['source, length', (st, v, l) => { const w = win(st, v, l); return w ? medianOf(w) : NaN; }, S],
    'ta.mode': ['source, length', (st, v, l) => { const w = win(st, v, l); return w ? modeOf(w) : NaN; }, S],
    'ta.range': ['source, length', (st, v, l) => { const w = win(st, v, l); return w ? Math.max(...w) - Math.min(...w) : NaN; }, S],
    'ta.percentile_nearest_rank': ['source, length, percentage', (st, v, l, p) => { const w = win(st, v, l); return w ? pctNearest(w, p) : NaN; }, S],
    'ta.percentile_linear_interpolation': ['source, length, percentage', (st, v, l, p) => { const w = win(st, v, l); return w ? pctLinear(w, p) : NaN; }, S],
    'ta.percentrank': ['source, length', (st, v, l) => { const w = win(st, v, len(l) + 1); return w ? (100 * w.slice(0, -1).filter((x) => x <= v).length) / (w.length - 1) : NaN; }, S],
    'ta.correlation': ['source1, source2, length', (st, a, b, l) => {
      const x = win(sub(st, 'x'), a, l), y = win(sub(st, 'y'), b, l);
      if (!x || !y) return NaN;
      const mx = avgOf(x), my = avgOf(y);
      return avgOf(x.map((v, j) => (v - mx) * (y[j] - my))) / Math.sqrt(varOf(x) * varOf(y));
    }, S],
    'ta.highest': ['source, length', orDefault(highest, 'high'), S], 'ta.lowest': ['source, length', orDefault(lowest, 'low'), S],
    'ta.highestbars': ['source, length', orDefault(highestbars, 'high'), S], 'ta.lowestbars': ['source, length', orDefault(lowestbars, 'low'), S],
    'ta.max': ['source', (st, v) => running(st, (p) => (isNa(p) ? v : isNa(v) ? p : Math.max(p, v))), S],
    'ta.min': ['source', (st, v) => running(st, (p) => (isNa(p) ? v : isNa(v) ? p : Math.min(p, v))), S],
    'ta.change': ['source, length', change, S], 'ta.mom': ['source, length', change, S],
    'ta.roc': ['source, length', (st, v, l) => { const x = back(st, v, l); return (100 * (v - x)) / x; }, S],
    'ta.cum': ['source', cum, S],
    'ta.rising': ['source, length', rising(1), S], 'ta.falling': ['source, length', rising(-1), S],
    'ta.crossover': ['source1, source2', cross(true, false), S], 'ta.crossunder': ['source1, source2', cross(false, true), S],
    'ta.cross': ['source1, source2', cross(true, true), S],
    'ta.barssince': ['condition', (st, c) => running(st, (p) => (!isNa(c) && c ? 0 : isNa(p) ? NaN : p + 1)), S],
    'ta.valuewhen': ['condition, source, occurrence', (st, c, v, k = 0) => {
      const a = (st.v ||= []);
      if (st.vb === rt.i) a.length = st.vl; else { st.vb = rt.i; st.vl = a.length; }
      if (!isNa(c) && c) a.push(v);
      const x = a[a.length - 1 - k];
      return x === undefined ? NaN : x;
    }, S],
    'ta.pivothigh': ['source, leftbars, rightbars', pivot(true), S], 'ta.pivotlow': ['source, leftbars, rightbars', pivot(false), S],
    'ta.rsi': ['source, length', rsi, S],
    'ta.macd': ['source, fastlen, slowlen, siglen', (st, v, f, s, g) => {
      const m = ema(sub(st, 'f'), v, f) - ema(sub(st, 's'), v, s), sig = ema(sub(st, 'g'), m, g);
      return [m, sig, m - sig];
    }, S],
    'ta.bb': ['series, length, mult', bands, S],
    'ta.bbw': ['series, length, mult', (st, v, l, m) => { const [b, u, d] = bands(st, v, l, m); return (100 * (u - d)) / b; }, S],
    'ta.kc': ['series, length, mult, useTrueRange', keltner, S],
    'ta.kcw': ['series, length, mult, useTrueRange', (st, v, l, m, u) => { const [b, x, d] = keltner(st, v, l, m, u); return (x - d) / b; }, S],
    'ta.stoch': ['source, high, low, length', (st, c, h, l, k) => { const lo = lowest(sub(st, 'l'), l, k); return (100 * (c - lo)) / (highest(sub(st, 'h'), h, k) - lo); }, S],
    'ta.cci': ['source, length', (st, v, l) => (v - sma(sub(st, 'm'), v, l)) / (0.015 * dev(sub(st, 'd'), v, l)), S],
    'ta.cmo': ['series, length', (st, v, l) => {
      const d = change(sub(st, 'd'), v), u = winSum(sub(st, 'u'), Math.max(d, 0), l), w = winSum(sub(st, 'w'), Math.max(-d, 0), l);
      return (100 * (u - w)) / (u + w);
    }, S],
    'ta.cog': ['source, length', (st, v, l) => { const w = win(st, v, l); return w ? -w.reduce((a, x, j) => a + x * (w.length - j), 0) / sumOf(w) : NaN; }, S],
    'ta.tsi': ['source, short_length, long_length', (st, v, s, l) => {
      const d = change(sub(st, 'd'), v);
      return ema(sub(st, 'a'), ema(sub(st, 'b'), d, l), s) / ema(sub(st, 'x'), ema(sub(st, 'y'), Math.abs(d), l), s);
    }, S],
    'ta.mfi': ['series, length', (st, v, l) => {
      const d = change(sub(st, 'd'), v), vol = A.volume[rt.i];
      return ratioOf(winSum(sub(st, 'u'), isNa(d) ? NaN : d > 0 ? v * vol : 0, l), winSum(sub(st, 'w'), isNa(d) ? NaN : d < 0 ? v * vol : 0, l));
    }, S],
    'ta.wpr': ['length', (st, l) => { const h = highest(sub(st, 'h'), A.high[rt.i], l); return (100 * (A.close[rt.i] - h)) / (h - lowest(sub(st, 'l'), A.low[rt.i], l)); }, S],
    'ta.tr': ['handle_na', trueRange],
    'ta.atr': ['length', atr, S],
    'ta.dmi': ['diLength, adxSmoothing', dmi, S],
    'ta.supertrend': ['factor, atrPeriod', supertrend, S],
    'ta.sar': ['start, inc, max', sar, S],
    'ta.vwap': ['source, anchor, stdev_mult', vwap, S],
    'ta.obv': ['', (st) => cum(st, Math.sign(nzz(change(sub(st, 'd'), A.close[rt.i]))) * nzz(A.volume[rt.i])), S],
    'ta.accdist': ['', (st) => { const i = rt.i, r = A.high[i] - A.low[i]; return cum(st, r ? ((2 * A.close[i] - A.low[i] - A.high[i]) / r) * A.volume[i] : 0); }, S],
    'ta.pvt': ['', (st) => { const c = A.close[rt.i], p = back(sub(st, 'd'), c); return cum(st, ((c - p) / p) * A.volume[rt.i]); }, S],

    // --- math
    ...math1,
    'math.round': ['number, precision', (v, d) => (isNa(v) ? NaN : round(v, d))],
    'math.round_to_mintick': ['number', (v) => (isNa(v) ? NaN : Number((Math.round(v / rt.mintick) * rt.mintick).toFixed(10)))],
    'math.pow': ['base, exponent', (a, b) => a ** b],
    'math.max': ['*', (...a) => (a.some(isNa) ? NaN : Math.max(...a))],
    'math.min': ['*', (...a) => (a.some(isNa) ? NaN : Math.min(...a))],
    'math.avg': ['*', (...a) => avgOf(a)],
    'math.sum': ['source, length', (st, v, l) => { const w = winNa(st, v, l); return w ? sumOf(w) : NaN; }, S],
    'math.random': ['min, max, seed', seedRandom, S],
    'math.todegrees': ['radians', (v) => (v * 180) / Math.PI], 'math.toradians': ['degrees', (v) => (v * Math.PI) / 180],

    // --- text and colors
    'str.tostring': ['value, format', (v, f) => toText(v, f, rt.mintick)],
    'str.tonumber': ['string', (s) => (typeof s === 'string' && s.trim() !== '' ? Number(s) : NaN)],
    'str.length': ['string', (s) => (isNa(s) ? 0 : s.length)],
    'str.contains': ['source, str', (s, x) => String(s).includes(x)], 'str.startswith': ['source, str', (s, x) => String(s).startsWith(x)],
    'str.endswith': ['source, str', (s, x) => String(s).endsWith(x)],
    'str.pos': ['source, str', (s, x) => { const k = String(s).indexOf(x); return k < 0 ? NaN : k; }],
    'str.substring': ['source, begin_pos, end_pos', (s, a, b) => String(s).substring(a, b)],
    'str.replace': ['source, target, replacement, occurrence', (s, a, b, k = 0) => { const x = String(s).split(a); return x.length > k + 1 ? x.slice(0, k + 1).join(a) + b + x.slice(k + 1).join(a) : s; }],
    'str.replace_all': ['source, target, replacement', (s, a, b) => String(s).split(a).join(b)],
    'str.upper': ['source', (s) => String(s).toUpperCase()], 'str.lower': ['source', (s) => String(s).toLowerCase()],
    'str.trim': ['source', (s) => String(s).trim()], 'str.split': ['string, separator', (s, x) => String(s).split(x)],
    'str.repeat': ['source, repeat, separator', (s, k, x = '') => new Array(Math.max(0, Math.min(1000, k))).fill(s).join(x)],
    'str.format': ['*', (f, ...a) => String(f).replace(/\{(\d+)(?:,\s*(number|date|time)(?:,\s*([^}]*))?)?\}/g, (m, k, kind, how) => {
      const v = a[Number(k)];
      if (kind === 'date' || kind === 'time') return isNa(v) ? 'NaN' : formatTime(v + rt.offset * 1000, how || (kind === 'date' ? 'yyyy-MM-dd' : 'HH:mm:ss'));
      const named = { integer: '#', percent: '#%', currency: '$#,##0.00' }[how];
      return toText(v, named || how || (kind === 'number' ? '#,###.###' : '#.###'), rt.mintick);
    })],
    'str.format_time': ['time, format, timezone', (ms, f = "yyyy-MM-dd'T'HH:mm:ss", tz = undefined) => (isNa(ms) ? 'NaN' : formatTime(local(ms, tz), f))],
    'color.new': ['color, transp', recolor], 'color.rgb': ['red, green, blue, transp', makeColor],
    'color.from_gradient': ['value, bottom_value, top_value, bottom_color, top_color', gradient],
    'color.r': ['color', (c) => parseColor(c)?.[0] ?? NaN], 'color.g': ['color', (c) => parseColor(c)?.[1] ?? NaN], 'color.b': ['color', (c) => parseColor(c)?.[2] ?? NaN],
    'color.t': ['color', (c) => { const v = parseColor(c); return v ? 100 - v[3] * 100 : NaN; }],

    // --- dates
    ...Object.fromEntries(Object.keys(DATE_PARTS).map((k) => [k, dateFn(k)])),
    time: ['timeframe, session, timezone', (tf, session, tz) => rt.timeOf(tf, session, tz, local)],
    timestamp: ['*', (...a) => {
      if (typeof a[0] === 'string' && a.length === 1) { const v = Date.parse(/\d:\d|T/.test(a[0]) || !/^\d{4}-/.test(a[0]) ? (/(?:Z|GMT|UTC|[+-]\d{2}:?\d{2})\s*$/.test(a[0]) ? a[0] : `${a[0]} UTC`) : a[0]); return v; }
      const tz = typeof a[0] === 'string' ? a.shift() || undefined : undefined;
      const [y, mo, d = 1, h = 0, mi = 0, s = 0] = a;
      const wall = Date.UTC(y, mo - 1, d, h, mi, s);
      return tz === undefined ? wall - rt.offset * 1000 : wall - zoneOffset(wall - zoneOffset(wall, tz), tz);
    }],
    'timeframe.in_seconds': ['timeframe', (tf) => (tf === undefined || tf === '' ? rt.tfSec : tfSeconds(tf))],
    'timeframe.from_seconds': ['seconds', tfName],
    'timeframe.change': ['timeframe', (tf) => rt.i === 0 || tfBucket(A.time[rt.i], tf, rt.dayStart) !== tfBucket(A.time[rt.i - 1], tf, rt.dayStart)],

    // --- arrays and maps
    'array.new': newArray(NaN), 'array.new_float': newArray(NaN), 'array.new_int': newArray(NaN), 'array.new_bool': newArray(false),
    'array.new_string': newArray(''), 'array.new_color': newArray(NaN), 'array.new_line': newArray(NaN), 'array.new_label': newArray(NaN), 'array.new_box': newArray(NaN),
    'array.from': ['*', (...a) => a],
    'array.size': ['id', (a) => arr(a).length],
    'array.get': ['id, index', (a, i) => a[at(a, i)]], 'array.set': ['id, index, value', (a, i, v) => { a[at(a, i)] = v; }],
    'array.push': ['id, value', (a, v) => { if (arr(a).length >= 100000) throw new Error('An array can have at most 100,000 values'); a.push(v); }],
    'array.pop': ['id', (a) => { if (!arr(a).length) throw new Error("Can't take a value from an empty array"); return a.pop(); }],
    'array.shift': ['id', (a) => { if (!arr(a).length) throw new Error("Can't take a value from an empty array"); return a.shift(); }],
    'array.unshift': ['id, value', (a, v) => { arr(a).unshift(v); }],
    'array.insert': ['id, index, value', (a, i, v) => { arr(a).splice(i, 0, v); }],
    'array.remove': ['id, index', (a, i) => a.splice(at(a, i), 1)[0]],
    'array.clear': ['id', (a) => { arr(a).length = 0; }],
    'array.first': ['id', (a) => a[at(a, 0)]], 'array.last': ['id', (a) => a[at(a, arr(a).length - 1)]],
    'array.includes': ['id, value', (a, v) => arr(a).includes(v)],
    'array.indexof': ['id, value', (a, v) => arr(a).indexOf(v)], 'array.lastindexof': ['id, value', (a, v) => arr(a).lastIndexOf(v)],
    'array.fill': ['id, value, index_from, index_to', (a, v, x, y) => { arr(a).fill(v, x, y); }],
    'array.copy': ['id', (a) => [...arr(a)]], 'array.slice': ['id, index_from, index_to', (a, x, y) => arr(a).slice(x, y)],
    'array.concat': ['id1, id2', (a, b) => { for (const v of arr(b)) arr(a).push(v); return a; }],
    'array.reverse': ['id', (a) => { arr(a).reverse(); }],
    'array.sort': ['id, order', (a, o) => { arr(a).sort((x, y) => order(o) * compare(x, y)); }],
    'array.sort_indices': ['id, order', (a, o) => arr(a).map((_, i) => i).sort((x, y) => order(o) * compare(a[x], a[y]))],
    'array.join': ['id, separator', (a, s = ',') => arr(a).map((v) => toText(v, undefined, rt.mintick)).join(s)],
    'array.sum': stat(sumOf), 'array.avg': stat(avgOf), 'array.median': stat(medianOf), 'array.mode': stat(modeOf),
    'array.max': ['id, nth', (a, k = 0) => sorted(clean(arr(a))).at(-1 - k) ?? NaN], 'array.min': ['id, nth', (a, k = 0) => sorted(clean(arr(a)))[k] ?? NaN],
    'array.range': stat((a) => (a.length ? sorted(a).at(-1) - sorted(a)[0] : NaN)),
    'array.stdev': ['id, biased', (a, b) => Math.sqrt(varOf(clean(arr(a)), b))], 'array.variance': ['id, biased', (a, b) => varOf(clean(arr(a)), b)],
    'array.percentile_nearest_rank': ['id, percentage', (a, p) => pctNearest(clean(arr(a)), p)],
    'array.percentile_linear_interpolation': ['id, percentage', (a, p) => pctLinear(clean(arr(a)), p)],
    'map.new': ['', () => new Map()],
    'map.put': ['id, key, value', (m, k, v) => { const old = m.get(k); m.set(k, v); return old === undefined ? NaN : old; }],
    'map.get': ['id, key', (m, k) => { const v = m.get(k); return v === undefined ? NaN : v; }],
    'map.contains': ['id, key', (m, k) => m.has(k)], 'map.size': ['id', (m) => m.size],
    'map.keys': ['id', (m) => [...m.keys()]], 'map.values': ['id', (m) => [...m.values()]],
    'map.remove': ['id, key', (m, k) => { const v = m.get(k); m.delete(k); return v === undefined ? NaN : v; }],
    'map.clear': ['id', (m) => { m.clear(); }], 'map.copy': ['id', (m) => new Map(m)],
  };
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
function formatTime(ms, f) {
  const d = new Date(ms), two = (v) => String(v).padStart(2, '0'), h = d.getUTCHours();
  const parts = {
    yyyy: () => d.getUTCFullYear(), yy: () => two(d.getUTCFullYear() % 100), MMMM: () => MONTHS[d.getUTCMonth()], MMM: () => MONTHS[d.getUTCMonth()].slice(0, 3),
    MM: () => two(d.getUTCMonth() + 1), M: () => d.getUTCMonth() + 1, dd: () => two(d.getUTCDate()), d: () => d.getUTCDate(),
    HH: () => two(h), H: () => h, hh: () => two(h % 12 || 12), h: () => h % 12 || 12, mm: () => two(d.getUTCMinutes()), m: () => d.getUTCMinutes(),
    ss: () => two(d.getUTCSeconds()), s: () => d.getUTCSeconds(), a: () => (h < 12 ? 'AM' : 'PM'), EEEE: () => DAYS[d.getUTCDay()], EEE: () => DAYS[d.getUTCDay()].slice(0, 3),
  };
  return String(f).replace(/'([^']*)'|yyyy|yy|MMMM|MMM|MM|M|dd|d|HH|H|hh|h|mm|m|ss|s|a|EEEE|EEE/g, (m, q) => (q !== undefined ? q : String(parts[m]())));
}
