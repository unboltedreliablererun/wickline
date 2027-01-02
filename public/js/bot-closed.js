// The sums behind the bot's closed trades page (bot.js). No browser-only imports: node runs this in the unit test.

/** The positions open now by coin: Map symbol → { list, pnl, pct }. pnl in USDT, pct as in the closed trades: of the position's size. */
export function openByCoin(positions, profit) {
  const out = new Map();
  for (const p of positions) {
    const o = out.get(p.symbol) || { list: [], pnl: 0, size: 0 }, v = profit(p), size = p.price * p.qty;
    o.list.push({ side: p.side, t: p.t, rev: !!p.rev, pnl: v, pct: (v / size) * 100 });
    o.pnl += v; o.size += size;
    o.pct = (o.pnl / o.size) * 100;
    out.set(p.symbol, o);
  }
  return out;
}

/** The closed trades added up by coin: [{ symbol, n, won, pnl, pct (average), last (time), side (of the last) }]. */
export function byCoin(trades) {
  const m = new Map();
  for (const t of trades) {
    const c = m.get(t.symbol) || { symbol: t.symbol, n: 0, won: 0, pnl: 0, sum: 0, last: 0 };
    c.n++; c.won += t.pnl > 0; c.pnl += t.pnl; c.sum += t.pct;
    if (t.t1 >= c.last) { c.last = t.t1; c.side = t.side; }
    m.set(t.symbol, c);
  }
  return [...m.values()].map(({ sum, ...c }) => ({ ...c, pct: sum / c.n }));
}

/** Of the coins with closed trades, how those open again do: { n, up, down, pnl } or null without any. */
export function againOf(trades, open) {
  const l = [...new Set(trades.map((t) => t.symbol))].map((s) => open.get(s)).filter(Boolean);
  return l.length ? { n: l.length, up: l.filter((o) => o.pnl > 0).length, down: l.filter((o) => o.pnl < 0).length, pnl: l.reduce((s, o) => s + o.pnl, 0) } : null;
}
