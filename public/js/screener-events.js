// The event log in the Screener, for stocks and coins alike: which event the moves count from, the tag a row gets when
// it went clearly up or down since, the two lists, and the sentence about the whole market.
// A row's figures: se, the move in % from the last price before the event to now; ef, to the first close after it.

import { esc, store, fixed } from './util.js';
import { cleanLog, momentOf, typical, STARTERS, SYMBOLS } from './event-moves.js';

const DAY = 86400, LATEST = 30; // days an event counts as "the latest" by itself
const pct = (v, d = 1) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${fixed(Math.abs(v), d)}%`;

/** The event log's events of the past year, newest first, and each symbol's latest own event of the last 90 days. */
export function logged(now = Date.now() / 1000) {
  const log = cleanLog(store.get('events', null)) || cleanLog({ items: STARTERS, symbols: SYMBOLS });
  const items = log.items.filter((e) => momentOf(e) < now && momentOf(e) > now - 360 * DAY).sort((a, b) => momentOf(b) - momentOf(a)), own = new Map();
  for (const e of items) if (e.symbol && !own.has(e.symbol) && momentOf(e) > now - 90 * DAY) own.set(e.symbol, e);
  return { items, own };
}

/** Lists like "Overbought"; limit: the move in % that counts as clear. */
export const eventIdeas = (limit) => [
  { id: 'evup', label: 'Rose after event', hint: `Up ${limit}% or more since an event of your event log`, filter: (r) => r.se >= limit, sort: ['se', -1] },
  { id: 'evdown', label: 'Fell after event', hint: `Down ${limit}% or more since an event of your event log`, filter: (r) => r.se != null && r.se <= -limit, sort: ['se', 1] },
];
const isEventIdea = (id) => id === 'evup' || id === 'evdown';

/** The event in use: the picked one; else the newest when it is at most 30 days old, or when one of the two lists needs one. */
export function activeEvent(items, pick, idea, now = Date.now() / 1000) {
  const found = items.find((e) => e.id === pick);
  if (found) return found;
  const newest = items.find((e) => !e.symbol) || items[0]; // one about everything before a single company's
  return newest && (isEventIdea(idea) || (pick !== 'none' && momentOf(newest) > now - LATEST * DAY)) ? newest : null;
}

/** The options of the event menu. */
export const eventOptions = (items, pick) => [['', 'Latest event'], ['none', 'No event'], ...items.map((e) => [e.id, `${e.date} ${e.name}`])]
  .map(([v, label]) => `<option value="${esc(v)}"${v === (items.some((e) => e.id === pick) || pick === 'none' ? pick : '') ? ' selected' : ''}>${esc(label)}</option>`).join('');

/** "Rose after event +12%", or "Fell, then rose +12%" when the first close went clearly the other way; '' for a small move. */
export function eventTag(r, ev, limit) {
  if (!ev || r.se == null || Math.abs(r.se) < limit) return '';
  const up = r.se > 0, turned = r.ef != null && Math.abs(r.ef) >= limit / 5 && r.ef > 0 !== up;
  const text = turned ? (up ? 'Fell, then rose' : 'Rose, then fell') : up ? 'Rose after event' : 'Fell after event';
  return `<span class="sc-tag ${up ? 'up' : 'down'}" title="${esc(`${ev.name} (${ev.date}). ${r.ef == null ? '' : `First close after it: ${pct(r.ef)}. `}Now: ${pct(r.se)}`)}">${text} ${pct(r.se, 0)}</span>`;
}

/** What the rows shown did since the event, in a sentence, with the industries at both ends. */
export function sinceText(ev, rows, loaded) {
  const all = typical(rows.map((r) => r.se)), name = esc(`${ev.name} (${ev.date})`);
  if (!all) return loaded ? `${name}: no prices from before it yet.` : `${name}: loading prices…`;
  const by = new Map();
  for (const r of rows) if (r.ind && r.se != null) by.set(r.ind, [...(by.get(r.ind) || []), r.se]);
  const inds = [...by].filter(([, v]) => v.length >= 3).map(([k, v]) => [k, typical(v).mid]).sort((a, b) => b[1] - a[1]), say = (l) => l.map(([k, v]) => `${esc(k)} ${pct(v)}`).join(', ');
  return `<b>Since ${name}:</b> middle result ${pct(all.mid)}, ${all.up} of ${all.n} up.${inds.length >= 6 ? ` Best industries: ${say(inds.slice(0, 3))}. Worst: ${say(inds.slice(-3).reverse())}.` : ''}`;
}
