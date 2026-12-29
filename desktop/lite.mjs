// The built-in server of the Lite app (desktop/lite.cs), which starts it with its own copy of Node:
//   node lite.mjs <data folder>
// It prints "WICKLINE <port>" once it listens, and stops when the window that started it is gone.
//
// It also holds the user's Binance account and Interactive Brokers reports, read only (desktop/binance.mjs
// and lib/ibkr.mjs, the same as in the full app).
// So is the GitHub token that syncs the user's setups between PCs (lib/sync.mjs).
// The page's questions come in through the window, never through the server, which other programs can reach:
//   in:   LOCK <base64>                      first: the key that encrypts the saved Binance key (empty: none)
//         <number> {"id":…,"name":…,"arg":…}  a question of the page
//   out:  BINANCE <number> {"id":…,"answer":…}
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import path from 'node:path';
import { startServer } from '../server.mjs';
import { setupDemo } from '../lib/binance-demo.mjs';
import { setupLive } from '../lib/binance-live.mjs';
import { setupIbkr } from '../lib/ibkr.mjs';
import { setupKeyFile } from '../lib/key-file.mjs';
import { setupSync } from '../lib/sync.mjs';
import { setupBinance } from './binance.mjs';

const dataDir = process.argv[2] || null;
// Always the same port when it's free: the page's saved charts, scripts and settings belong to its
// address. Not the full app's ports (41573 on), so both can be open.
const FIRST = 41673;

const questions = new Map(); // name → handler
function openAccount(lock) {
  const app = {
    ipcMain: { handle: (name, fn) => questions.set(name, fn) },
    isAppUrl: () => true, // the window passes on only what its own page asks (lite.cs)
    dir: path.dirname(dataDir),
    safeStorage: {
      isEncryptionAvailable: () => lock.length === 32,
      encryptString: (text) => {
        const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', lock, iv);
        return Buffer.concat([iv, c.update(text, 'utf8'), c.final(), c.getAuthTag()]);
      },
      decryptString: (b) => {
        const d = createDecipheriv('aes-256-gcm', lock, b.subarray(0, 12), { authTagLength: 16 });
        d.setAuthTag(b.subarray(-16));
        return d.update(b.subarray(12, -16), undefined, 'utf8') + d.final('utf8');
      },
    },
  };
  const accounts = { binance: setupBinance(app), ibkr: setupIbkr(app), sync: setupSync(app) };
  setupDemo(app); // the bot's orders on Binance's Demo Trading: pretend money only (lib/binance-demo.mjs)
  setupLive(app); // and with real money, a key and limits of its own (lib/binance-live.mjs)
  setupKeyFile(app, accounts); // the user's keys in a file locked with a password, for another PC
}

async function onLine(line) {
  if (line.startsWith('LOCK ')) { if (!questions.size && dataDir) openAccount(Buffer.from(line.slice(5), 'base64')); return; }
  const space = line.indexOf(' ');
  let q;
  try { q = JSON.parse(line.slice(space + 1)); } catch { return; }
  const name = String(q?.name), fn = questions.get(name.includes(':') ? name : `binance:${name}`);
  const answer = fn ? await fn({}, q.arg) : { error: 'Not available', code: 'other' };
  process.stdout.write(`BINANCE ${line.slice(0, space)} ${JSON.stringify({ id: q?.id, answer })}\n`);
}

let rest = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (text) => {
  const lines = (rest + text).split('\n');
  rest = lines.pop();
  for (const line of lines) onLine(line.trim()).catch(() => console.error('A question of the page failed'));
});
process.stdin.on('end', () => process.exit(0));
process.stdin.on('error', () => process.exit(0));

let port = null;
for (let p = FIRST; p < FIRST + 20 && port === null; p++) {
  try { ({ port } = await startServer({ port: p, host: '127.0.0.1', dataDir })); } catch (e) { console.error(`Port ${p}: ${e.code || e.message}`); }
}
if (port === null) process.exit(1);
console.log(`WICKLINE ${port}`);
