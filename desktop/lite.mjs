// The built-in server of the Lite app (desktop/lite.cs), which starts it with its own copy of Node:
//   node lite.mjs <data folder>
// It prints "WICKLINE <port>" once it listens, and stops when the window that started it is gone.
import { startServer } from '../server.mjs';

const dataDir = process.argv[2] || null;
// Always the same port when it's free: the page's saved charts, scripts and settings belong to its
// address. Not the full app's ports (41573 on), so both can be open.
const FIRST = 41673;

process.stdin.on('end', () => process.exit(0));
process.stdin.on('error', () => process.exit(0));
process.stdin.resume();

let port = null;
for (let p = FIRST; p < FIRST + 20 && port === null; p++) {
  try { ({ port } = await startServer({ port: p, host: '127.0.0.1', dataDir })); } catch (e) { console.error(`Port ${p}: ${e.code || e.message}`); }
}
if (port === null) process.exit(1);
console.log(`WICKLINE ${port}`);
