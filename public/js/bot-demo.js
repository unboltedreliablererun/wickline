// The bot with orders at Binance, on its Demo Trading ('demo') or with real money ('live'): the broker for
// bot-engine.js, and the regular comparison of what the bot thinks it holds with what the account really holds.
// The orders and the keys are in lib/binance-demo.mjs and lib/binance-live.mjs, inside the desktop apps; this page
// only ever gets the figures.

import { levelsOf } from './bot-engine.js';

const SYNC_MS = 8000, STOPS_MS = 60000, FUND_MS = 600000, MOVED = 0.001; // MOVED: a stop follows after 0.1%
const api = (which) => globalThis.window?.wicklineLite?.[which] || globalThis.window?.wicklineDesktop?.[which];
export const appHas = (which) => !!api(which);
/** A question to the app: the answer, or an error with its code. */
export async function askApp(which, name, arg) {
  const a = api(which);
  if (!a) throw Object.assign(new Error('Only in the desktop apps'), { code: 'none' });
  const r = await a.ask(name, arg);
  if (r?.error) throw Object.assign(new Error(r.error), { code: r.code });
  return r.ok;
}

export class DemoBroker {
  constructor({ which = 'demo', ask = (name, arg) => askApp(which, name, arg), now = Date.now } = {}) {
    Object.assign(this, { ask, now, where: which === 'live' ? 'futures account' : 'demo account' });
    this.remote = true;
    this.turn = Promise.resolve();
    this.odd = new Map(); // coin → times in a row that the account held something else
    this.at = 0; this.stopsAt = 0; this.fundAt = 0; this.seq = 0;
  }

  /** One thing at a time: a comparison in the middle of an order would see half of it. */
  alone(fn) { const p = this.turn.then(fn); this.turn = p.catch(() => {}); return p; }
  /** Names of orders are never used twice. */
  name(p, what) { return `${p.key}${what}${(this.now() % 1e9).toString(36)}${(this.seq++ % 36).toString(36)}`; }

  async open({ key, symbol, side, notional, price, leverage, safety, have }) {
    return this.alone(async () => {
      try { return await this.ask('open', { id: key, symbol, side, usdt: notional, price, leverage, stop: safety, have }); } catch (e) {
        if (e.code === 'unknown' || e.code === 'unsent') (this.engine.state.pending ||= []).push({ id: key, symbol, side });
        throw e;
      }
    });
  }

  async close(p) {
    return this.alone(async () => {
      try { return await this.ask('close', { id: this.name(p, 'c'), symbol: p.symbol, side: p.side, qty: p.qty, stop: p.stop?.id }); } catch (e) {
        if (e.code === 'gone' || e.code === 'unknown') { this.at = 0; this.odd.set(p.symbol, 1); } // look at the account at once
        throw e;
      }
    });
  }

  /** Before a start: the account answers, holds enough, and nets long and short. */
  async ready(engine) {
    const { available } = await this.ask('prepare'), need = engine.state.positions.length ? 0 : engine.equity;
    if (available < need) throw new Error(`Your ${this.where} has ${available.toFixed(0)} USDT free, less than the starting balance of ${need.toFixed(0)}. Lower the starting balance, or add money at Binance`);
    this.symbols = new Set(await this.ask('symbols'));
    this.at = 0; this.stopsAt = 0; this.fundAt = 0;
  }

  /** Called every few seconds while the bot runs. */
  async sync(engine, force = false) {
    if (!force && this.now() - this.at < SYNC_MS) return;
    const marks = await this.alone(() => this.compare(engine));
    this.at = this.now();
    for (const [symbol, mark] of marks) await engine.price(symbol, mark); // targets and the day's limit; may place orders, so after its turn
    if (!marks.length) await engine.limit();
  }

