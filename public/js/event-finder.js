// Finds events for the event log (event-log.js) without the reader typing them:
//   1. big news about war, trade and central banks, when several outlets report it. News of the last days is added
//      at once; older news only if something moved enough, and what is a week old and moved nothing goes again.
//   3. single large companies that jumped or dropped on something else than earnings: a drug result, a buyout, a big contract.
//   2. days on which a followed stock, coin or commodity moved far more than usual: with the headline most outlets had that day.
// The headlines come from the app's server (/api/news/find, a Google News search). The first time it looks back a year.

import { apiUrl, dataMode } from './env.js';
import { store } from './util.js';
import { later } from './background-timer.js';
import { pickDay, pickStock, reasonKind, searchFor } from './move-reasons.js';
import { TOPICS, WATCH, askFor, bigFor, bigMoves, dayOf, labelOf, movesAfter, typeOf, unixOf, wasBig } from './event-moves.js';

const DAY = 86400, YEAR = 355, NEW = 4, GAP_MS = 1200, EVERY_MS = 30 * 60000;
const POPOUT = new URLSearchParams(globalThis.location?.search || '').get('popout') === '1'; // a chart in its own window: the main one looks
const pause = (ms) => new Promise((ok) => { later(ok, ms); });
const pct = (v) => `${v > 0 ? '+' : '−'}${Math.abs(v).toFixed(1)}%`;

/** Time from a day back to now in pieces of at most `days`, newest first: [[from, to]] in unix seconds. */
export function pieces(from, now, days) {
  const out = [];
  for (let to = now; to > from; to -= days * DAY) out.push([Math.max(from, to - days * DAY), to]);
  return out;
}

/** The stories of a topic worth an event: really about it, and reported by enough outlets (fewer while it is new). */
export function pickTopic(type, stories, now, max = 3) {
  return stories.filter((s) => typeOf(s.title) === type && s.outlets >= (s.first > now - NEW * DAY ? 2 : 3)).slice(0, max);
}

export class EventFinder {
  constructor(log) {
    this.log = log;
    this.state = { on: true, last: 0, ...store.get('eventsFind', {}) };
    this.busy = false;
    this.says = '';
    this.trouble = '';
    if (!POPOUT && globalThis.document) later(() => this.tick(), 45000); // after the charts
  }

  get on() { return this.state.on !== false; }
  setOn(on) { this.state.on = on; this.keep(); if (on) this.run(); }
  keep() { store.set('eventsFind', this.state); }

  async tick() {
    if (this.on && Date.now() - this.state.last * 1000 > EVERY_MS - 60000) await this.run();
    later(() => this.tick(), EVERY_MS);
  }

  say(text) { this.says = text; const b = this.log.body.querySelector('[data-do=find]'); if (b) b.textContent = text; }

  async ask(q, from, to) {
    const r = await fetch(apiUrl(`api/news/find?${new URLSearchParams({ q, from: Math.floor(from), to: Math.floor(to) })}`)), j = await r.json();
    if (!r.ok) throw Object.assign(new Error(j.error || `HTTP ${r.status}`), { status: r.status });
    return j.stories || [];
  }

