// The server's search for a past day's headlines (/api/news/find), from the request to the answer; only Google's reply is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../server.mjs';

test('/api/news/find reads the headlines and counts their outlets', async (t) => {
  const real = globalThis.fetch, item = (title, outlet) => `<item><title>${title} - ${outlet}</title><link>https://news.google.com/rss/articles/${outlet}</link><pubDate>Mon, 21 Dec 2026 15:00:00 GMT</pubDate><source url="https://x">${outlet}</source></item>`;
  globalThis.fetch = async (u, o) => (String(u?.url || u).startsWith('https://news.google.com/') ? new Response(`<?xml version="1.0"?><rss><channel>${item('Moderna stock soars on late-stage cancer vaccine trial results', 'Reuters')}${item('Moderna stock soars on late-stage cancer vaccine results', 'CNBC')}</channel></rss>`) : real(u, o));
  const { server, port } = await startServer({ port: 0, host: '127.0.0.1' });
  t.after(() => { globalThis.fetch = real; server.close(); server.closeAllConnections?.(); });
  const from = Date.parse('2026-12-20T12:00:00Z') / 1000, r = await real(`http://127.0.0.1:${port}/api/news/find?q=Moderna&from=${from}&to=${from + 2 * 86400}`), j = await r.json();
  assert.equal(r.status, 200, j.error); assert.equal(j.stories.length, 1); assert.equal(j.stories[0].outlets, 2); assert.match(j.stories[0].title, /^Moderna stock soars/);
});