  async compare(engine) {
    const s = engine.state, held = (symbol) => s.positions.filter((p) => p.symbol === symbol), signed = (l) => l.reduce((a, p) => a + (p.side === 'long' ? p.qty : -p.qty), 0);
    // An opening order that never got an answer: what it bought is sold again, the trade is not taken.
    for (const x of [...(s.pending || [])]) {
      const had = await this.ask('undo', { id: x.id, symbol: x.symbol, side: x.side }).catch(() => null);
      if (had === null && (x.tries = (x.tries || 0) + 1) < 40) continue;
      s.pending = s.pending.filter((y) => y !== x);
      if (had) engine.say(`${x.symbol}: an order without an answer had arrived after all, it was closed again`, 'warn', { symbol: x.symbol, side: x.side });
    }
    const { wallet, available, positions } = await this.ask('account'), real = new Map(positions.map((p) => [p.symbol, p])), t = this.now();
    this.account = { t, wallet, available, liq: Object.fromEntries(positions.map((p) => [p.symbol, p.liq])), others: positions.filter((p) => !held(p.symbol).length).map((p) => p.symbol) };
    let stops = null;
    const readStops = async () => (stops ||= await this.ask('stops'));
    for (const symbol of new Set(s.positions.map((p) => p.symbol))) {
      const lots = held(symbol), want = signed(lots), have = real.get(symbol)?.qty || 0;
      if (Math.abs(have - want) <= Math.abs(want) * 0.002) { this.odd.delete(symbol); for (const p of lots) p.ok = t; continue; }
      const times = (this.odd.get(symbol) || 0) + 1;
      this.odd.set(symbol, times);
      if (times < 2) continue; // an order in the middle shows for a moment: only what stays counts
      if (have * want > 0 && Math.abs(have) > Math.abs(want)) { // more than the bot's: somebody added to it
        if (times === 2) engine.say(`${symbol}: the ${this.where} holds more than the bot bought. The rest is left alone`, 'warn', { symbol });
        for (const p of lots) p.ok = t;
        continue;
      }
      let missing = Math.abs(want) - (have * want > 0 ? Math.abs(have) : 0);
      const ids = new Set((await readStops()).map((x) => x.id));
      // Parts whose stop order is gone were stopped; else it was closed by hand, the newest part first.
      for (const p of [...lots].sort((a, b) => (ids.has(a.stop?.id) ? 1 : 0) - (ids.has(b.stop?.id) ? 1 : 0) || b.t - a.t)) {
        if (missing <= Math.abs(want) * 0.002) break;
        const qty = Math.min(p.qty, missing), fired = p.stop && !ids.has(p.stop.id) && await this.ask('fired', { id: p.stop.id }).catch(() => false);
        const f = await this.ask('fills', { symbol, side: p.side, ago: t - (p.ok || p.t) + 60000 }).catch(() => null);
        const price = f?.price || (fired ? p.stop.trigger : real.get(symbol)?.mark || p.last);
        engine.settle(p, { price, qty, fee: f ? (f.fee * qty) / Math.max(f.qty, qty) : price * qty * 0.0005 }, price, fired ? p.stop.why || 'Stop' : 'Closed at Binance');
        missing -= qty;
      }
      this.odd.delete(symbol);
      this.stopsAt = 0; // a stop of what's left may be too large now
    }
    await this.guard(engine, readStops, t);
    if (t - this.fundAt > FUND_MS) await this.fund(engine, t);
    return s.positions.filter((p) => real.has(p.symbol)).map((p) => [p.symbol, real.get(p.symbol).mark]).filter((x, i, l) => x[1] > 0 && l.findIndex((y) => y[0] === x[0]) === i);
  }

  /** Every position has its stop order where it belongs. */
  async guard(engine, readStops, t) {
    const s = engine.state, full = t - this.stopsAt > STOPS_MS;
    if (full) {
      const list = await readStops(), ids = new Set(list.map((x) => x.id)), mine = new Set(s.positions.map((p) => p.stop?.id));
      for (const p of s.positions) if (p.stop && !ids.has(p.stop.id) && !this.odd.has(p.symbol) && p.ok === t) { p.stop = null; }
      for (const x of list) if (s.tag && x.name.startsWith(`${s.tag}n`) && !mine.has(x.id)) await this.ask('cancel', { id: x.id }).catch(() => {}); // left over from a closed position
      this.stopsAt = t;
    }
    for (const p of s.positions) {
      if (this.odd.has(p.symbol)) continue;
      const { stop, why } = levelsOf(p, engine.c.safety), have = p.stop;
      if (have && Math.abs(stop / (have.asked ?? have.trigger) - 1) <= MOVED && !(have.qty > p.qty * 1.001)) { have.why = why; have.qty ||= p.qty; continue; }
      try { p.stop = { ...await this.ask('move', { id: this.name(p, 's'), symbol: p.symbol, side: p.side, qty: p.qty, trigger: stop, old: have?.id }), why, asked: stop, qty: p.qty }; p.tries = 0; } catch (e) {
        if (e.code === 'passed') { this.late(engine, p, why); continue; }
        p.tries = (p.tries || 0) + 1;
        if (p.tries === 1) engine.say(`${p.symbol}: the stop order could not be ${have ? 'moved' : 'placed'}, trying again: ${e.message}`, 'warn', { symbol: p.symbol });
        if (!have && p.tries >= 3) this.late(engine, p, 'No stop possible');
      }
    }
  }

  /** Closes after this turn: the price is past the stop, or Binance takes no stop order. */
  late(engine, p, why) { setTimeout(() => engine.close(p, engine.prices.get(p.symbol) ?? p.last, why), 0); }

  /** Funding Binance paid or took, on the bot's coins only. */
  async fund(engine, t) {
    const s = engine.state, from = s.fundFrom || s.started;
    if (!from) return;
    for (const r of await this.ask('funding', { since: from })) {
      s.fundFrom = Math.max(s.fundFrom || 0, r.t + 1);
      const lots = s.positions.filter((p) => p.symbol === r.symbol && p.t <= r.t), size = lots.reduce((a, p) => a + p.qty, 0);
      if (!lots.length && !s.trades.some((x) => x.symbol === r.symbol && x.t0 <= r.t && x.t1 >= r.t)) continue;
      s.balance += r.v;
      s.funding = (s.funding || 0) + r.v;
      for (const p of lots) p.fund = (p.fund || 0) + (r.v * p.qty) / size;
    }
    this.fundAt = t;
  }
}
