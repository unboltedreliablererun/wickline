// Moves the user's own keys to another PC in one file locked with a password: the read-only Binance key
// (desktop/binance.mjs), the IBKR token (lib/ibkr.mjs) and the GitHub sync token (lib/sync.mjs).
//
// The page only ever gets the locked text, never a key. The password becomes the lock through scrypt, which
// makes guessing slow, and AES-256-GCM shows a wrong password or a changed file. Opening the file connects
// each account the ordinary way, so every check of a typed key still counts (a Binance key that can trade is refused).

import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto';

const COST = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 }, MIN = 12, MAX_FILE = 100000;
const HEAD = Buffer.from('wickline-keys-1'); // checked along with the contents
const NAMES = { binance: 'Binance', ibkr: 'IBKR', sync: 'GitHub sync' };
const fail = (code, message) => Object.assign(new Error(message), { code });
const lockOf = (password, salt) => new Promise((ok, no) => { scrypt(password.normalize('NFKC'), salt, 32, COST, (e, key) => (e ? no(e) : ok(key))); });

export class KeyFile {
  /** accounts: { binance, ibkr, sync }, each with keys, status() and connect(keys). */
  constructor(accounts) { this.accounts = accounts; }

  /** → { text, names }: every connected account's keys, locked. */
  async export({ password } = {}) {
    const pw = String(password || '');
    if (pw.length < MIN) throw fail('password', `Use a password of at least ${MIN} characters`);
    const keys = Object.fromEntries(Object.keys(NAMES).filter((n) => this.accounts[n]?.keys).map((n) => [n, { ...this.accounts[n].keys }]));
    if (!Object.keys(keys).length) throw fail('none', 'Nothing is connected on this PC yet');
    const salt = randomBytes(16), iv = randomBytes(12), c = createCipheriv('aes-256-gcm', await lockOf(pw, salt), iv);
    c.setAAD(HEAD);
    const data = Buffer.concat([c.update(JSON.stringify(keys), 'utf8'), c.final(), c.getAuthTag()]);
    return { text: `${JSON.stringify({ app: 'wickline', kind: 'keys', version: 1, salt: salt.toString('base64'), iv: iv.toString('base64'), data: data.toString('base64') })}\n`, names: Object.keys(keys).map((n) => NAMES[n]) };
  }

  async open({ text, password } = {}) {
    let f = null;
    try { if (String(text).length <= MAX_FILE) f = JSON.parse(text); } catch { /* said below */ }
    if (f?.app !== 'wickline' || f.kind !== 'keys') throw fail('file', "This isn't a Wickline key file");
    if (f.version !== 1) throw fail('file', "This file comes from a newer Wickline: update this PC's app");
    const [salt, iv, data] = [f.salt, f.iv, f.data].map((x) => Buffer.from(String(x || ''), 'base64'));
    if (salt.length !== 16 || iv.length !== 12 || data.length < 17) throw fail('file', 'The key file is damaged');
    const lock = await lockOf(String(password || ''), salt);
    try {
      const d = createDecipheriv('aes-256-gcm', lock, iv, { authTagLength: 16 });
      d.setAAD(HEAD);
      d.setAuthTag(data.subarray(-16));
      return JSON.parse(d.update(data.subarray(0, -16), undefined, 'utf8') + d.final('utf8'));
    } catch { throw fail('password', 'Wrong password, or the file is damaged'); }
  }

  /** Connects what the file holds. → { results: [{ id, name, ok, error? }] }; one that fails doesn't stop the others. */
  async import(arg) {
    const keys = await this.open(arg);
    const results = await Promise.all(Object.keys(NAMES).filter((n) => keys[n] && this.accounts[n]).map(async (id) => {
      const name = NAMES[id], now = this.accounts[id].keys;
      if (now && Object.keys(keys[id]).every((k) => now[k] === keys[id][k])) return { id, name, ok: true, same: true };
      try { await this.accounts[id].connect(keys[id]); return { id, name, ok: true }; } catch (e) { return { id, name, ok: false, error: e.code ? e.message : 'Something went wrong' }; }
    }));
    return { results };
  }
}

/** Makes the page's questions work in a desktop app. */
export function setupKeyFile({ ipcMain, isAppUrl }, accounts) {
  const file = new KeyFile(accounts);
  for (const name of ['export', 'import']) {
    ipcMain.handle(`keys:${name}`, async (e, arg) => {
      if (!isAppUrl(e.senderFrame?.url || '')) return { error: 'Not allowed' };
      try { return { ok: await file[name](arg) }; } catch (err) { return { error: err.code && err.message ? err.message : 'Something went wrong with the key file', code: err.code || 'other' }; }
    });
  }
  return file;
}