  /** The last month's jumps of companies worth 10 billion dollars or more, the largest moves first: [{ s, n, d, pct }]. */
  async jumps() {
    try {
      const r = await fetch(apiUrl('api/screener/themes')), j = await r.json();
      return (j.jumps || []).filter((x) => x.m >= 1e10 && Math.abs(x.pct) >= 12).sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct)).slice(0, 25);
    } catch { return []; }
  }

  /** all: the whole year again; else from a day before the last look on (a year the first time). */
  async run(all = false) {
    if (this.busy || (await dataMode()) !== 'server') return;
    this.busy = true;
    this.trouble = '';
    this.say('Reading prices…');
    const now = Date.now() / 1000, from = all || !this.state.last ? now - YEAR * DAY : Math.max(now - YEAR * DAY, this.state.last - 2 * DAY);
    const log = this.log;
    let added = 0, misses = 0;
    log.data = null; // a sync may have changed it
    try {
      await log.load(WATCH);
      const prices = () => new Map([...log.prices].filter(([, p]) => p.closes).map(([s, p]) => [s, p.closes]));
      const moves = (e) => [...prices()].filter(([s]) => !WATCH.includes(s)).map(([s, c]) => [s, movesAfter(c, s, e)]);
      const add = (e) => {
        if (log.log.items.some((x) => x.id === e.id) || log.log.gone?.includes(e.id)) return false;
        log.log.items.push({ note: '', link: '', symbol: '', t: null, auto: true, ...e, name: e.name.slice(0, 200) });
        added++;
        log.save();
        log.render();
        return true;
      };
      const search = async (q, a, b) => {
        if (misses >= 4) return null;
        try { const s = await this.ask(q, a, b); misses = 0; await pause(GAP_MS); return s; }
        catch (e) { misses = e.status === 429 ? 9 : misses + 1; this.trouble = `Headlines couldn't be read: ${e.message}`; await pause(GAP_MS); return null; }
      };
      const told = (s) => `Reported by ${[s.source, ...s.others].join(', ')}${s.outlets > s.others.length + 1 ? ' and others' : ''}.`;

      // 1. The news that moves everything.
      const steps = pieces(from, now, now - from > 40 * DAY ? 10 : 5).flatMap((p) => TOPICS.map((t) => [...p, ...t]));
      for (const [i, [a, b, type, q]] of steps.entries()) {
        this.say(`Reading news ${i + 1} of ${steps.length}…`);
        for (const s of pickTopic(type, await search(q, a, b) || [], now)) {
          const e = { id: `auto-${dayOf(s.first)}-${type}`, name: s.title, type, date: dayOf(s.first), link: s.link, note: told(s) };
          const near = log.log.items.some((x) => x.type === type && !x.symbol && Math.abs(unixOf(x.date) - unixOf(e.date)) <= 2 * DAY);
          if (!near && (s.first > now - NEW * DAY || wasBig(moves(e)))) add(e);
        }
      }
      // Nothing moved within a week after all: not an event.
      const flat = log.log.items.filter((e) => e.auto && !e.symbol && unixOf(e.date) < now - 8 * DAY && prices().size > 3 && !wasBig(moves(e))).map((e) => e.id);
      if (flat.length) log.forget(flat);

      // 2. The days of big moves.
      const days = bigMoves(prices(), log.log.items, { now, days: Math.ceil((now - from) / DAY) + 3, max: 80, times: 3, least: bigFor });
      const list = days.sort((x, y) => strength(y) - strength(x)).slice(0, 60).sort((x, y) => (x.d < y.d ? 1 : -1));
      for (const [i, x] of list.entries()) {
        this.say(`Reading big days ${i + 1} of ${list.length}…`);
        const wide = x.moves.find((m) => m.s.startsWith('^')) || (x.moves.length >= 5 ? { s: '^GSPC' } : null), lead = x.moves[0], ask = wide ? wide.s : lead.s, id = `auto-${x.d}-${ask}`;
        if (log.log.items.some((e) => e.id === id) || log.log.gone?.includes(id)) continue;
        const start = unixOf(x.d), s = pickDay(await search(askFor(ask), start - 0.5 * DAY, start + 1.25 * DAY) || [], lead.pct > 0);
        if (s) add({ id, name: s.title, type: typeOf(s.title, ask), date: x.d, link: s.link, symbol: wide ? '' : lead.s, note: `${x.moves.slice(0, 5).map((m) => `${labelOf(m.s)} ${pct(m.pct)}`).join(', ')} that day. ${told(s)}` });
      }
      // 3. Large companies that jumped or dropped in a day, of all US stocks, unless it was their earnings.
      for (const x of misses < 4 ? await this.jumps() : []) {
        const id = `auto-${x.d}-${x.s}`;
        if (log.log.items.some((e) => e.id === id || (e.symbol === x.s && Math.abs(unixOf(e.date) - unixOf(x.d)) <= 2 * DAY)) || log.log.gone?.includes(id) || this.state.seen?.includes(id)) continue;
        this.say(`Reading why ${x.s} moved…`);
        const start = unixOf(x.d), found = await search(searchFor(x.s, x.n), start - 0.5 * DAY, start + 1.25 * DAY);
        if (!found) break;
        this.state.seen = [...(this.state.seen || []), id].slice(-300);
        const s = pickStock(found, x.s, x.n, x.pct > 0), kind = s && reasonKind(s.title)?.[0];
        if (s && kind !== 'earnings' && kind !== 'rating') add({ id, name: s.title, type: typeOf(s.title, x.s), date: x.d, link: s.link, symbol: x.s, note: `${x.s} ${pct(x.pct)} that day. ${told(s)}` });
      }
      if (misses < 4) { this.state.last = Math.floor(now); this.keep(); } // else the next look starts where this one did
    } catch (e) { this.trouble = e.message; } finally {
      this.busy = false;
      this.found = added;
      log.render();
    }
  }
}

/** How unusual a day was, to keep the clearest ones when there are many. */
const strength = (x) => Math.max(...x.moves.map((m) => Math.abs(m.pct) / bigFor(m.s))) + x.moves.length * 0.2;
