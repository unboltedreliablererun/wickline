// The bot's own rules: which signals go first, the total loss limit, added funds. node test/bot-engine.test.mjs
import assert from 'node:assert/strict';
import { BotEngine, cleanConfig, levelsOf, newState, placeOf, practiceBroker, statsOf } from '../public/js/bot-engine.js';
import { GUIDE, guideFor, plan } from '../public/js/bot-guide.js';

const F = 14400;
let T = (Math.floor(1.8e9 / F) * F + 5) * 1000;
/** 300 candles that moved `month` % over the last 180, and the price now. */
const candles = (month, live = 100) => { const due = Math.floor(T / 1000 / F) * F - F; return [...Array.from({ length: 300 }, (_, k) => { const c = k <= 119 ? 100 / (1 + month / 100) : 100; return { time: due - (299 - k) * F, open: c, high: c, low: c, close: c, volume: 5 }; }), { time: due + F, open: live, high: live, low: live, close: live, volume: 1 }]; };
const MOVES = { A: 0, B: -30, C: 25, D: 30, E: 90 }, broken = new Set(), live = {};
const make = (c = {}, broker = practiceBroker) => new BotEngine({ state: newState(cleanConfig({ coins: Object.keys(MOVES), btc: 'off', balance: 1000, size: 10, max: 3, order: 'month', ...c })), broker, now: () => T,
  candles: async (s) => { if (broken.has(s)) throw new Error('net'); return candles(MOVES[s.replace('USDT', '')] ?? 0, live[s] ?? 100); },
  run: async () => ({ equity: [100], next: { orders: [{ type: 'entry', id: 'Long', dir: 'long' }], lots: [], exits: [] } }) });
const held = (e) => e.state.positions.map((p) => p.symbol[0]).join('');
const read = async (e) => { for (const s of e.waiting()) await e.check(s).catch(() => {}); };

assert.deepEqual([placeOf('long', 25), placeOf('short', -25), placeOf('long', 50), placeOf('long', -25), placeOf('short', 25), placeOf('long', null)], [0, 0, 1, 2, 2, 1]);
assert.equal(cleanConfig({}).order, 'list');
assert.equal(cleanConfig({ order: 'x', floor: -5 }).floor, 0);

