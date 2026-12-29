// The bot with real money (lib/binance-live.mjs), against a stand-in for Binance: which keys it takes, and its limits.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DemoAccount } from '../lib/binance-demo.mjs';
import { LiveAccount, setupLive } from '../lib/binance-live.mjs';
import { Exchange, KEY, SECRET, clock } from './fake-binance.mjs';

clock.now = 1.8e12;
const dir = mkdtempSync(path.join(tmpdir(), 'live-')), REAL = ['https://fapi.binance.com', 'https://api.binance.com'];
const crypt = { available: () => true, encrypt: (s) => Buffer.from(s.split('').reverse().join('')), decrypt: (b) => b.toString().split('').reverse().join('') };
let n = 0;
function make(file = path.join(dir, `live${n++}.json`)) {
  const x = new Exchange(REAL);
  x.dual = false;
  return { x, file, a: new LiveAccount({ file, crypt, fetchFn: x.fetch, now: () => clock.now, wait: async () => {} }) };
}
const key = { key: KEY, secret: SECRET, limit: 500 };
const order = (id, more = {}) => ({ symbol: 'AUSDT', side: 'long', usdt: 25, price: 100, leverage: 1, stop: 25, have: 0, id: `wltest${id}`, ...more });
const trades = (x) => x.calls.filter((c) => c.startsWith('POST'));

// keys that can do more are refused, before anything is kept
for (const [right, said] of [['enableWithdrawals', /withdraw/], ['permitsUniversalTransfer', /transfer/], ['enableInternalTransfer', /transfer/], ['enableSpotAndMarginTrading', /spot/], ['somethingNew', /somethingNew/]]) {
  const { x, a } = make();
  x.rights[right] = true;
  await assert.rejects(a.connect(key), said);
  assert.equal(a.status().connected, false);
}
{
  const { x, a } = make();
  x.rights.enableFutures = false;
  await assert.rejects(a.connect(key), /Enable Futures/);
  x.rights.enableFutures = true;
  for (const limit of [undefined, 0, 5, -500, 1e9, 'x']) await assert.rejects(a.connect({ ...key, limit }), /between/);
  await assert.rejects(a.connect({ ...key, key: 'a'.repeat(40) }), /refused the key/);
  assert.ok(!readdirSync(dir).length, 'nothing was written');
}
// kept with its limit, encrypted, never shown; a right turned on later stops the next start
{
  const { x, a, file } = make();
  assert.deepEqual([(await a.connect(key)).limit, a.status().ip], [500, true]);
  assert.ok(!readFileSync(file, 'utf8').includes(SECRET) && !JSON.stringify(a.status()).includes(SECRET));
  const again = new LiveAccount({ file, crypt, fetchFn: x.fetch, now: () => clock.now });
  assert.equal(again.status().limit, 500);
  await again.prepare();
  x.rights.enableWithdrawals = true;
  await assert.rejects(again.prepare(), /withdraw/);
  again.setLimit({ limit: 300 });
  assert.equal(new LiveAccount({ file, crypt }).status().limit, 300);
}
// Hedge Mode is the user's: reported, not switched
{
  const { x, a } = make();
  x.dual = true;
  await a.connect(key);
  await assert.rejects(a.prepare(), /Hedge Mode/);
  assert.equal(x.dual, true);
  assert.equal(trades(x).length, 0);
}
// the limits
{
  const { x, a } = make();
  for (let k = 0; k < 30; k++) x.price[`C${k}USDT`] = 100;
  await a.connect(key);
  await assert.rejects(a.open(order(1, { usdt: 126 })), /quarter/);
  await assert.rejects(a.open(order(2, { leverage: 5 })), /3x/);
  assert.equal(trades(x).length, 0);
  x.fill('BUSDT', 'BUY', 1000, 1); // the user's own position: 2,000 USDT, not the bot's
  for (let k = 0; k < 20; k++) await a.open(order(`a${k}`, { symbol: `C${k}USDT` }));
  assert.equal(x.stops.length, 20);
  await assert.rejects(a.open(order('b', { symbol: 'C25USDT' })), /limit is 500/);
  await a.close({ symbol: 'C0USDT', side: 'long', qty: 0.25, id: 'wlclose1' });
  await a.open(order('c', { symbol: 'C25USDT' }));
  x.set('C1USDT', 70); // stopped out at Binance: its place is free again
  await a.open(order('d', { symbol: 'C26USDT' }));
  await assert.rejects(a.open(order('e', { symbol: 'C27USDT' })), /limit is 500/);
  await assert.rejects(a.open(order('f', { symbol: 'BUSDT', price: 2 })), /limit is 500|isn't the bot's/);
  assert.equal(x.pos.BUSDT.q, 1000);
}
// a page gone wrong can't trade without end
{
  const { x, a } = make();
  await a.connect(key);
  let done = 0;
  await assert.rejects((async () => { for (;;) { await a.open(order(`r${done}`)); await a.close({ symbol: 'AUSDT', side: 'long', qty: 0.25, id: `wlr${done++}x` }); } })(), /45 new trades/);
  assert.equal(done, 45);
  assert.equal(x.pos.AUSDT.q, 0);
  clock.now += 5 * 3600000;
  await a.open(order('later'));
}
// the test order leaves nothing; the demo never talks to the real address, nor this to the demo
{
  const { x, a } = make();
  await a.connect(key);
  const r = await a.trial();
  assert.ok(r.usdt > 0 && !Object.values(x.pos).some((p) => p.q) && !x.stops.length);
  assert.equal(new DemoAccount({ file: path.join(dir, 'none'), crypt }).hostOf('/fapi/v1/order'), 'https://demo-fapi.binance.com');
  for (const c of a.routes) assert.ok(!/withdraw|transfer/i.test(c), c);
}
// only the app's own page may ask, and only what's on the list
{
  const calls = new Map();
  setupLive({ ipcMain: { handle: (k, f) => calls.set(k, f) }, isAppUrl: (u) => u === 'app', safeStorage: { isEncryptionAvailable: () => false }, dir });
  assert.ok([...calls.keys()].every((k) => k.startsWith('live:')) && !calls.has('live:call'));
  assert.equal((await calls.get('live:status')({ senderFrame: { url: 'other' } })).error, 'Not allowed');
  assert.equal((await calls.get('live:status')({ senderFrame: { url: 'app' } })).ok.connected, false);
}
rmSync(dir, { recursive: true, force: true });
console.log('ok: the bot with real money');
