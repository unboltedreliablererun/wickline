// Settings > Move keys to another PC (the Lite app): saves the user's keys to a file locked with a password, and
// opens such a file. The app's own process locks and unlocks it (lib/key-file.mjs); the page never sees a key.

import { downloadFile } from './csv.js';
import { $ } from './util.js';

const api = globalThis.wicklineLite?.keys || null;
const MIN = 12;

export class KeyFileSettings {
  /** onImported(ids): accounts that were connected from a file. */
  constructor({ onImported }) {
    if (!api) return;
    this.onImported = onImported;
    this.box = document.createElement('div');
    this.box.id = 'set-keys';
    this.box.className = 'set-history';
    this.box.innerHTML = `
      <div class="set-sec">Move keys to another PC</div>
      <p class="form-note">Saves your Binance key, IBKR token and GitHub sync token to one file, locked with a password you choose. On the other PC, type the same password and open the file. Delete the file afterwards: anyone with both could use your keys.</p>
      <label><span>Password</span><input id="set-kf-pw" class="field" type="password" autocomplete="new-password" spellcheck="false" placeholder="At least ${MIN} characters"></label>
      <label><span>Repeat it</span><input id="set-kf-pw2" class="field" type="password" autocomplete="new-password" spellcheck="false" placeholder="Only to save a file"></label>
      <p class="form-note set-alpaca-row"><span id="set-kf-status" role="status"></span><span class="spacer"></span>
        <button type="button" id="set-kf-open" class="btn-ghost">Open file</button><button type="button" id="set-kf-save" class="btn-ghost">Save file</button><input type="file" id="set-kf-file" accept=".json,application/json" hidden></p>`;
    ($('#set-sync') || $('#set-binance') || $('#set-history')).after(this.box);
    $('#set-kf-save').addEventListener('click', () => this.saveFile());
    $('#set-kf-open').addEventListener('click', () => {
      if (!$('#set-kf-pw').value) { this.say("Type the file's password first", 'down'); $('#set-kf-pw').focus(); return; }
      $('#set-kf-file').click();
    });
    $('#set-kf-file').addEventListener('change', () => this.openFile());
    for (const id of ['#set-kf-pw', '#set-kf-pw2']) $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); }); // not the settings' own Save
  }

  say(text, tone = '') { const el = $('#set-kf-status'); el.textContent = text; el.style.color = tone ? `var(--${tone})` : ''; }

  async run(text, work) {
    const buttons = [$('#set-kf-open'), $('#set-kf-save')];
    if (buttons[0].disabled) return;
    for (const b of buttons) b.disabled = true;
    this.say(text);
    try { await work(async (p) => { const r = await p; if (r && 'ok' in r) return r.ok; throw new Error(r?.error || "The app didn't answer"); }); } catch (e) { this.say(e.message, 'down'); } finally { for (const b of buttons) b.disabled = false; }
  }

  clear() { $('#set-kf-pw').value = ''; $('#set-kf-pw2').value = ''; } // never left in the page

  saveFile() {
    const password = $('#set-kf-pw').value;
    if (password.length < MIN) { this.say(`Use a password of at least ${MIN} characters`, 'down'); return; }
    if (password !== $('#set-kf-pw2').value) { this.say("The two passwords aren't the same", 'down'); return; }
    this.run('Locking the file…', async (ask) => {
      const { text, names } = await ask(api.export(password)), name = `wickline-keys-${new Date().toLocaleDateString('sv')}.json`;
      downloadFile(name, text, 'application/json');
      this.clear();
      this.say(`Saved ${name}: ${names.join(', ')}`, 'up');
    });
  }

  openFile() {
    const input = $('#set-kf-file'), file = input.files?.[0];
    if (!file) return;
    this.run('Checking the keys, up to a few minutes…', async (ask) => {
      const text = file.size <= 100000 ? await file.text() : '';
      input.value = ''; // the same file can be picked again
      const { results } = await ask(api.import({ text, password: $('#set-kf-pw').value })), bad = results.filter((r) => !r.ok);
      this.clear();
      const good = results.filter((r) => r.ok).map((r) => r.name);
      this.say(`${good.length ? `Connected: ${good.join(', ')}. ` : ''}${bad.map((r) => `${r.name}: ${r.error}`).join('. ')}${bad.length ? '' : 'You can delete the file now.'}`, bad.length ? 'down' : 'up');
      this.onImported(results.filter((r) => r.ok && !r.same).map((r) => r.id));
    });
  }
}