{ // the coin list's own order: at once
  const e = make({ order: 'list' });
  await read(e);
  assert.equal(held(e), 'ABC');
}
{ // last month's move first; the price of now, not of when it was read; kept over a restart
  const e = make();
  await read(e);
  assert.equal(held(e), '');
  const again = make();
  again.state = JSON.parse(JSON.stringify(e.state));
  live.CUSDT = 110;
  T += 60000;
  await again.openQueue();
  assert.equal(held(again), 'CDA');
  assert.ok(Math.abs(again.state.positions[0].price - 110) < 0.2);
  assert.equal(again.state.queue.length, 0);
  assert.equal(again.journal.filter((j) => j.skipped === 'max open').length, 2);
  delete live.CUSDT;
}
{ // one coin that can't be read holds the rest up for ten minutes, no longer
  const e = make();
  broken.add('EUSDT');
  await read(e);
  await e.openQueue();
  assert.equal(held(e), '');
  T += 601000;
  await e.openQueue();
  assert.equal(held(e), 'CDA');
  broken.clear();
}
{ // hours later the signals are old
  const e = make();
  await read(e);
  T += 2 * 3600000;
  await e.openQueue();
  assert.equal(held(e), '');
  assert.equal(e.journal.filter((j) => j.skipped === 'late').length, 5);
  T += 2 * 3600000;
}
{ // the total loss limit closes everything, once, and nothing opens after it, also the next day
  const e = make({ order: 'list', size: 30, floor: 950, dayLoss: 100, safety: 80 }), seen = [];
  e.onEvent = (x) => seen.push(x.kind);
  await read(e);
  await e.price('AUSDT', 90);
  assert.equal(held(e).length, 3);
  await e.price('BUSDT', 92);
  assert.equal(held(e), '');
  assert.equal(seen.filter((k) => k === 'halt').length, 1);
  assert.equal(e.state.trades[0].why, 'Total loss limit');
  T += 86400000;
  await read(e);
  assert.equal(held(e), '');
  assert.equal(e.journal.at(-1).skipped, 'total limit');
}
{ // a close that fails is tried again
  let down = true;
  const e = make({ order: 'list', size: 30, floor: 950, dayLoss: 100, safety: 80 }, { ...practiceBroker, close: async (p, x) => { if (down) throw new Error('net'); return practiceBroker.close(p, x); } });
  await read(e);
  await e.price('AUSDT', 70);
  assert.equal(held(e).length, 3);
  down = false;
  await e.closeAll('Total loss limit');
  assert.equal(held(e), '');
}
{ // the bot's own take profit: the nearest target counts, for shorts below the entry, and off at 0
  const p = { side: 'long', price: 100, id: 'x', exits: [{ takeProfit: 6 }] };
  assert.equal(levelsOf(p, 25, 30).target, 106);
  assert.equal(levelsOf(p, 25, 5).target, 105);
  assert.equal(levelsOf({ ...p, exits: [] }, 25, 0).target, null);
  assert.equal(levelsOf({ ...p, side: 'short', exits: [] }, 25, 30).target, 70);
  const e = make({ order: 'list', target: 10 });
  await read(e);
  await e.price('AUSDT', 109);
  assert.equal(held(e), 'ABC');
  await e.price('AUSDT', 111);
  assert.equal(held(e), 'BC');
  assert.equal(e.state.trades[0].why, 'Take profit');
  await read(e);
  assert.equal(held(e), 'BC'); // not bought again
}
{ // against Bitcoin: skipped, or reversed; a reversed trade ends with the strategy's own, and has none of its stops
  let next = { orders: [{ type: 'entry', id: 'Long', dir: 'long' }], lots: [], exits: [{ stop: 95 }] };
  const weak = { btc: -12, ch30d: 30 }, start = (c) => { const e = make({ order: 'list', max: 9, coins: ['A'], ...c }); e.run = async () => ({ equity: [100], next }); e.bitcoin = async () => -12; return e; };
  const skip = start({ btc: 'strong' }), e = start({ btc: 'reverse' }), long = start({ btc: 'reverse', shorts: false });
  assert.ok(skip.against('long', weak) && !skip.against('short', weak) && !make().against('long', weak));
  for (const x of [skip, e, long]) await x.check('AUSDT');
  assert.equal(held(skip), '');
  assert.equal(held(long), ''); // a reversed short needs shorts, too
  const [p] = e.state.positions;
  assert.deepEqual([p.side, p.rev, p.exits], ['short', true, []]);
  assert.equal(levelsOf(p, 25).stop, p.price * 1.25);
  const later = async (n) => { next = n; T += F * 1000; await e.check('AUSDT'); };
  await later({ orders: [], lots: [{ id: 'Long', side: 'long', time: 0 }], exits: [{ stop: 95 }] });
  assert.equal(e.state.positions[0], p); // the strategy is still in: it stays
  assert.deepEqual(p.exits, []);
  await later({ orders: [], lots: [], exits: [] });
  assert.equal(held(e), '');
  assert.deepEqual([e.state.trades[0].rev, e.state.trades[0].side], [true, 'short']);
  await later({ orders: [{ type: 'entry', id: 'Long', dir: 'long' }], lots: [], exits: [] });
  await later({ orders: [{ type: 'entry', id: 'Short', dir: 'short' }], lots: [], exits: [] }); // the strategy turns: its short is with Bitcoin
  assert.deepEqual(e.state.positions.map((x) => [x.side, x.id, !!x.rev]), [['short', 'Short', false]]);
}
{ // added money is no profit, no drop, and makes the next trade larger
  const e = make({ order: 'list' });
  e.state.points.push([T - 1000, 1000]);
  e.newDay();
  e.addFunds(500);
  assert.equal(e.equity - e.paidIn, 0);
  assert.equal(statsOf(e.state, e.equity).drawdown, 0);
  assert.equal(e.state.day.equity, 1500);
  await e.check('AUSDT');
  assert.ok(Math.abs(e.state.positions[0].qty * 100 - 150) < 0.2);
  e.state.points.push([T + 1, 1350]);
  T += 1000;
  assert.ok(Math.abs(statsOf(e.state, 1400).drawdown - 10) < 1e-9);
}
for (const key of Object.keys(GUIDE)) for (const c of [{}, { strategy: 'script:x', tf: '1h', source: 'list' }, { source: 'gainers', size: 7, floor: 350, target: 30, order: 'month', shorts: false }, { btc: 'reverse' }, { source: 'all', btc: 'any', strategy: 'Golden Cross' }]) assert.doesNotMatch(guideFor(key, cleanConfig(c), 500) + plan(cleanConfig(c), 500), /undefined|NaN|null|\[object/, key);
console.log('bot engine: all ok');
