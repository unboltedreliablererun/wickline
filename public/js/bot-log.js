// What the bot's live log shows (bot.js): how much each line matters, and the choices above the log. Everything goes
// on being written; a choice only hides lines. No browser-only imports: node runs this in the unit test.

/** 4 critical, 3 important, 2 ordinary, 1 a coin that was checked. line: { kind, text }, as bot-engine.js and bot.js write them. */
export function levelOf({ kind, text = '' }) {
  if (kind === 'scan') return 1;
  if (isTrade({ kind, text })) return 3;
  if (kind === 'bad') return 4; // a limit was reached, or an order that failed
  // Troubles with an order or the account; the other warnings are signals that weren't taken.
  if (kind === 'warn' && /stop order could not|holds more than the bot|order without an answer|^Can't compare/.test(text)) return 4;
  if (kind === 'warn') return /signal missed|^Left out/.test(text) ? 3 : 2;
  return kind === 'info' ? 3 : 2;
}
/** Opened and closed positions. */
export const isTrade = ({ kind, text = '' }) => kind === 'open' || kind === 'good' || (kind === 'bad' && text.startsWith('Closed '));

/** id → { label, tip, show(line), none: what an empty log says }. */
export const LOG_VIEWS = Object.freeze({
  all: { label: 'Everything', tip: 'Also every coin that was checked', show: () => true, none: 'Nothing yet. Every coin the bot reads and every trade appears here.' },
  normal: { label: 'Without coin checks', tip: 'Also skipped signals and each candle\'s round', show: (l) => levelOf(l) >= 2, none: 'Nothing yet.' },
  important: { label: 'Important', tip: 'Trades, missed signals, starts and stops, limits and problems', show: (l) => levelOf(l) >= 3, none: 'Nothing important yet. Trades, starts and stops, and problems appear here.' },
  trades: { label: 'Trades only', tip: 'Positions opened and closed', show: isTrade, none: 'No trades yet.' },
  critical: { label: 'Critical only', tip: 'Loss limits reached, orders that failed, and differences with Binance', show: (l) => levelOf(l) >= 4, none: 'Nothing critical. Reached loss limits, failed orders and differences with Binance would appear here.' },
});
/** The saved choice; before there was one, a box said whether the coin checks are shown. */
export const viewOf = (o) => (Object.hasOwn(LOG_VIEWS, o?.show ?? '') ? o.show : o?.scans === false ? 'normal' : 'all');

/** Takes the oldest lines out, in place, important and other ones apart: a hundred coin checks must not push a trade out. newest: the list starts with the newest. */
export function trimLog(list, { important, other, newest = false }) {
  let a = 0, b = 0;
  for (const l of list) if (levelOf(l) >= 3) a++; else b++;
  if (a <= important && b <= other) return list;
  const drop = new Set();
  for (let k = 0; k < list.length && (a > important || b > other); k++) {
    const l = list[newest ? list.length - 1 - k : k];
    if (levelOf(l) >= 3 ? a > important && a-- : b > other && b--) drop.add(l);
  }
  const kept = list.filter((l) => !drop.has(l));
  list.length = 0;
  for (const l of kept) list.push(l);
  return list;
}
