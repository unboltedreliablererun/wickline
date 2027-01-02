// Why something moved on a past day: the headline most outlets had then, from the app's server (/api/news/find, a Google
// News search). Used by the Screener's "Big themes" and the event finder. What was written most isn't always the reason.

import { apiUrl } from './env.js';
import { later } from './background-timer.js';
import { NEWS_KINDS, names } from './stock-news.js';

const DAY = 86400, GAP_MS = 1300;
const ROSE = /\b(rises?|rose|jump(?:s|ed)?|soar(?:s|ed)?|surg(?:es|ed|ing)|rall(?:y|ies|ied)|gain(?:s|ed)?|climb(?:s|ed)?|rebound(?:s|ed)?|higher|record high|spikes?)\b/i;
const FELL = /\b(falls?|fell|drop(?:s|ped)?|plunge[sd]?|slid(?:es?)?|slump(?:s|ed)?|sink(?:s)?|sank|tumble[sd]?|crash(?:es|ed)?|sell-?off|lower|plummet(?:s|ed)?|los(?:es|ses))\b/i;
/** Whether a headline speaks of the other direction only. */
const wrongWay = (title, up) => (up ? FELL.test(title) && !ROSE.test(title) : ROSE.test(title) && !FELL.test(title));

/** The headline for a symbol's big day: the one most outlets had that doesn't say the opposite of what happened; null when there is none. */
export function pickDay(stories, up) {
  const fits = stories.filter((s) => !wrongWay(s.title, up));
  return fits.find((s) => s.outlets >= 2) || fits[0] || null;
}

/** "Moderna, Inc." → "Moderna": what to search for. */
export const shortName = (n) => String(n || '').replace(/\b(common stock|ordinary shares|class [a-c]|american depositary.*|ads|inc|corp|corporation|incorporated|co|company|ltd|limited|plc|holdings?|group|n\.?v|s\.?a|ag|se)\b\.?/gi, ' ').replace(/[,.()]+(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim();

/** What a single stock's day is searched with, and the story that fits best: one that names the company. */
export const searchFor = (s, n) => `"${shortName(n) || s}" stock`;
export const pickStock = (stories, s, n, up) => pickDay(stories.filter((x) => names(x.title, s, shortName(n))), up);
/** What kind of news a headline is, [id, label], or null. Unlike the week's news, also from "Here's why it jumped". */
export const reasonKind = (title) => NEWS_KINDS.find(([, , re]) => re.test(title)) || null;

/** Looks headlines up one after the other and keeps them until the app closes. */
export class MoveReasons {
  constructor(onFound) { this.onFound = onFound; this.kept = new Map(); this.queue = []; this.busy = false; this.misses = 0; this.rest = 0; }

  /** The story, null when none was found, undefined while it isn't known. */
  get(key) { return this.kept.get(key); }

  /** list: [{ key, q, day: 'YYYY-MM-DD', pick(stories) }], most important first; earlier wishes are dropped. */
  async want(list) {
    this.queue = list.filter((x) => !this.kept.has(x.key));
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.queue.length && Date.now() > this.rest) {
        const x = this.queue.shift(), t = Date.parse(`${x.day}T00:00:00Z`) / 1000;
        try {
          const r = await fetch(apiUrl(`api/news/find?${new URLSearchParams({ q: x.q, from: Math.floor(t - DAY / 2), to: Math.floor(t + 1.5 * DAY) })}`)), j = await r.json();
          if (!r.ok) throw Object.assign(new Error(j.error), { status: r.status });
          this.kept.set(x.key, x.pick(j.stories || []));
          this.misses = 0;
          this.onFound?.(x.key);
        } catch (e) { if (e.status === 429 || ++this.misses >= 3) { this.rest = Date.now() + 10 * 60000; this.misses = 0; } } // asked too much, or no connection: later
        await new Promise((ok) => { later(ok, GAP_MS); });
      }
    } finally { this.busy = false; }
  }
}
