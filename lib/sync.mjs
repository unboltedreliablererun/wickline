// The file that keeps the user's setups the same on several PCs, in a private GitHub repository of their own
// (public/js/sync.js decides what goes in and out). This part holds the GitHub token, in the desktop app's own
// process like the Binance key: never given back to the page, encrypted on disk, sent only to api.github.com.
// Only fine-grained tokens are taken, which can be limited to one repository, and only a private repository.

import { hostname } from 'node:os';
import { readFileSync, writeFileSync, renameSync, rmSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const API = 'https://api.github.com', FILE = 'wickline-setups.json', MAX = 20 * 1024 * 1024, WAIT_MS = 30000;
const fail = (code, message) => Object.assign(new Error(message), { code });

/** "owner/name" from that, or from the repository's address; null for anything else. */
export function repoOf(text) {
  const m = /^(?:https?:\/\/(?:www\.)?github\.com\/)?([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([\w.-]{1,100}?)(?:\.git)?\/?$/.exec(String(text || '').trim());
  return m && !/^\.+$/.test(m[2]) ? `${m[1]}/${m[2]}` : null;
}

export class SyncAccount {
  /** crypt: { available(), encrypt(text) → Buffer, decrypt(Buffer) → text }. */
  constructor({ dir, crypt, fetchFn = (...a) => fetch(...a), pc = hostname() }) {
    Object.assign(this, { crypt, fetchFn });
    this.pc = String(pc || 'PC').replace(/[^\w .-]/g, '').slice(0, 40) || 'PC';
    this.file = path.join(dir, 'sync-account.json');
    this.keys = null;
    this.kept = this.lost = false;
    let data;
    try { data = JSON.parse(readFileSync(this.file, 'utf8')).data; } catch { return; }
    try {
      const k = JSON.parse(this.crypt.decrypt(Buffer.from(data, 'base64')));
      if (k.token && repoOf(k.repo)) { this.keys = { token: k.token, repo: k.repo }; this.kept = true; }
    } catch { this.lost = true; } // another computer's or user's
  }

  status() { return { connected: !!this.keys, repo: this.keys?.repo || null, pc: this.pc, kept: this.kept, lost: this.lost }; }

  async connect({ repo, token } = {}) {
    const keys = { repo: repoOf(repo), token: String(token || '').trim() };
    if (!keys.repo) throw fail('format', 'Write the repository as your-name/repository-name, or paste its address');
    if (/^gh[a-z]_/.test(keys.token)) throw fail('format', 'This is a classic token, which can open all your repositories. Create a fine-grained token for this repository only');
    if (!/^github_pat_\w{20,250}$/.test(keys.token)) throw fail('format', 'The token should start with github_pat_: copy it again from GitHub');
    await this.check(keys);
    this.keys = keys;
    this.lost = false;
    this.kept = this.save();
    return this.status();
  }

  save() {
    if (!this.crypt.available()) return false;
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      writeFileSync(`${this.file}.tmp`, JSON.stringify({ data: this.crypt.encrypt(JSON.stringify(this.keys)).toString('base64') }), { mode: 0o600 });
      renameSync(`${this.file}.tmp`, this.file);
      return true;
    } catch { return false; }
  }

  disconnect() {
    this.keys = null;
    this.kept = this.lost = false;
    for (const f of [this.file, `${this.file}.tmp`]) rmSync(f, { force: true });
    return this.status();
  }

  async call(keys, method, where, body) {
    let r;
    try {
      r = await this.fetchFn(`${API}/repos/${keys.repo}${where}`, {
        method, signal: AbortSignal.timeout(WAIT_MS), body: body && JSON.stringify(body),
        headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${keys.token}`, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'Wickline', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      });
    } catch { throw fail('network', 'GitHub can\'t be reached right now'); }
    if (r.status === 401) throw fail('token', 'GitHub doesn\'t accept the token: it may have expired. Create a new one and connect again');
    if (r.status === 429 || (r.status === 403 && r.headers.get('x-ratelimit-remaining') === '0')) throw fail('busy', 'GitHub asks to wait a while');
    if (r.status >= 500) throw fail('network', `GitHub has a problem right now (${r.status})`);
    return r;
  }

  /** The repository must be there and private, each time: it could be made public later. */
  async check(keys) {
    const r = await this.call(keys, 'GET', '');
    if (!r.ok) throw fail('repo', `The token can't open ${keys.repo}: check the name, and that the token was given this repository`);
    if ((await r.json()).private !== true) throw fail('public', `${keys.repo} is public, so anyone could read your setups. Use a private repository`);
  }

  need() { if (!this.keys) throw fail('none', 'Sync isn\'t connected'); return this.keys; }

  /** The saved file: { text, sha }, both null when there is none yet. */
  async read() {
    const keys = this.need();
    await this.check(keys);
    const r = await this.call(keys, 'GET', `/contents/${FILE}`);
    if (r.status === 404) return { text: null, sha: null };
    if (!r.ok) throw fail('rights', 'The token can\'t read files: give it "Contents: Read and write" in GitHub');
    const j = await r.json();
    if (!/^[0-9a-f]{40,64}$/.test(j.sha || '') || j.size > MAX) throw fail('file', `${FILE} in ${keys.repo} can't be read`);
    if (j.encoding === 'base64' && j.content) return { text: Buffer.from(j.content, 'base64').toString('utf8'), sha: j.sha };
    const b = await this.call(keys, 'GET', `/git/blobs/${j.sha}`); // over 1 MB GitHub leaves the content out
    if (!b.ok) throw fail('file', `${FILE} in ${keys.repo} can't be read`);
    return { text: Buffer.from((await b.json()).content || '', 'base64').toString('utf8'), sha: j.sha };
  }

  /** Saves the file over version `sha`. → { sha }, or { conflict: true } when another PC was first. backup: a copy under another name. */
  async write({ text, sha, message, backup } = {}) {
    const keys = this.need();
    if (typeof text !== 'string' || text.length > MAX) throw fail('file', 'Your setups are too large to sync');
    await this.check(keys);
    const name = backup ? `backups/${this.pc.replace(/[ .]/g, '-')}-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.json` : FILE;
    const r = await this.call(keys, 'PUT', `/contents/${encodeURI(name)}`, { message: `${this.pc}: ${String(message || 'setups').slice(0, 100)}`, content: Buffer.from(text, 'utf8').toString('base64'), ...(sha && !backup ? { sha: String(sha) } : {}) });
    if (r.status === 409 || r.status === 422) return { conflict: true };
    if (!r.ok) throw fail('rights', 'The token can\'t save files: give it "Contents: Read and write" in GitHub');
    return { sha: (await r.json()).content?.sha || null, name };
  }
}

/** Makes the page's questions work in a desktop app; the same options as setupIbkr (lib/ibkr.mjs). */
export function setupSync({ ipcMain, isAppUrl, safeStorage, dir }) {
  const account = new SyncAccount({
    dir,
    crypt: {
      available: () => { try { return safeStorage.isEncryptionAvailable() && safeStorage.getSelectedStorageBackend?.() !== 'basic_text'; } catch { return false; } },
      encrypt: (s) => safeStorage.encryptString(s),
      decrypt: (b) => safeStorage.decryptString(b),
    },
  });
  for (const name of ['status', 'connect', 'disconnect', 'read', 'write']) {
    ipcMain.handle(`sync:${name}`, async (e, arg) => {
      if (!isAppUrl(e.senderFrame?.url || '')) return { error: 'Not allowed' };
      try { return { ok: await account[name](arg) }; } catch (err) { return { error: err.code ? err.message : 'Something went wrong with the sync', code: err.code || 'other' }; }
    });
  }
  return account;
}
