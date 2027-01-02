// The bot page (the robot button): runs a strategy by itself on Binance Futures coins with pretend money, either
// inside the app (practice) or with orders on Binance's Demo Trading, or with real money there (bot-demo.js). Each is a Bot of its own, with
// its own settings, trades and journal, and both can run. bot-engine.js decides; this file brings candles and
// prices, keeps the state and draws the panel under the chart. They run while the app is open, also minimised, in one window only.

import { BotEngine, BOT_DEFAULTS, COST, FEW_COINS, FRAMES, ORDERS, SOURCES, addedTo, btcFor, cleanConfig, levelsOf, newState, nextPart, practiceBroker, problemOf, statsOf } from './bot-engine.js';
import { DemoBroker, appHas, askApp } from './bot-demo.js';
import { engine, scriptStore, TEMPLATES } from './scripts.js';
import { guideFor, plan } from './bot-guide.js';
import { BotCurve, curveOf, dayKey, daysOf, RANGES } from './bot-curve.js';
import { againOf, byCoin, openByCoin } from './bot-closed.js';
import { LOG_VIEWS, levelOf, trimLog, viewOf } from './bot-log.js';
import { aboveOf, lookAt, moodOf } from './bot-market.js';
import { binanceGet, futuresExchangeInfo, QuoteStream } from './datafeed.js';
import { EXCHANGES } from './crypto-screener.js';
import { chime, popUp } from './alerts.js';
import { showWakeHelp } from './wake-help.js';
import { later } from './background-timer.js';
import { cleanLog, dayOf } from './event-moves.js';
import { askConfirm } from './confirm-dialog.js';
import { downloadFile } from './csv.js';
import { $, esc, store, fixed, formatNumber, smartDecimals } from './util.js';
import { locale } from './i18n.js';

const STEP_MS = 4000, GAP_MS = 250, BARS = 1000, WARM_UP = 450, REVIEW_COINS = 150, FEED = 400, KEEP = 300, STILL_MS = 300000; // WARM_UP: candles before the test's start that go into the review file
const ICON = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4.5" y="8" width="15" height="11" rx="2.5"/><path d="M12 8V4.5M2.5 12.5v3M21.5 12.5v3M9 16h6"/></g><circle cx="9.2" cy="12.4" r="1.3" fill="currentColor"/><circle cx="14.8" cy="12.4" r="1.3" fill="currentColor"/><circle cx="12" cy="3.8" r="1.3" fill="currentColor"/></svg>';
const nameOf = (code) => /^\s*strategy\(\s*(['"])(.*?)\1/m.exec(code)?.[2] || '';
const cls = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : '');
const signed = (v, d = 2) => `${v < 0 ? '−' : v > 0 ? '+' : ''}${formatNumber(Math.abs(v), d)}`;
const px = (v) => (v == null ? '—' : formatNumber(v, smartDecimals(v)));
const clock = (ms) => new Date(ms).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
const when = (ms) => new Date(ms).toLocaleString(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

const CSS_TEXT = `
.bot-panel { height: 400px; container-type: inline-size; } .bot-panel .ed-bar { gap: 8px; } .bot-panel .ed-bar button { flex: none; } .bt-views { display: flex; gap: 2px; } .bt-views button { padding: 5px 10px; border-radius: 7px; color: var(--muted); font-size: 13px; white-space: nowrap; } .bt-views button[aria-selected="true"] { background: var(--panel-2); color: var(--text-strong); font-weight: 600; }
.bt-body { flex: 1; min-height: 0; overflow-y: auto; padding: 12px 14px; font-variant-numeric: tabular-nums; } .bt-body.live { display: grid; grid-template-columns: minmax(0, 1fr) 14px minmax(0, var(--log-w, 34%)); overflow: hidden; } .bt-main { display: grid; gap: 12px; align-content: start; overflow-y: auto; min-height: 0; } .bt-side { display: flex; flex-direction: column; min-height: 0; border: 1px solid var(--border); border-radius: 10px; } .bt-page { display: grid; gap: 14px; max-width: 1100px; }
.bt-split { position: relative; cursor: col-resize; touch-action: none; outline: none; } .bt-split::before { content: ""; position: absolute; inset: 0 5px; border-radius: 2px; } .bt-split::after { content: ""; position: absolute; top: 50%; left: 50%; width: 4px; height: 36px; border-radius: 2px; background: var(--border); translate: -50% -50%; } .bt-split:hover::before, .bt-split:focus-visible::before, .bt-split.drag::before { background: var(--border); } .bt-split:hover::after, .bt-split:focus-visible::after, .bt-split.drag::after { background: var(--muted); }
.bt-zoom { display: flex; align-items: center; } .bt-zoom button { min-width: 28px; height: 30px; padding: 0 6px; border-radius: 7px; color: var(--muted); font-weight: 600; font-size: 13px; font-variant-numeric: tabular-nums; } .bt-zoom button:hover:not(:disabled) { background: var(--panel-2); color: var(--text-strong); } .bt-zoom button:disabled { opacity: .35; }
body.bot-alone { display: flex; } body.bot-alone > :is(.topbar, .toolbar, .watchlist, .statusbar), body.bot-alone .workspace > :not(#bot-panel) { display: none !important; } body.bot-alone .workspace { flex: 1; min-width: 0; height: 100%; } body.bot-alone #bot-panel { flex: 1; height: auto !important; border-top: 0; } body.bot-alone #bot-panel > .ed-resize { display: none; } .bt-alone[aria-pressed="true"] { color: var(--accent-text); }
@container (max-width: 1080px) { .bot-panel .ed-title { display: none; } } @container (max-width: 940px) { .bot-panel .ed-bar { flex-wrap: wrap; height: auto; padding-block: 5px; row-gap: 5px; overflow: visible; } }
@container (max-width: 820px) { .bt-body.live { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr) 14px minmax(0, var(--log-h, 45%)); } .bt-split { cursor: row-resize; } .bt-split::before { inset: 5px 0; } .bt-split::after { width: 36px; height: 4px; } }
.bt-pulse { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 16px; color: var(--muted); font-size: 12.5px; } .bt-pulse b { color: var(--text-strong); font-weight: 600; } .bt-pulse .bad { color: var(--down); font-weight: 600; } .bt-tag.on::before { content: ""; display: inline-block; width: 7px; height: 7px; margin-right: 6px; border-radius: 50%; background: currentColor; animation: bt-beat 1.6s infinite; } @keyframes bt-beat { 50% { opacity: .25; } } @media (prefers-reduced-motion: reduce) { .bt-tag.on::before { animation: none; } }
.bt-body.live.nolog { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); } .nolog > :is(.bt-split, .bt-side) { display: none; } .bt-sort { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; color: var(--muted); font-size: 12px; } .bt-sort > span { margin-right: 4px; } .bt-sort button { padding: 4px 9px; border-radius: 6px; color: var(--muted); font-size: 12px; font-weight: 600; } .bt-sort button:hover { color: var(--text-strong); } .bt-sort button[aria-pressed="true"] { background: var(--panel-2); color: var(--text-strong); } .bt-sort .bt-showlog { margin-left: auto; border: 1px solid var(--border); color: var(--text); } .bt-lhead button { width: 24px; height: 24px; border-radius: 6px; color: var(--muted); font-size: 16px; line-height: 1; } .bt-lhead button:hover { background: var(--panel-2); color: var(--text-strong); }
.bt-prog { height: 4px; border-radius: 2px; background: var(--panel-2); overflow: hidden; } .bt-prog i { display: block; height: 100%; background: var(--up); }
.bt-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(285px, 100%), 1fr)); gap: 10px; } .bt-pos { padding: 10px 12px; border: 1px solid var(--border); border-radius: 10px; cursor: pointer; } .bt-pos:hover, .bt-pos:focus-visible { border-color: var(--muted); } .bt-pos.shown { border-color: var(--accent); }
.bt-ptop { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; font-size: 13px; } .bt-ptop b { color: var(--text-strong); } .bt-ptop i { display: grid; place-items: center; width: 17px; height: 17px; border-radius: 4px; background: #B73535; color: #fff; font: 700 11px/1 system-ui, sans-serif; } .bt-ptop i.long { background: #1B7F5C; } .bt-ptop span { padding: 1px 6px; border-radius: 4px; background: var(--panel-2); font-size: 11px; } .bt-ptop button { margin-left: auto; padding: 2px 9px; border: 1px solid var(--border); border-radius: 6px; color: var(--text); font-size: 12px; } .bt-ptop button:hover { color: var(--text-strong); border-color: var(--muted); }
.bt-row { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin-top: 8px; } .bt-row.big { grid-template-columns: repeat(2, minmax(0, 1fr)); margin-top: 0; } .bt-row div:last-child { text-align: right; } .bt-pos small { display: block; color: var(--muted); font-size: 11px; } .bt-row b { display: block; overflow-wrap: anywhere; color: var(--text-strong); font-size: 12.5px; font-weight: 600; } .bt-row.big b { font-size: 18px; font-weight: 700; } .bt-row b.up { color: var(--up); } .bt-row b.down { color: var(--down); } .bt-foot { margin-top: 8px; padding-top: 7px; border-top: 1px solid var(--border); }
.bt-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 12px 14px; border: 1px solid var(--border); border-radius: 10px; } .bt-bar p { flex: 1; min-width: 220px; margin: 0; } .bt-bar p b { display: block; color: var(--text-strong); font-size: 14px; } .bt-bar small { color: var(--muted); font-size: 12px; }
.bt-tag { padding: 3px 9px; border-radius: 999px; background: var(--panel-2); color: var(--text-strong); font-size: 11.5px; font-weight: 700; } .bt-tag.on { background: var(--up); color: #04120c; }
.bt-tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 8px; } .bt-tiles div { padding: 9px 12px; border-radius: 8px; background: var(--panel-2); } .bt-tiles span { display: block; color: var(--muted); font-size: 11.5px; } .bt-tiles b { font-size: 15px; color: var(--text-strong); }
.bt-main .bt-tiles { display: flex; flex-wrap: wrap; gap: 6px; } .bt-main .bt-tiles div { display: flex; align-items: baseline; gap: 7px; padding: 5px 10px; } .bt-main .bt-tiles b { font-size: 13.5px; }
.bt-form { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 12px 14px; } .bt-form label { display: grid; gap: 4px; align-content: start; color: var(--muted); font-size: 12px; } .bt-form .wide { grid-column: 1 / -1; } .bt-form .field { width: 100%; }
.bt-form textarea { min-height: 54px; padding: 8px 10px; resize: vertical; font: 13px/1.4 var(--font); } .bt-form label.check { display: flex; align-items: center; gap: 8px; color: var(--text); font-size: 13px; } .bt-note { margin: 0; color: var(--muted); font-size: 12.5px; line-height: 1.45; } .bt-note.bad { color: var(--down); }
.bt-body h4 { margin: 4px 0 6px; font-size: 13px; color: var(--text-strong); } .bt-scroll { overflow-x: auto; } .bt-body table { width: 100%; border-collapse: collapse; font-size: 12.5px; } .bt-body th { padding: 4px 8px; text-align: right; color: var(--muted); font-weight: 500; white-space: nowrap; } .bt-body td { padding: 6px 8px; text-align: right; border-top: 1px solid var(--border); white-space: nowrap; } .bt-body th:first-child, .bt-body td:first-child { text-align: left; padding-left: 0; }
.bt-body td button.sym { color: var(--text-strong); font-weight: 600; } .bt-body td button.sym:hover { text-decoration: underline; }
.bt-body .up { color: var(--up); } .bt-body .down { color: var(--down); }
.bt-curve { min-width: 0; } .bc-top { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 6px 16px; margin-bottom: 4px; } .bc-read { flex: 1 1 320px; min-height: 42px; color: var(--muted); font-size: 12.5px; } .bc-read > div { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 16px; } .bc-read b { color: var(--text-strong); font-weight: 600; } .bc-read .big { font-size: 15px; } .bc-read b.up { color: var(--up); } .bc-read b.down { color: var(--down); }
.bc-plot { position: relative; height: 230px; outline: none; cursor: crosshair; touch-action: pan-y; } .bc-plot:focus-visible { box-shadow: 0 0 0 2px var(--accent); border-radius: 4px; } .bc-plot svg { display: block; width: 100%; height: 100%; } .bc-plot text { fill: var(--muted); font-size: 11px; } .bc-plot path { fill: none; } .bc-plot .grid { stroke: var(--border); } .bc-plot .zero { stroke: var(--muted); stroke-dasharray: 4 4; } .bc-plot .line { stroke-width: 2; stroke-linejoin: round; } .bc-plot .gap { stroke: var(--muted); stroke-dasharray: 2 4; } .bc-plot .line.up { stroke: var(--up); } .bc-plot .line.down { stroke: var(--down); } .bc-plot .fill.up { fill: color-mix(in srgb, var(--up) 16%, transparent); } .bc-plot .fill.down { fill: color-mix(in srgb, var(--down) 16%, transparent); } .bc-plot :is(rect, circle).up { fill: var(--up); } .bc-plot :is(rect, circle).down { fill: var(--down); } .bc-plot circle { stroke: var(--panel); stroke-width: 1.5; } .bc-plot rect { fill: var(--muted); } .bc-plot rect.on { stroke: var(--text-strong); stroke-width: 1.5; }
.bc-over { position: absolute; inset: 0; pointer-events: none; } .bc-over i { position: absolute; } .bc-over .cx { top: 0; bottom: 18px; width: 1px; background: var(--muted); } .bc-over .dot { width: 10px; height: 10px; margin: -5px 0 0 -5px; border: 2px solid var(--panel); border-radius: 50%; background: var(--text-strong); } .bc-over .dot.up { background: var(--up); } .bc-over .dot.down { background: var(--down); }
.bt-again b { color: var(--text-strong); } .bt-again b.up { color: var(--up); } .bt-again b.down { color: var(--down); } .bt-pick { display: flex; flex-wrap: wrap; gap: 4px; margin-left: auto; } .bt-sort .bt-pick button { border: 1px solid var(--border); } .bt-chip { display: inline-block; padding: 2px 8px; border-radius: 99px; background: var(--panel-2); font-weight: 600; } .bt-body .bt-chip.up { background: color-mix(in srgb, var(--up) 14%, transparent); } .bt-body .bt-chip.down { background: color-mix(in srgb, var(--down) 14%, transparent); } .bt-body .bt-now { padding-left: 18px; } .bt-now.muted { color: var(--muted); }
.bt-lhead { display: flex; align-items: center; gap: 8px; padding: 7px 10px; border-bottom: 1px solid var(--border); font-size: 13px; } .bt-lhead b { color: var(--text-strong); } .bt-lhead .select { margin-left: auto; height: 26px; font-size: 12px; } .bt-log { flex: 1; min-height: 0; overflow-y: auto; padding: 2px 10px 8px; font-size: 12px; color: var(--text); } .bt-log div { padding: 4px 0; border-bottom: 1px solid var(--border); overflow-wrap: anywhere; } .bt-log time { margin-right: 8px; color: var(--muted); } .bt-log .scan, .bt-log .still { color: var(--muted); } .bt-log .crit { font-weight: 600; } .bt-log .crit time::after { content: 'Critical'; margin-left: 8px; padding: 1px 6px; border-radius: 9px; color: var(--down); background: color-mix(in srgb, var(--down) 14%, transparent); font-size: 11px; } .bt-log .open, .bt-log .good, .bt-log .bad, .bt-log .warn { color: var(--text-strong); } .bt-log .good { box-shadow: -10px 0 0 -7px var(--up); } .bt-log .bad { box-shadow: -10px 0 0 -7px var(--down); } .bt-log .open { box-shadow: -10px 0 0 -7px #4FA3F7; } .bt-log button { display: inline; height: auto; min-width: 0; padding: 0; color: inherit; font-size: inherit; font-weight: 600; text-decoration: underline; text-decoration-color: var(--border); text-underline-offset: 2px; } .bt-log button:hover { text-decoration-color: currentColor; }
.bt-tabs { display: flex; gap: 4px; padding: 3px; border-radius: 9px; background: var(--panel-2); width: max-content; max-width: 100%; } .bt-tabs button { padding: 6px 14px; border-radius: 7px; color: var(--muted); font-weight: 600; font-size: 13px; } .bt-tabs button[aria-selected="true"] { background: var(--panel); color: var(--text-strong); } .bt-tabs i { display: inline-block; width: 7px; height: 7px; margin-left: 7px; border-radius: 50%; background: var(--up); }
.bt-real { padding: 2px 9px; border-radius: 99px; background: #B73535; color: #fff; font-weight: 700; font-size: 11.5px; }
.bt-fld { position: relative; } .bt-fld label > span { padding-right: 22px; } .bt-q { display: inline-grid; place-items: center; width: 17px; height: 17px; min-width: 0; padding: 0; border: 1px solid var(--border); border-radius: 50%; color: var(--muted); font: 600 11px/1 var(--font); } .bt-fld > .bt-q { position: absolute; top: -1px; right: 0; } .bt-q:hover, .bt-q[aria-expanded="true"] { color: var(--text-strong); border-color: var(--muted); } .bt-q::after { content: ""; position: absolute; inset: -6px; } .bt-chk { display: flex; align-items: center; gap: 8px; } .bt-chk .bt-q { position: relative; }
.bt-tip { position: fixed; z-index: 90; width: min(400px, calc(100vw - 24px)); max-height: min(440px, calc(100vh - 24px)); overflow-y: auto; padding: 12px 14px; border: 1px solid var(--border); border-radius: 10px; background: var(--panel); color: var(--text); box-shadow: 0 10px 30px rgba(0, 0, 0, .35); font-size: 12.5px; line-height: 1.5; font-variant-numeric: tabular-nums; } .bt-tip > b { color: var(--text-strong); font-size: 13.5px; } .bt-tip p { margin: 6px 0; } .bt-tip p b, .bt-plan b { color: var(--text-strong); } .bt-tip table { width: 100%; margin: 8px 0; border-collapse: collapse; } .bt-tip th, .bt-tip td { padding: 4px 5px; text-align: right; } .bt-tip th { color: var(--muted); font-weight: 500; vertical-align: bottom; } .bt-tip td { border-top: 1px solid var(--border); white-space: nowrap; } .bt-tip th:first-child, .bt-tip td:first-child { text-align: left; } .bt-tip .mine td { background: var(--panel-2); color: var(--text-strong); font-weight: 600; } .bt-tip small { color: var(--muted); font-weight: 500; } .bt-tip .fine { color: var(--muted); font-size: 11.5px; }
.bt-plan { padding: 10px 14px; border: 1px solid var(--border); border-radius: 10px; color: var(--text); font-size: 12.5px; line-height: 1.5; } .bt-plan h4 { margin: 0 0 4px; } .bt-plan ul { margin: 0; padding-left: 18px; } .bt-plan p { margin: 6px 0 0; } .bt-funds { display: flex; flex-wrap: wrap; align-items: end; gap: 10px; } .bt-funds label { display: grid; gap: 4px; color: var(--muted); font-size: 12px; } .bt-funds .field { width: 150px; }
.bt-link { color: var(--text); text-decoration: underline; }
#bot-btn { position: relative; } #bot-btn.on::after { content: ""; position: absolute; top: 5px; right: 5px; width: 8px; height: 8px; border-radius: 50%; background: var(--up); }
`;

/** Brings `el` to this HTML by changing only what differs: a button that is replaced between press and release loses the click. */
function patch(el, html) {
  if (el.last === html) return;
  el.last = html;
  const next = document.createElement('template');
  next.innerHTML = html;
  const same = (a, b) => {
    const x = [...a.childNodes], y = [...b.childNodes];
    if (x.length !== y.length || x.some((n, i) => n.nodeName !== y[i].nodeName)) { a.replaceChildren(...y); return; }
    x.forEach((n, i) => {
      const m = y[i];
      if (n.nodeType !== 1) { if (n.nodeValue !== m.nodeValue) n.nodeValue = m.nodeValue; return; }
      for (const { name } of [...n.attributes]) if (!m.hasAttribute(name)) n.removeAttribute(name);
      for (const { name, value } of m.attributes) if (n.getAttribute(name) !== value) n.setAttribute(name, value);
      if (!n.hasAttribute('data-keep')) same(n, m); // the page draws in that one itself
    });
  };
  same(el, next.content);
}
/** A time ago, short: "4 s", "3 m", "2 h 5 m", "1 d 4 h". */
const span = (ms) => { const s = Math.max(0, Math.round(ms / 1000)), m = Math.floor(s / 60), h = Math.floor(m / 60); return s < 60 ? `${s} s` : m < 60 ? `${m} m` : h < 24 ? `${h} h${m % 60 ? ` ${m % 60} m` : ''}` : `${Math.floor(h / 24)} d${h % 24 ? ` ${h % 24} h` : ''}`; };

const MODES = [
  { id: 'practice', label: 'Practice', word: 'Practice', key: 'bot', read: () => [store.get('bot', null), store.get('botJournal', [])], keep: (v) => store.set('bot', v), keepJournal: (v) => store.set('botJournal', v),
    about: 'Pretend money on live Binance Futures prices. It works while the app is open, also in the tray, and the PC is awake.' },
  { id: 'demo', label: 'Binance demo', word: 'Binance demo', key: 'botDemo', read: () => [store.get('botDemo', null), store.get('botDemoJournal', [])], keep: (v) => store.set('botDemo', v), keepJournal: (v) => store.set('botDemoJournal', v),
    about: 'Orders on your Binance Demo Trading account: pretend money. New trades need the app open and the PC awake; stop orders wait at Binance.' },
  { id: 'live', label: 'Real money', word: 'REAL MONEY', key: 'botLive', read: () => [store.get('botLive', null), store.get('botLiveJournal', [])], keep: (v) => store.set('botLive', v), keepJournal: (v) => store.set('botLiveJournal', v),
    about: 'REAL MONEY: orders on your Binance futures account. New trades and ordinary exits need the app open and the PC awake; stop orders wait at Binance.' },
];

/** One bot: its settings, trades and journal, and the loop that runs it. */
class Bot {
  constructor(page, mode) {
    Object.assign(this, { page, mode, atBinance: mode.id !== 'practice', live: mode.id === 'live', on: false, fed: 0 });
    const [saved, events] = mode.read(), ok = saved && typeof saved === 'object' && Array.isArray(saved.positions) && Array.isArray(saved.trades) && Number.isFinite(saved.balance);
    const config = cleanConfig(saved?.config || (this.atBinance ? { ...BOT_DEFAULTS, balance: this.live ? 500 : 4000 } : undefined)); // Binance's smallest orders need more than practice does
    this.state = { ...newState(config), ...(ok ? saved : {}), config };
    this.again = ok && saved.running; // it was running when the app was closed
    const journal = ok ? events : [], broker = this.atBinance ? new DemoBroker({ which: mode.id }) : practiceBroker;
    this.engine = new BotEngine({ state: this.state, broker, journal: Array.isArray(journal) ? journal : [], candles: (s) => this.candles(s), run: (b, s) => this.run(b, s), onEvent: (e) => this.onEvent(e) });
    if (this.atBinance) { this.broker = broker; broker.engine = this.engine; } else this.stream = new QuoteStream((full, q) => { const s = full.slice(9); if (this.on && q.price > 0) { this.priceAt = Date.now(); this.engine.price(s, q.price).then(() => this.save()); this.soon(); } });
    // The live log: what is also in the saved log, and every coin read. Only the first is kept when the app closes.
    this.above = new Map();
    this.looks = [];
    this.feed = this.state.log.slice().reverse().map((l) => ({ ...l, n: ++this.fed }));
    addEventListener('pagehide', () => { if (this.on) this.save(true); }); // the last seconds count for a trailing stop
  }

  /** What keeps these settings from running. */
  problem(eq = this.engine.equity) {
    const c = this.state.config, most = this.page.keys.live?.limit, all = Math.min(c.leverage, (c.size * c.leverage * c.max) / 100) * eq;
    if (c.floor > 0 && eq <= c.floor && !(this.state.halted && this.state.positions.length)) return `The balance of ${formatNumber(eq, 2)} is not above your total loss limit of ${formatNumber(c.floor, 2)}: lower the limit, or add funds`;
    if (problemOf(c) || !this.live || !most) return problemOf(c);
    if (c.leverage > 3) return 'Real money is limited to 3x';
    if ((eq * c.size * c.leverage) / 100 > most / 4) return `One trade may be a quarter of your limit at most: ${Math.floor(most / 4)} USDT`;
    return all > most * 1.02 ? `These settings can hold ${Math.ceil(all)} USDT, more than your limit of ${most}. Lower them, or change the limit` : null;
  }

  paint(live) { this.page.paint(live, this); }
  soon() { this.page.soon(this); }

  /** A line of the live log. */
  tell(text, kind, symbol) {
    this.feed.push({ t: Date.now(), text, kind, symbol, n: ++this.fed });
    trimLog(this.feed, { important: KEEP, other: FEED });
    this.soon();
  }

  /** After a candle's round: the market at every signal goes into the journal, one coin after another. It changes no trade. */
  async lookAround() {
    if (this.looking || !this.looks.length) return;
    this.looking = true;
    const list = this.looks.splice(0), { due } = list.at(-1), gap = () => new Promise((r) => { later(r, GAP_MS); });
    try {
      const coins = new Set(this.engine.coins);
      for (const s of this.above.keys()) if (!coins.has(s)) this.above.delete(s);
      const btc = await this.candles('BTCUSDT').then((l) => l.filter((b) => b.time <= due), () => []), rates = await binanceGet('BINANCEF', '/fapi/v1/premiumIndex').then((l) => l.filter((x) => coins.has(x.symbol)).map((x) => +x.lastFundingRate * 100), () => []);
      const m = this.state.config.tf === '4h' && btc.length ? moodOf(btc, [...this.above.values()]) : {};
      this.engine.note('The market at this candle', 'info', { event: 'market', due, ...m, funding: rates.length ? Number((rates.reduce((a, v) => a + v, 0) / rates.length).toFixed(4)) : null });
      let n = 0;
      for (const x of list) {
        if (!this.on) return;
        await gap();
        const close = (x.due + this.engine.frame) * 1000, fresh = Date.now() - close < this.engine.frame * 250, look = await lookAt(binanceGet, x.symbol, close, fresh); // an old signal: only what Binance keeps
        this.engine.note(`${x.symbol}: the market at the signal`, 'info', { event: 'look', symbol: x.symbol, side: x.side, due: x.due, after: Math.round((Date.now() - close) / 1000), look });
        if ((look.missing?.length ?? 0) < 5) n++;
      }
      this.tell(`Noted for the review: ${m.mood == null ? '' : `market mood ${m.mood} of 100, and `}orders and positions at ${n} of ${list.length} signal${list.length > 1 ? 's' : ''}`, 'still');
      this.save();
    } catch (e) { this.engine.note(`Market notes: ${e.message}`, 'error'); } finally { this.looking = false; }
  }

  /** What the strategy saw on one coin. */
  scanned(symbol, r) {
    this.beat = Date.now();
    if (!r) return;
    const held = this.state.positions.find((p) => p.symbol === symbol);
    this.round.n++;
    if (r.signals.length) { this.round.signals++; for (const side of new Set(r.signals)) this.looks.push({ symbol, side, due: this.state.seen[symbol] }); }
    this.tell(`${symbol} checked: ${r.signals.length ? `${r.signals.join(' and ')} signal` : held ? `keep the ${held.side}` : 'no signal'}${!held && !r.signals.length && r.side ? `, the strategy has been ${r.side} since ${when(r.since * 1000)}` : ''}`, 'scan', symbol);
  }

  // --- the strategy ---------------------------------------------------------------------------------
  strategies() {
    const list = TEMPLATES.map((x) => ({ id: nameOf(x.code), label: x.label, code: x.code })).filter((x) => x.id);
    return [...list, ...scriptStore.list().filter((x) => /^\s*strategy\s*\(/m.test(x.code)).map((x) => ({ id: `script:${x.id}`, label: `My script: ${x.name}`, code: x.code }))];
  }

  chosen(id = this.state.config.strategy) { return this.strategies().find((x) => x.id === id) || null; }

  async run(bars, symbol) {
    const s = this.chosen(), c = this.state.config;
    if (!s) throw new Error('the strategy was deleted');
    if (c.tf === '4h') this.above.set(symbol, aboveOf(bars));
    const r = await engine().run(s.code, bars, {}, { tfSec: FRAMES[c.tf], tzOffset: 0, symbol: `BINANCEF:${symbol}`, noPlots: true, strategy: { ...COST, fillOn: 'open' } }, `bot:${s.id}`);
    if (!r.strategy?.next) throw new Error('this script isn\'t a strategy');
    return r.strategy;
  }

  async candles(symbol, limit = BARS, before = 0) {
    // Two bots at the same candle read each chart once.
    const { tf } = this.state.config, key = `${symbol} ${tf} ${this.engine.due}`, kept = this.page.charts.get(key), plain = limit === BARS && !before;
    if (plain && kept && Date.now() - kept.t < 30000) return kept.bars;
    const list = await binanceGet('BINANCEF', `/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=${this.state.config.tf}&limit=${limit}${before ? `&endTime=${before * 1000 - 1}` : ''}`);
    const bars = list.map((k) => ({ time: Math.floor(k[0] / 1000), open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5] }));
    if (plain) { this.page.charts.set(key, { t: Date.now(), bars }); if (this.page.charts.size > 60) this.page.charts.delete(this.page.charts.keys().next().value); }
    return bars;
  }

  /** The Screener's coins, sorted and cut to the number asked for; once per candle. */
  async universe() {
    const { source, top } = this.state.config, due = this.engine.due, u = this.state.universe;
    if (source === 'list' || (u && u.due === due && u.key === `${source}${top}`)) return;
    const rows = (await EXCHANGES.BINANCEF.list()).filter((r) => r.quote === 'USDT' && r.v > 0 && (!this.atBinance || this.broker.symbols?.has(r.id))).sort((a, b) => (source === 'gainers' ? b.c - a.c : b.v - a.v));
    if (!rows.length) throw new Error('the Screener has no coins yet');
    this.state.universe = { due, key: `${source}${top}`, coins: (source === 'all' ? rows : rows.slice(0, top)).map((r) => r.id) };
  }

  /** When the candle forming now closes, ms. */
  get next() { return (this.engine.due + 2 * this.engine.frame) * 1000; }

  coinsText() { const c = this.state.config; return c.source === 'list' ? `${c.coins.length} coins` : c.source === 'all' ? 'all coins' : `the ${c.top} ${c.source === 'gainers' ? 'top gainers' : 'most traded coins'}`; }

  // --- running --------------------------------------------------------------------------------------
  async start(again = false) {
    if (this.on || this.starting) return;
    const problem = this.problem() || (this.chosen() ? null : 'Choose a strategy');
    if (problem) { this.error = problem; this.paint(); return; }
    this.starting = true;
    this.error = null;
    this.paint();
    try {
      // One window at a time: two would trade the same signals twice.
      if (navigator.locks) {
        const got = await new Promise((yes) => { navigator.locks.request(`wickline-${this.mode.key.toLowerCase()}`, { ifAvailable: true }, (lock) => { yes(!!lock); return lock ? new Promise((free) => { this.free = free; }) : null; }).catch(() => yes(true)); });
        if (!got) throw new Error('The bot already runs in another window of the app');
      }
      const info = await futuresExchangeInfo().catch(() => null), trading = info && new Set(info.symbols.filter((x) => x.status === 'TRADING').map((x) => x.symbol));
      if (trading && this.state.config.source === 'list') {
        const gone = this.state.config.coins.filter((s) => !trading.has(s));
        if (gone.length === this.state.config.coins.length) throw new Error('None of these coins is on Binance Futures');
        if (gone.length) { this.state.config.coins = this.state.config.coins.filter((s) => trading.has(s)); this.engine.say(`Left out, not on Binance Futures: ${gone.join(', ')}`, 'warn'); }
      }
      if (this.atBinance) await this.broker.ready(this.engine);
      this.on = true;
      this.state.started ??= Date.now();
      if (this.state.halted && this.engine.equity > this.state.config.floor && !(again && this.state.positions.length)) this.state.halted = null; // started again on purpose
      if (!again) this.engine.say(`Started: ${this.chosen().label}, ${this.state.config.tf.toUpperCase()}, ${this.coinsText()}`, 'info', { event: 'start', config: { ...this.state.config } });
      this.save(true);
      this.loop();
    } catch (e) {
      this.error = e.message; this.free?.(); this.free = null;
      if (again && e.code && e.code !== 'auth') later(() => this.start(true), 30000); // the app opened before the internet was there
    } finally { this.starting = false; this.paint(); }
  }

  stop() {
    if (!this.on) return;
    this.on = false;
    this.round = null;
    this.stream?.stop();
    this.free?.();
    this.free = null;
    this.engine.say(this.state.positions.length ? `Stopped. Open positions are kept but not watched${this.atBinance ? '; their stop orders stay at Binance' : ''}` : 'Stopped', 'info', { event: 'stop' });
    this.save(true);
    this.paint();
  }

  /** Every few seconds: coins whose candle has closed, one after another. */
  async loop() {
    if (!this.on || this.looping) return;
    this.looping = true;
    try {
      this.beat = Date.now();
      this.engine.alive();
      this.engine.newDay();
      await this.compare();
      await this.engine.limit();
      if (this.state.halted) { // what could not be closed at once is tried again; then it stops
        if (this.state.positions.length) await this.engine.closeAll('Total loss limit');
        if (!this.state.positions.length) { this.stop(); return; }
      }
      this.bitcoin();
      if (!this.state.halted) try { await this.universe(); } catch (e) { this.trouble = `Coin list: ${e.message}`; } // the coins of before go on
      const todo = this.state.halted ? [] : this.engine.waiting();
      if (todo.length && !this.round) { this.round = { n: 0, signals: 0, t: Date.now(), of: todo.length }; this.tell(`Candle closed: reading ${todo.length} coins`, 'still'); }
      for (const symbol of todo) {
        if (!this.on) break;
        await this.compare(); // reading 100 charts takes a minute or two
        if ((this.retry?.get(symbol) ?? 0) > Date.now()) continue;
        try { this.scanned(symbol, await this.engine.check(symbol)); this.retry?.delete(symbol); this.trouble = null; } catch (e) {
          (this.retry ||= new Map()).set(symbol, Date.now() + 30000);
          const text = `${symbol}: ${e.message}`, due = this.engine.due;
          if ((this.told ||= {})[symbol] !== due) { this.told[symbol] = due; this.engine.note(text, 'error', { symbol }); this.tell(`${text}, trying again`, 'warn', symbol); } // once per candle
          this.trouble = text;
        }
        this.save();
        this.soon();
        await new Promise((r) => { later(r, GAP_MS); });
      }
      if (this.on) await this.engine.openQueue();
      if (this.on && this.stream) this.stream.setSymbols([...new Set(this.state.positions.map((p) => `BINANCEF:${p.symbol}`))]);
      if (this.round && !this.engine.waiting().length) {
        this.tell(`All read: ${this.round.n} coins in ${span(Date.now() - this.round.t)}, ${this.round.signals} with a signal. Next at ${clock(this.next)}`, 'still');
        this.round = null;
        this.stillAt = Date.now();
        this.lookAround();
      } else if (!this.round && Date.now() - (this.stillAt || 0) > STILL_MS) {
        const n = this.state.positions.length;
        this.stillAt = Date.now();
        this.tell(`Still running: ${n ? `${n} open position${n > 1 ? 's' : ''} watched` : 'no open positions'}${this.atBinance && !this.apart ? ', same as at Binance' : ''}. Next candle at ${clock(this.next)}`, 'still');
      }
      this.engine.mark();
      this.save();
      this.soon();
    } finally { this.looping = false; if (this.on) later(() => this.loop(), STEP_MS); }
  }

  onEvent(e) {
    if (e.kind === 'log') { this.tell(e.text, e.tone, e.symbol); return; }
    const text = e.kind === 'open' ? [`Bot ${e.joined ? 'joined' : 'opened'} ${e.p.side} ${e.p.symbol}`, `${this.mode.word}, at ${px(e.p.price)}`] : e.kind === 'close' ? [`Bot closed ${e.tr.symbol}: ${signed(e.tr.pct)}%`, `${this.mode.word}, ${signed(e.tr.pnl)} USDT · ${e.tr.why}`] : e.kind === 'halt' ? ['Bot stopped', `${this.mode.word}: the total loss limit was reached`] : ['Bot stopped for today', 'The daily loss limit was reached'];
    if (this.page.opts.sound) chime();
    if (this.page.opts.popup) popUp(text[0], text[1], () => { const s = e.p?.symbol || e.tr?.symbol; if (s) this.page.onPick(`BINANCEF:${s}`); }, 'bot');
    this.save(true);
    this.soon();
  }

  /** Bitcoin's price now and when money came in, for the comparison with holding it; asked every few minutes at most. */
  async bitcoin() {
    const s = this.state, t = Date.now();
    const missing = !s.btc0 || (s.deposits || []).some((d) => !d.btc);
    if (this.asking || t - (this.askedAt || 0) < 15000 || (!missing && t - (s.btcNow?.t || 0) < 300000)) return;
    this.asking = true;
    this.askedAt = t;
    try {
      const at = async (from) => { const [k] = await binanceGet('BINANCEF', `/fapi/v1/klines?symbol=BTCUSDT&interval=1m&limit=1${from ? `&startTime=${Math.floor(from / 60000) * 60000}` : ''}`); return +k?.[4] || null; };
      if (!s.btc0) s.btc0 = await at(s.started);
      for (const d of s.deposits || []) d.btc ||= await at(d.t);
      const price = await at();
      if (price) s.btcNow = { t, price };
    } catch { /* asked again a little later */ } finally { this.asking = false; }
  }

  /** What the same money would be worth in Bitcoin, bought when it came in: { value, pct } or null. */
  held() {
    const s = this.state, now = s.btcNow?.price;
    if (!now || !s.btc0) return null;
    const value = [{ v: s.config.balance, btc: s.btc0 }, ...(s.deposits || [])].reduce((a, d) => a + (d.btc ? (d.v * now) / d.btc : d.v), 0);
    return { value, pct: (value / this.engine.paidIn - 1) * 100 };
  }

  /** What keeps this amount from being added, or null. At Binance the money must be in the account already. */
  async cantAdd(v) {
    if (!(v >= 1 && v <= 1e6)) return 'Fill in an amount from 1 USDT';
    if (this.live) { const p = this.problem(this.engine.equity + v); if (p) return p; }
    if (!this.atBinance) return null;
    const { available } = await askApp(this.mode.id, 'account'), used = this.state.positions.reduce((a, p) => a + (p.qty * p.price) / (p.lev || 1), 0), need = this.state.balance + v - used;
    return available < need * 0.98 ? `Your ${this.broker.where} has ${formatNumber(available, 2)} USDT free, and the bot would need ${formatNumber(need, 2)}. Move the money to it at Binance first` : null;
  }

  /** The demo account and the bot's own books, side by side; it looks at most every few seconds. */
  async compare(force = false) {
    if (!this.atBinance) return;
    try { await this.broker.sync(this.engine, force); this.apart = null; } catch (e) {
      if (!this.apart) { this.engine.note(`Account: ${e.message}`, 'error'); this.tell(`Can't compare with the ${this.broker.where}, trying again: ${e.message}`, 'warn'); }
      this.apart = e.message;
    }
  }

  /** Prices come many times a second: saved at most every few seconds, trades at once. */
  save(now = false) {
    if (!now && Date.now() - (this.savedAt || 0) < 5000) return;
    this.savedAt = Date.now();
    this.mode.keep({ ...this.state, running: this.on });
    if (this.engine.noted) { this.engine.noted = false; this.mode.keepJournal(this.engine.journal); }
  }

  /** Everything needed to judge the test later, in one file: settings, trades, all signals, balance, and the candles of the time, so that other settings can be tried on the same weeks. */
  async review() {
    const s = this.state, c = s.config, f = this.engine.frame, eq = this.engine.equity, first = Math.min(s.started || Date.now(), s.trades[0]?.t0 ?? Infinity) / 1000, from = Math.floor(first / f) * f - WARM_UP * f;
    const all = [...new Set(['BTCUSDT', ...s.trades.map((t) => t.symbol), ...this.engine.coins, ...this.engine.journal.filter((j) => j.facts).map((j) => j.symbol)])], coins = all.slice(0, REVIEW_COINS), candles = {}, missing = [], need = Math.min(1500, Math.ceil((Date.now() / 1000 - from) / f) + 2);
    for (const symbol of coins) {
      try {
        await new Promise((r) => { later(r, GAP_MS); });
        let bars = await this.candles(symbol, need);
        for (let i = 0; i < 3 && bars.length && bars[0].time > from; i++) { const more = await this.candles(symbol, 1500, bars[0].time); if (!more.length) break; bars = [...more, ...bars]; }
        candles[symbol] = bars.filter((b) => b.time >= from && b.time <= this.engine.due).map((b) => [b.time, b.open, b.high, b.low, b.close, b.volume]);
      } catch { missing.push(symbol); }
    }
    return { app: 'wickline-bot-review', version: 1, made: new Date().toISOString(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, mode: this.mode.id, funding: s.funding ?? null, cost: COST, config: c, strategy: this.chosen()?.code ?? null,
      events: (cleanLog(store.get('events', null))?.items || []).filter((e) => e.date >= dayOf(s.started / 1000 - 30 * 86400)), // the event log, only to compare at a review: the bot doesn't read it
      started: s.started, uptime: this.engine.uptime(), runs: s.runs, balance: s.balance, equity: eq, stats: statsOf(s, eq), positions: s.positions, trades: s.trades, points: s.points, journal: this.engine.journal, universe: s.universe ?? null, deposits: s.deposits ?? [], halted: s.halted ?? null, bitcoin: { start: s.btc0 ?? null, now: s.btcNow ?? null, held: this.held() }, candles, missing, leftOut: all.slice(REVIEW_COINS) };
  }

  setConfig(change) {
    const s = this.state, before = s.config, c = cleanConfig({ ...before, ...change });
    if (c.balance !== before.balance) { if (s.trades.length || s.positions.length) { this.page.toast('Press "Start over" first to change the starting balance'); c.balance = before.balance; } else s.balance = c.balance + addedTo(s); }
    if (c.tf !== before.tf || c.strategy !== before.strategy) { s.seen = {}; s.queue = []; }
    if (c.tf !== before.tf || c.source !== before.source || c.top !== before.top) s.universe = null;
    const changed = Object.keys(c).filter((k) => String(c[k]) !== String(before[k]));
    if (changed.length && s.started) this.engine.note(`Settings changed: ${changed.join(', ')}`, 'info', { event: 'settings', from: Object.fromEntries(changed.map((k) => [k, before[k]])), to: Object.fromEntries(changed.map((k) => [k, c[k]])) });
    s.config = c;
    this.error = this.problem();
    this.save(true);
    this.paint();
  }
}

/** The orders of open and closed trades. */
const SORTS = { newest: 'Newest', oldest: 'Oldest', best: 'Highest gain', worst: 'Largest loss' };

export class BotPage {
  /** watchlist(): the shown list's symbols; onPick(symbol): opens a chart; view(): the active chart; alone(on): hides everything else. */
  constructor({ watchlist, onPick, toast, view = () => null, alone = () => {} }) {
    Object.assign(this, { watchlist, toast, view, alone });
    this.onPick = (symbol) => { this.setAlone(false); onPick(symbol); };
    this.opts = { sound: true, popup: true, scans: true, height: 400, open: true, ...store.get('botView', {}) };
    this.keys = {}; // of the demo and of the real account, as the app tells them: never the keys themselves
    this.charts = new Map();
    this.bots = MODES.map((m) => new Bot(this, m));
    this.bot = this.bots.find((b) => b.mode.id === this.opts.mode) || this.bots[0]; // the one shown
    const style = document.createElement('style');
    style.textContent = CSS_TEXT;
    document.head.append(style);
    const btn = this.btn = document.createElement('button');
    btn.id = 'bot-btn';
    btn.className = 'tb-btn icon';
    btn.title = 'Trading bot';
    btn.setAttribute('aria-label', 'Trading bot');
    btn.innerHTML = ICON;
    $('#settings-btn').before(btn);
    btn.addEventListener('click', () => this.toggle());
    this.tab = 'live';
    const el = this.el = document.createElement('section');
    el.id = 'bot-panel';
    el.className = 'editor bot-panel';
    el.hidden = true;
    el.setAttribute('aria-label', 'Trading bot');
    el.innerHTML = `<div class="ed-resize" title="Drag to resize"></div><div class="ed-bar"><span class="ed-title">Trading bot</span><div data-bt="tabs"></div><div data-bt="views"></div><span class="spacer"></span><div class="bt-zoom" role="group" aria-label="Text size of this panel"><button type="button" data-zoom="-10" title="Smaller" aria-label="Smaller">−</button><button type="button" data-zoom="0" title="Back to 100%"></button><button type="button" data-zoom="10" title="Larger" aria-label="Larger">+</button></div><div data-bt="acts" style="display:flex;gap:8px"></div><button type="button" class="tb-btn icon bt-alone" aria-label="Show only the bot"></button><button type="button" class="tb-btn icon close" title="Close: the bot goes on" aria-label="Close">×</button></div>
      <div class="bt-body live" data-part="live"><div class="bt-main" data-bt="live"></div><div class="bt-split" role="separator" tabindex="0" aria-label="Size of the live log" title="Drag to resize. Double-click: as it was"></div><div class="bt-side"><div class="bt-lhead"><b>Live log</b><select class="select" data-show aria-label="What the live log shows" title="What to show. Hidden lines are still written">${Object.entries(LOG_VIEWS).map(([k, v]) => `<option value="${k}" title="${v.tip}">${v.label}</option>`).join('')}</select><button type="button" data-log="0" title="Hide the live log" aria-label="Hide the live log">×</button></div><div class="bt-log" role="log" tabindex="0"></div></div></div>
      <div class="bt-body" data-part="page" hidden><div class="bt-page" data-bt="page"></div></div>`;
    $('#screener').after(el);
    this.log = $('.bt-log', el);
    this.curve = new BotCurve({ onDay: (d) => { this.dayOnly = d; this.paint(true); }, onRange: (k) => { this.opts.curve = k; store.set('botView', this.opts); this.paint(true); } });
    $('[data-show]', el).value = viewOf(this.opts);
    this.setHeight(this.opts.height);
    this.setZoom(this.opts.zoom);
    this.setLog(this.opts.log !== false);
    this.setAlone(!!this.opts.alone, false);
    this.splitter($('.bt-split', el));
    $('.ed-resize', el).addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const move = (ev) => this.setHeight(this.el.getBoundingClientRect().bottom - ev.clientY), up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); store.set('botView', this.opts); dispatchEvent(new Event('resize')); };
      addEventListener('pointermove', move);
      addEventListener('pointerup', up);
    });
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('.bt-pos')) this.onClick(e); });
    el.addEventListener('click', (e) => this.onClick(e));
    el.addEventListener('change', (e) => this.onChange(e));
    el.addEventListener('submit', (e) => { e.preventDefault(); if (e.target.dataset.bt === 'funds') this.addFunds(e.target); else this.connectKey(e.target); });
    this.helpEvents(el);
    for (const b of this.bots) if (b.again && (!b.atBinance || appHas(b.mode.id))) b.start(true);
    if (this.opts.open && this.bots.some((b) => b.again)) { this.bot = this.bot.again ? this.bot : this.bots.find((b) => b.again); this.open(); } // running before: its place is there again
    setInterval(() => { if (!this.opts.alone) this.lines(); if (!this.el.hidden && this.bot.on) this.soon(); }, 1000); // the clocks go on between prices
    for (const id of ['demo', 'live']) if (appHas(id)) askApp(id, 'status').then((r) => { this.keys[id] = r; this.paint(); }, () => {});
  }

  // --- the page --------------------------------------------------------------------------------------
  setHeight(h) {
    this.opts.height = Math.round(Math.max(220, Math.min(innerHeight * 0.85, h)));
    this.el.style.height = `${this.opts.height}px`;
  }

  /** The live log beside the positions, or its room for them. It goes on being written while it is hidden. */
  setLog(on) {
    this.opts.log = on;
    this.el.querySelector('[data-part="live"]').classList.toggle('nolog', !on);
  }

  /** The buttons that order a list, here the open or the closed trades. */
  sortHtml(key, more = '') {
    const now = SORTS[this.opts[key]] ? this.opts[key] : 'newest';
    return `<div class="bt-sort" role="group" aria-label="Order of the trades"><span>Sort</span>${Object.entries(SORTS).map(([k, name]) => `<button type="button" data-sort="${k}" data-list="${key}" aria-pressed="${k === now}">${name}</button>`).join('')}${more}</div>`;
  }

  /** A sorted copy. at(x): its time; gain(x): what it made, %. */
  sorted(list, key, at, gain) {
    const by = { newest: (x, y) => at(y) - at(x), oldest: (x, y) => at(x) - at(y), best: (x, y) => gain(y) - gain(x), worst: (x, y) => gain(x) - gain(y) };
    return [...list].sort(by[this.opts[key]] || by.newest);
  }

  /** Only the bot in the window: the charts and lists are hidden and rest, which saves work. The app remembers it. */
  setAlone(on, keep = true) {
    const b = $('.bt-alone', this.el), text = on ? 'Show the charts again' : 'Show only the bot: hides the charts and lists, and pauses them';
    b.innerHTML = `<svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><path d="${on ? 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5' : 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5'}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    b.title = text;
    b.setAttribute('aria-label', text.replace(/:.*/, ''));
    b.setAttribute('aria-pressed', on);
    if (keep && !!this.opts.alone === on) return;
    this.opts.alone = on;
    this.alone(on);
    if (on && this.el.hidden) { this.el.hidden = false; this.opts.open = true; this.paint(); }
    if (keep) { store.set('botView', this.opts); dispatchEvent(new Event('resize')); }
  }

  /** The size of everything under the panel's bar, %. */
  setZoom(z = 100) {
    this.opts.zoom = Math.max(50, Math.min(150, Math.round(z / 10) * 10 || 100));
    for (const x of this.el.querySelectorAll('.bt-body')) x.style.zoom = this.opts.zoom / 100;
    const [less, now, more] = this.el.querySelectorAll('[data-zoom]');
    less.disabled = this.opts.zoom <= 50;
    more.disabled = this.opts.zoom >= 150;
    now.textContent = `${this.opts.zoom}%`;
    now.setAttribute('aria-label', `Text size ${this.opts.zoom}%, back to 100%`);
  }

  /** The bar between the positions and the log: beside each other, or, in a narrow panel, one above the other. */
  splitter(bar) {
    const body = bar.parentElement, flat = () => getComputedStyle(bar).cursor === 'row-resize', set = (v) => {
      const key = flat() ? 'logH' : 'logW';
      if (v == null) delete this.opts[key]; else this.opts[key] = Math.round(Math.max(15, Math.min(80, v)) * 10) / 10;
      show();
    }, show = () => {
      for (const [k, name] of [['logW', '--log-w'], ['logH', '--log-h']]) if (this.opts[k] > 0) body.style.setProperty(name, `${this.opts[k]}%`); else body.style.removeProperty(name);
      bar.setAttribute('aria-valuenow', Math.round(now()));
    }, now = () => this.opts[flat() ? 'logH' : 'logW'] ?? (flat() ? 45 : 34), keep = () => store.set('botView', this.opts);
    show();
    bar.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      e.preventDefault();
      bar.focus({ focusVisible: false });
      bar.setPointerCapture(e.pointerId);
      bar.classList.add('drag');
      const r = body.getBoundingClientRect(), move = (ev) => set(flat() ? ((r.bottom - ev.clientY) / r.height) * 100 : ((r.right - ev.clientX) / r.width) * 100);
      const up = () => { bar.classList.remove('drag'); bar.removeEventListener('pointermove', move); keep(); };
      bar.addEventListener('pointermove', move);
      bar.addEventListener('lostpointercapture', up, { once: true });
    });
    bar.addEventListener('dblclick', () => { set(null); keep(); });
    bar.addEventListener('keydown', (e) => { const d = { ArrowLeft: 4, ArrowUp: 4, ArrowRight: -4, ArrowDown: -4 }[e.key]; if (d) { e.preventDefault(); set(now() + d); keep(); } });
  }

  open() {
    this.el.hidden = false;
    this.opts.open = true;
    this.paint();
    dispatchEvent(new Event('resize'));
  }

  close() { this.setAlone(false); this.el.hidden = true; this.opts.open = false; store.set('botView', this.opts); dispatchEvent(new Event('resize')); }

  toggle() { if (this.el.hidden) { this.open(); store.set('botView', this.opts); } else this.close(); }

  soon(bot = this.bot) { if (bot === this.bot && !this.el.hidden && !this.waitPaint) this.waitPaint = setTimeout(() => { this.waitPaint = null; this.paint(true); }, 500); }

  /** live: only what moves, so that a form being filled in stays. */
  paint(live = false, bot = this.bot) {
    const on = this.bots.some((b) => b.on);
    this.btn.classList.toggle('on', on);
    if (on !== this.said) { this.said = on; (window.wicklineLite?.running || window.wicklineDesktop?.running)?.(on); } // the app then stays in the tray
    if (this.el.hidden) return;
    const part = (n) => this.el.querySelector(`[data-bt="${n}"]`), b = this.bot, id = b.mode.id, keyless = b.atBinance && !(appHas(id) && this.keys[id]?.connected);
    patch(part('tabs'), `<div class="bt-tabs" role="tablist">${this.bots.map((x) => `<button type="button" role="tab" data-bot="${x.mode.id}" aria-selected="${x === b}">${x.mode.label}${x.on ? '<i aria-label="running"></i>' : ''}</button>`).join('')}</div>`);
    if (bot !== b) return; // the other tab's
    const tab = keyless ? 'live' : this.tab, s = b.state;
    patch(part('views'), keyless ? '' : `<div class="bt-views" role="tablist">${[['live', `Live${s.positions.length ? ` (${s.positions.length})` : ''}`], ['trades', `Closed trades${s.trades.length ? ` (${s.trades.length})` : ''}`], ['settings', 'Settings']].map(([k, v]) => `<button type="button" role="tab" data-view="${k}" aria-selected="${k === tab}">${v}</button>`).join('')}</div>`);
    patch(part('acts'), keyless ? '' : `${s.positions.length && (b.on || b.atBinance) ? '<button type="button" class="btn-ghost" data-do="close-all">Close all</button>' : ''}<button type="button" class="${b.on ? 'btn-ghost' : 'btn-primary'}" data-do="${b.on ? 'stop' : 'start'}"${b.starting ? ' disabled' : ''}>${b.on ? 'Stop' : b.starting ? 'Starting…' : 'Start'}</button>`);
    if (this.tip && !live) this.unhelp();
    this.el.querySelector('[data-part="live"]').hidden = tab !== 'live';
    this.el.querySelector('[data-part="page"]').hidden = tab === 'live';
    if (tab === 'live') { const p = part('live'); if (keyless) { if (!live) { p.last = null; p.innerHTML = this.keyHtml(); } } else patch(p, this.liveHtml()); this.paintLog(); } else if (tab === 'trades') { patch(part('page'), this.tradesHtml()); this.drawCurve(); }
    else if (!live) { const p = part('page'); p.last = null; p.innerHTML = `<div class="bt-pulse"><span class="bt-tag${b.on ? ' on' : ''}">${b.on ? 'Running' : 'Off'}</span><span>${esc(b.mode.about)}</span></div>${this.errorHtml()}${b.atBinance ? this.accountHtml(true) : ''}<div>${this.formHtml()}</div>`; }
  }

  /** The log grows at the top; lines that are there stay, so that they can be read, selected and clicked. */
  paintLog() {
    const b = this.bot, el = this.log, view = LOG_VIEWS[viewOf(this.opts)], key = `${b.mode.id} ${viewOf(this.opts)}`;
    if (el.key !== key || el.n > b.fed) { el.key = key; el.n = 0; el.replaceChildren(); }
    const fresh = b.feed.filter((l) => l.n > el.n && view.show(l));
    el.n = b.fed;
    if (!fresh.length) { if (!el.childElementCount) el.innerHTML = `<p class="bt-note" style="padding:8px 0">${view.none}</p>`; return; }
    el.querySelector('p')?.remove();
    const today = new Date().toDateString(), line = (l) => {
      const at = new Date(l.t), sym = l.symbol || /\b[A-Z0-9]+USDT\b/.exec(l.text)?.[0], text = esc(l.text);
      return `<div class="${esc(l.kind || '')}${levelOf(l) === 4 ? ' crit' : ''}"><time>${at.toDateString() === today ? at.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : when(l.t)}</time>${sym ? text.replace(esc(sym), `<button type="button" data-sym="${esc(sym)}" title="Open the chart">${esc(sym.replace(/USDT$/, ''))}</button>`) : text}</div>`;
    };
    el.insertAdjacentHTML('afterbegin', fresh.reverse().map(line).join(''));
    while (el.childElementCount > FEED + KEEP) el.lastElementChild.remove();
  }

  errorHtml() { const b = this.bot; return b.error ? `<p class="bt-note bad" role="alert">${esc(b.error)}</p>` : b.trouble && b.on ? `<p class="bt-note">Trying again soon: ${esc(b.trouble)}</p>` : ''; }

  liveHtml() {
    const b = this.bot, s = b.state, c = s.config, eq = b.engine.equity, st = statsOf(s, eq), paid = b.engine.paidIn, all = eq - paid, held = b.held(), t = Date.now(), left = b.on ? b.engine.waiting().length : 0, up = b.engine.uptime(), total = b.engine.coins.length;
    const status = b.starting ? 'Starting…' : b.on ? (s.halted ? 'Total loss limit reached: closing everything' : s.day?.stopped ? 'Stopped for today: daily loss limit reached' : !total ? 'Reading the coin list…' : left ? `Reading charts: ${total - left} of ${total}` : `Watching ${total} coins`) : s.positions.length ? 'Not running: open positions aren\'t watched' : s.halted ? 'Stopped: the total loss limit was reached' : 'Not running';
    const quiet = b.on && t - (b.beat || t) > 90000, seen = b.atBinance ? b.broker.at : b.priceAt, stale = seen && t - seen > 60000;
    const bits = b.on ? [`<span${quiet ? ' class="bad"' : ''}>${quiet ? 'No sign of life for' : 'Last active'} <b>${span(t - (b.beat || t))}</b>${quiet ? '' : ' ago'}</span>`,
      left ? '' : `<span>Next candle ${clock(b.next)}, in <b>${span(b.next - t)}</b></span>`,
      s.positions.length && seen ? `<span${stale ? ' class="bad"' : ''}>${b.atBinance ? 'Compared with Binance' : 'Prices'} <b>${span(t - seen)}</b> ago</span>` : ''] : [];
    const tile = (l, v, k = '') => `<div><span>${l}</span><b class="${k}">${v}</b></div>`, chosen = b.chosen();
    return `<div class="bt-pulse"><span class="bt-tag${b.on ? ' on' : ''}">${b.on ? 'Running' : 'Off'}</span>${b.live ? '<span class="bt-real">Real money</span>' : ''}<b>${esc(status)}</b>${bits.join('')}<span>${esc((chosen?.label || '').replace(/^Strategy: /, ''))} · ${c.tf.toUpperCase()}</span></div>
      ${left ? `<div class="bt-prog" role="progressbar" aria-label="Charts read" aria-valuenow="${total - left}" aria-valuemax="${total}"><i style="width:${((total - left) / total) * 100}%"></i></div>` : ''}${this.errorHtml()}${b.atBinance ? this.accountHtml() : ''}
      <div class="bt-tiles">${tile('Balance (USDT)', formatNumber(eq, 2))}${tile('Profit / loss', `${signed(all)} (${signed((all / paid) * 100)}%)`, cls(all))}${held && s.trades.length + s.positions.length ? tile('Same money in Bitcoin', `${signed(held.value - paid)} (${signed(held.pct)}%)`, cls(held.pct)) : ''}${tile('Open now', `${s.positions.length} of ${c.max}`)}${tile('Trades closed', st.trades)}${tile('Winners', st.winRate == null ? '—' : `${fixed(st.winRate, 0)}%`)}${b.atBinance && s.funding ? tile('Funding', signed(s.funding), cls(s.funding)) : ''}${up == null ? '' : tile('Time running', `${fixed(up * 100, 0)}%`)}${s.started ? '<button type="button" class="bt-link" data-do="funds">Add funds</button>' : ''}</div>
      ${this.sortBar()}${s.positions.length ? `<div class="bt-cards">${this.sorted(s.positions, 'sortOpen', (p) => p.t, (p) => b.engine.profit(p) / (p.qty * p.price / (p.lev || 1))).map((p) => this.card(p)).join('')}</div>` : `<p class="bt-note">${b.on ? 'No open positions. A position appears here as soon as the bot opens one.' : 'Press Start and the bot looks for trades by itself. Its strategy and coins are under Settings.'}</p>`}`;
  }

  /** Above the open positions: their order, and the way back to a hidden log. */
  sortBar() {
    const show = this.opts.log === false ? '<button type="button" class="bt-showlog" data-log="1">Show live log</button>' : '';
    return this.bot.state.positions.length > 1 ? this.sortHtml('sortOpen', show) : show ? `<div class="bt-sort">${show}</div>` : '';
  }

  /** An open position as Binance's app shows it; a click opens its chart. */
  card(p) {
    const b = this.bot, long = p.side === 'long', mark = b.engine.prices.get(p.symbol) ?? p.last, v = b.engine.profit(p), size = p.qty * mark, lev = p.lev || 1, margin = (p.qty * p.price) / lev, { stop, target, why } = levelsOf(p, b.state.config.safety, b.state.config.target), coin = p.symbol.replace(/USD[TC]$/, ''), liq = b.atBinance ? b.broker.account?.liq?.[p.symbol] : null, sell = nextPart(p, b.state.config);
    const cell = (label, value, c = '', more = '') => `<div><small>${label}</small><b class="${c}">${value}</b>${more ? `<small>${more}</small>` : ''}</div>`, away = (x) => `${signed((x / mark - 1) * 100, 1)}%`;
    return `<div class="bt-pos${this.view()?.state?.symbol === `BINANCEF:${p.symbol}` ? ' shown' : ''}" data-sym="${esc(p.symbol)}" tabindex="0" role="button" aria-label="Open the chart of ${esc(p.symbol)}"><div class="bt-ptop"><i class="${p.side}" title="${long ? 'Long' : 'Short'}">${long ? 'B' : 'S'}</i><b>${esc(p.symbol)}</b><span>Perp</span><span>${long ? 'Long' : 'Short'} ${lev}x</span>${p.added ? `<span title="Bought because the first entry was winning">Entry ${p.added + 1}</span>` : ''}${p.rev ? '<span title="The opposite of the strategy\'s signal, which was strongly against Bitcoin">Reversed</span>' : ''}<button type="button" data-close="${esc(p.key)}">Close</button></div>
      <div class="bt-row big">${cell('PNL (USDT)', signed(v), cls(v))}${cell('ROI', `${signed((v / margin) * 100)}%`, cls(v))}</div>
      <div class="bt-row">${cell('Size (USDT)', formatNumber(size, 2), '', `${formatNumber(p.qty, 4)} ${esc(coin)}`)}${cell('Margin (USDT)', formatNumber(margin, 2))}${target != null ? cell('Target', px(target), '', away(target)) : sell && !(liq && lev > 1) ? cell(`Sells ${b.state.config.part}% at`, px(sell), '', away(sell)) : cell('Liq. price', liq ? px(liq) : '—')}</div>
      <div class="bt-row">${cell('Entry price', px(p.price))}${cell('Mark price', px(mark))}${cell(why === 'Safety stop' ? 'Safety stop' : 'Stop', px(stop), '', away(stop))}</div>
      <small class="bt-foot">Open for ${span(Date.now() - p.t)}, since ${when(p.t)}</small></div>`;
  }

  /** The shown bot's entry and stop on the active chart. */
  lines() {
    const v = this.view(), d = this.drawn, b = this.bot, mine = v?.main && v.state?.symbol?.startsWith('BINANCEF:') ? b.state.positions.filter((p) => `BINANCEF:${p.symbol}` === v.state.symbol) : [];
    const want = mine.flatMap((p) => { const { stop, target } = levelsOf(p, b.state.config.safety, b.state.config.target); return [[p.price, `Bot ${p.side}`, p.side === 'long' ? '#26C6DA' : '#FFA726', 2], [stop, 'Bot stop', '#EC5246', 1], ...(target ? [[target, 'Bot target', '#2BB38A', 1]] : nextPart(p, b.state.config) ? [[nextPart(p, b.state.config), `Bot sells ${b.state.config.part}%`, '#2BB38A', 1]] : [])]; }), sig = JSON.stringify(want);
    if (d?.main === v?.main && d?.sig === sig) return;
    for (const l of d?.lines || []) try { d.main.removePriceLine(l); } catch { /* that chart is gone */ }
    this.drawn = v?.main ? { main: v.main, sig, lines: want.map(([price, title, color, lineStyle]) => v.main.createPriceLine({ price, title, color, lineWidth: 1, lineStyle, axisLabelVisible: true })) } : null;
  }

  get key() { return this.keys[this.bot.mode.id]; }

  /** A tab without its key: how to get one, and where it goes. */
  keyHtml() {
    if (!appHas(this.bot.mode.id)) return '<p class="bt-note">This needs the desktop app, in its newest version: a web page can\'t keep a key safely.</p>';
    if (this.bot.live) return this.liveKeyHtml();
    return `<div style="display:grid;gap:12px"><p class="bt-note">The same bot, with real orders on Binance's <b>Demo Trading</b>: free, with pretend money. It needs a key made there:</p>
      <ol class="bt-note" style="padding-left:18px"><li>Open <b>demo.binance.com</b> and log in.</li><li>Open <b>API Management</b> from the profile menu there and create a key.</li><li>Paste both parts here.</li></ol>
      <form class="bt-form" data-bt="key"><label>Demo API key<input class="field" name="key" type="password" autocomplete="off" spellcheck="false" required></label><label>Demo secret key<input class="field" name="secret" type="password" autocomplete="off" spellcheck="false" required></label>
      <div class="wide" style="display:flex;gap:10px;align-items:center"><button type="submit" class="btn-primary"${this.joining ? ' disabled' : ''}>${this.joining ? 'Checking…' : 'Connect'}</button><span class="bt-note${this.keyError ? ' bad' : ''}" role="status">${esc(this.keyError || '')}</span></div></form>
      <p class="bt-note">Don't use a key of your real account. This part of the app only talks to Binance's demo, where a real key doesn't work. The demo key is encrypted on this PC.</p></div>`;
  }

  liveKeyHtml() {
    const demo = this.bots.find((b) => b.mode.id === 'demo').state, days = demo.started ? Math.floor((Date.now() - demo.started) / 86400000) : 0;
    return `<div style="display:grid;gap:12px"><p class="bt-note"><span class="bt-real">Real money</span> <b>You can lose what you put in here.</b> ${demo.started ? `Your demo bot has run for ${days} day${days === 1 ? '' : 's'} and closed ${demo.trades.length} trade${demo.trades.length === 1 ? '' : 's'}.` : 'Your demo bot has not run yet.'} Let it run for about a month first, and have the results looked at.</p>
      <ol class="bt-note" style="padding-left:18px;display:grid;gap:4px"><li>At <b>binance.com</b>, open <b>API Management</b> and create a <b>new</b> key for the bot only. The read-only key of the charts stays as it is.</li><li>Turn on <b>Enable Reading</b> and <b>Enable Futures</b>, and nothing else. A key that can withdraw or transfer is refused here.</li><li>If Binance offers it, restrict the key to your own IP address.</li><li>Move only the money the bot may use to your USDⓈ-M futures wallet. The account must be in One-way Mode.</li></ol>
      <form class="bt-form" data-bt="key"><label>API key<input class="field" name="key" type="password" autocomplete="off" spellcheck="false" required></label><label>Secret key<input class="field" name="secret" type="password" autocomplete="off" spellcheck="false" required></label><label>Your limit: the most its positions may be worth (USDT)<input class="field" name="limit" type="number" min="20" max="100000" step="10" value="500" required></label>
      <div class="wide" style="display:flex;gap:10px;align-items:center"><button type="submit" class="btn-primary"${this.joining ? ' disabled' : ''}>${this.joining ? 'Checking…' : 'Connect'}</button><span class="bt-note${this.keyError ? ' bad' : ''}" role="status">${esc(this.keyError || '')}</span></div></form>
      <p class="bt-note">Connecting doesn't start anything. The key is encrypted on this PC and is never shown again, synced or put in the key file. On the coins it trades, the bot sets Isolated margin and its own leverage: check both before you trade those by hand.</p></div>`;
  }

  /** tools: with the test order and the key, under Settings. */
  accountHtml(tools = false) {
    const { live } = this.bot, a = this.bot.broker.account, soon = this.key.until && this.key.until - Date.now() < 14 * 86400000, warn = this.bot.apart ? `<p class="bt-note bad" role="alert">Can't compare with the ${this.bot.broker.where}, trying again: ${esc(this.bot.apart)}</p>` : '';
    return `${warn}<p class="bt-note">${live ? 'Key' : 'Demo key'} ${esc(this.key.key)}${this.key.kept ? '' : ' (kept until the app closes)'}${a ? ` · ${live ? 'Futures account' : 'Demo account'}: ${formatNumber(a.wallet, 2)} USDT, ${formatNumber(a.available, 2)} free${a.others.length ? ` · Not the bot's: ${esc(a.others.map((x) => x.replace(/USDT$/, '')).slice(0, 8).join(', '))}` : ''}` : ''}${live ? ` · Your limit: <b>${formatNumber(this.key.limit, 0)} USDT</b>` : ''}${soon ? ` · <b>Binance ends this key's trading right on ${when(this.key.until)}</b>` : ''}${this.bot.on || !tools ? '' : ` · <button type="button" class="bt-link" data-do="trial"${this.trying ? ' disabled' : ''}>${this.trying ? 'Testing…' : 'Test order'}</button> · <button type="button" class="bt-link" data-do="key-off">Remove key</button>`}</p>${live && tools && !this.bot.on ? `<form class="bt-form" data-bt="limit"><label>Your limit: the most its positions may be worth (USDT)<input class="field" name="limit" type="number" min="20" max="100000" step="10" value="${this.key.limit}" required></label><div style="align-self:end"><button type="submit" class="btn-ghost">Save limit</button></div></form>` : ''}${tools && this.tried ? `<p class="bt-note${this.tried.bad ? ' bad' : ''}" role="status">${esc(this.tried.text)}</p>` : ''}`;
  }

  async saveLimit(form) {
    const limit = Number(form.elements.limit.value);
    if (!await askConfirm(`Let the bot hold up to ${limit} USDT of real positions?`, { ok: 'Save limit' })) return;
    try { this.keys.live = await askApp('live', 'setLimit', { limit }); this.bot.error = this.bot.problem(); this.toast('Limit saved'); } catch (e) { this.toast(e.message); }
    this.paint();
  }

  async connectKey(form) {
    if (form.dataset.bt === 'limit') { this.saveLimit(form); return; }
    const id = this.bot.mode.id, keys = { key: form.elements.key.value, secret: form.elements.secret.value, ...(id === 'live' ? { limit: form.elements.limit.value } : {}) };
    this.joining = true;
    this.keyError = null;
    this.paint();
    try { this.keys[id] = await askApp(id, 'connect', keys); } catch (e) { this.keyError = e.message; } finally { this.joining = false; this.paint(); }
  }

  /** The chart's place in the page; drawCurve() fills it. It takes a few points to show anything. */
  curveHtml() { return this.bot.state.points.length >= 4 ? '<div class="bt-curve" data-keep></div>' : ''; }

  drawCurve() {
    const s = this.bot.state, el = this.el.querySelector('.bt-curve');
    if (!el) { this.curve.show(null); return; }
    const curve = curveOf(s, this.bot.engine.equity);
    this.curve.show(el, { curve, days: daysOf(curve, s.trades), trades: s.trades, range: Object.hasOwn(RANGES, this.opts.curve ?? '') ? this.opts.curve : 'all', day: this.dayOnly });
  }

  formHtml() {
    const c = this.bot.state.config, off = this.bot.on ? ' disabled' : '', list = this.bot.strategies(), eq = this.bot.engine.equity;
    const q = (k, name) => `<button type="button" class="bt-q" data-help="${k}" aria-label="About: ${name}" aria-expanded="false">?</button>`, fld = (k, label, control, more = '') => `<div class="bt-fld"><label><span>${label}</span>${control}</label>${q(k, label)}${more}</div>`;
    const num = (k, label, step = 1, more = '') => fld(k, label, `<input class="field" type="number" data-c="${k}" value="${c[k]}" step="${step}" min="0"${off}>`, more), pick = (k, label, options) => fld(k === 'source' ? 'source' : k, label, `<select class="field" data-c="${k}"${off}>${options.map(([v, text]) => `<option value="${esc(v)}"${v === c[k] ? ' selected' : ''}>${esc(text)}</option>`).join('')}</select>`);
    const check = (k, label) => `<div class="bt-chk"><label class="check"><input type="checkbox" data-c="${k}"${c[k] ? ' checked' : ''}${off}>${label}</label>${q(k, label)}</div>`;
    const each = eq * (c.size / 100) * c.leverage;
    return `<h4>Settings${this.bot.on ? ' <span class="bt-note">(stop the bot to change them)</span>' : ''}</h4><div class="bt-plan" style="margin-bottom:14px"><h4>How it will run</h4>${plan(c, eq)}</div><div class="bt-form">
      ${pick('strategy', 'Strategy', list.map((x) => [x.id, x.label.replace(/^Strategy: /, '')]))}${pick('tf', 'Timeframe', Object.keys(FRAMES).map((f) => [f, f.toUpperCase()]))}
      ${num('balance', 'Starting balance (USDT)', 100)}${num('size', 'Margin per trade (% of balance)', 1)}${num('leverage', 'Leverage', 1)}${num('max', 'Coins open at once, at most', 1)}${num('safety', 'Safety stop (% price move)', 1)}${num('target', 'Take profit, all of it (% price move, 0: off)', 5)}${num('part', 'Sell part of a winner (% of it, 0: off)', 5)}${c.part > 0 ? num('partAt', 'Sell the part at (% price move)', 5) : ''}${num('idle', 'Close when sideways for (days, 0: off)', 1)}${c.idle > 0 ? num('idleAt', 'Sideways: only after a gain of (%)', 5) : ''}${num('adds', 'Add to a winning long, times (0: off)', 1)}${c.adds > 0 ? num('addAt', 'Add again every (% above the last entry)', 1) : ''}${num('dayLoss', 'Stop for the day at a loss of %', 1)}${num('floor', 'Total loss limit (USDT, 0: off)', 10)}
      <p class="bt-note wide">Each trade is about ${formatNumber(each, 2)} USDT; with ${c.max} coins open that is ${fixed(Math.min(c.leverage, (c.size * c.leverage * c.max) / 100), 1)}× your balance${c.adds > 0 ? `, and up to ${fixed(Math.min(c.leverage, (c.size * c.leverage * c.max * (c.adds + 1)) / 100), 1)}× if all of them are added to` : ''}.</p>
      ${pick('source', 'Coins', Object.entries(SOURCES))}${c.source === 'volume' || c.source === 'gainers' ? num('top', 'How many coins', 10) : ''}${pick('btc', 'Bitcoin filter', [['off', 'Off'], ['strong', 'Skip trades strongly against it'], ['reverse', 'Reverse trades strongly against it'], ['any', 'Only trade with it']])}${pick('order', 'Which trades go first', Object.entries(ORDERS))}
      ${c.source !== 'list' ? '' : `<label class="wide">My coins (Binance Futures)<textarea class="field" data-c="coins" spellcheck="false"${off}>${c.coins.map((s) => s.replace(/USDT$/, '')).join(', ')}</textarea></label>
      <div class="wide" style="display:flex;flex-wrap:wrap;gap:8px"><button type="button" class="btn-ghost" data-do="coins-main"${off}>15 large coins</button><button type="button" class="btn-ghost" data-do="coins-list"${off}>From my watchlist</button></div>`}
      <div class="wide"><button type="button" class="btn-ghost" data-do="tested"${off}>Use the tested settings</button> <button type="button" class="btn-ghost" data-do="few"${off} title="Watches the 8 most traded coins and opens at most 5, with WaveTrend + EMA 200 on 4H, and adds to longs that keep rising">Use the 5-coin settings</button></div>
      ${c.part > 0 ? check('partMore', `Sell a part again at every further ${c.partAt}%`) : ''}${check('shorts', 'Also go short, if the strategy does')}${check('join', 'Join trades already running when I start')}
      <label class="check"><input type="checkbox" data-o="sound"${this.opts.sound ? ' checked' : ''}>Sound on a trade</label><label class="check"><input type="checkbox" data-o="popup"${this.opts.popup ? ' checked' : ''}>Notification on a trade</label>
      ${/Windows/.test(navigator.userAgent) ? '<p class="bt-note wide">Let the PC sleep and wake for each candle: <button type="button" class="bt-link" data-do="wake">see how</button></p>' : ''}</div>${this.fundsHtml()}`;
  }

  /** More money for the bot, also while it runs. */
  fundsHtml() {
    const b = this.bot, s = b.state, put = addedTo(s), f = this.funds || {};
    if (!s.started) return '';
    return `<h4 style="margin-top:18px">Add funds</h4><form class="bt-funds" data-bt="funds"><label>Amount (USDT)<input class="field" name="amount" type="number" min="1" step="any" required></label><button type="submit" class="btn-ghost"${f.busy ? ' disabled' : ''}>${f.busy ? 'Checking…' : 'Add'}</button></form>
      <p class="bt-note${f.bad ? ' bad' : ''}" role="status" style="margin-top:8px">${f.text ? esc(f.text) : `${b.atBinance ? `First move the money to your ${b.broker.where} at Binance. This only tells the bot that it may use it.` : 'Pretend money.'} It doesn't count as profit. ${put ? `Put in so far: ${formatNumber(s.config.balance, 2)} at the start and ${formatNumber(put, 2)} added.` : ''}`}</p>`;
  }

  async addFunds(form) {
    const bot = this.bot, v = Math.round(Number(form.elements.amount.value) * 100) / 100;
    if (this.funds?.busy) return;
    this.funds = { busy: true };
    this.paint();
    try {
      const no = await bot.cantAdd(v);
      if (no) { this.funds = { bad: true, text: no }; return; }
      if (!await askConfirm(`Add ${formatNumber(v, 2)} USDT to the ${bot.mode.label.toLowerCase()} bot? This can't be taken back. New trades get larger.`, { ok: 'Add', danger: false })) { this.funds = null; return; }
      bot.engine.addFunds(v);
      bot.askedAt = 0; // Bitcoin's price of now is wanted
      bot.bitcoin();
      bot.error = bot.on ? null : bot.problem();
      bot.save(true);
      this.funds = { text: `${formatNumber(v, 2)} USDT added.` };
    } catch (e) { this.funds = { bad: true, text: e.message }; } finally { this.paint(); }
  }

  /** The text behind a question mark; pinned: it was clicked and stays. */
  help(btn, pinned = false) {
    this.unhelp();
    const tip = document.createElement('div'), r = btn.getBoundingClientRect(), { config } = this.bot.state;
    tip.className = 'bt-tip';
    tip.id = 'bt-tip';
    tip.setAttribute('role', 'tooltip');
    tip.innerHTML = guideFor(btn.dataset.help, config, this.bot.engine.equity);
    document.body.append(tip);
    const h = tip.offsetHeight, w = tip.offsetWidth, up = r.top - 8 - h >= 12;
    tip.style.left = `${Math.max(12, Math.min(innerWidth - w - 12, r.right - w))}px`;
    tip.style.top = `${up ? r.top - 8 - h : Math.max(12, Math.min(innerHeight - h - 12, r.bottom + 8))}px`;
    btn.setAttribute('aria-expanded', 'true');
    btn.setAttribute('aria-describedby', 'bt-tip');
    this.tip = { tip, btn, pinned };
  }

  unhelp() { const t = this.tip; if (!t) return; clearTimeout(this.tipOff); t.tip.remove(); t.btn.setAttribute('aria-expanded', 'false'); t.btn.removeAttribute('aria-describedby'); this.tip = null; }

  helpEvents(el) {
    const at = (e) => e.target.closest?.('[data-help]');
    el.addEventListener('pointerover', (e) => { const b = at(e); if (b && e.pointerType === 'mouse' && !this.tip?.pinned && this.tip?.btn !== b) this.help(b); });
    el.addEventListener('pointerout', (e) => { if (at(e) && !this.tip?.pinned) this.tipOff = setTimeout(() => { if (!this.tip?.pinned && !this.tip?.tip.matches(':hover')) this.unhelp(); }, 150); });
    el.addEventListener('scroll', () => this.unhelp(), true);
    document.addEventListener('pointerdown', (e) => { if (this.tip && !this.tip.tip.contains(e.target) && !at(e)) this.unhelp(); }, true);
    document.addEventListener('pointermove', (e) => { if (this.tip && !this.tip.pinned && !this.tip.tip.contains(e.target) && !this.tip.btn.contains(e.target)) { clearTimeout(this.tipOff); this.tipOff = setTimeout(() => { if (this.tip && !this.tip.pinned && !this.tip.tip.matches(':hover')) this.unhelp(); }, 150); } });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.tip) { e.stopPropagation(); this.unhelp(); } }, true);
  }

  tradesHtml() {
    const s = this.bot.state, st = statsOf(s, this.bot.engine.equity), tile = (l, v, k = '') => `<div><span>${l}</span><b class="${k}">${v}</b></div>`, sym = (x) => `<button type="button" class="sym" data-sym="${esc(x)}" title="Open the chart">${esc(x.replace(/USDT$/, ''))}</button>`;
    const open = openByCoin(s.positions, (p) => this.bot.engine.profit(p)), again = againOf(s.trades, open), coins = this.opts.byCoin === true, watched = this.bot.on || this.bot.atBinance;
    if (this.dayOnly && !s.trades.some((t) => dayKey(t.t1) === this.dayOnly) && !s.points.some(([t]) => dayKey(t) === this.dayOnly)) this.dayOnly = null; // the other bot's day
    const list = s.trades.filter((t) => (!this.dayOnly || dayKey(t.t1) === this.dayOnly) && (!this.openOnly || open.has(t.symbol))), money = (v, p) => `${signed(v)} (${signed(p)}%)`, most = 100;
    const nowCell = (x) => { const o = open.get(x); return o ? `<td class="bt-now">${o.list.map((q) => `<span class="bt-chip ${cls(q.pnl)}" title="Open for ${span(Date.now() - q.t)}, since ${when(q.t)}${watched ? '' : '. The bot is off: this is the last price it saw'}">${q.side === 'long' ? 'Long' : 'Short'} ${money(q.pnl, q.pct)}</span>`).join(' ')}</td>` : '<td class="bt-now muted">—</td>'; };
    const rows = coins
      ? this.sorted(byCoin(list), 'sortClosed', (c) => c.last, (c) => c.pnl).slice(0, most).map((c) => `<tr><td>${sym(c.symbol)}</td><td>${c.n}</td><td>${fixed((c.won / c.n) * 100, 0)}%</td><td class="${cls(c.pnl)}">${signed(c.pnl)}</td><td class="${cls(c.pct)}">${signed(c.pct)}%</td><td>${when(c.last)}</td>${nowCell(c.symbol)}</tr>`)
      : this.sorted(list, 'sortClosed', (t) => t.t1, (t) => t.pct).slice(0, most).map((t) => `<tr><td>${sym(t.symbol)}</td><td>${t.side === 'long' ? 'Long' : 'Short'}${t.rev ? ' (reversed)' : ''}</td><td>${px(t.in)}</td><td>${px(t.out)}</td><td class="${cls(t.pnl)}">${money(t.pnl, t.pct)}</td><td>${esc(t.why)}</td><td>${span(t.t1 - t.t0)}</td><td>${when(t.t1)}</td>${nowCell(t.symbol)}</tr>`);
    const head = coins ? ['Coin', 'Trades', 'Winners', 'Total (USDT)', 'Average', 'Last closed', 'Open now'] : ['Coin', 'Side', 'In', 'Out', 'Profit / loss', 'Why', 'Held', 'Closed', 'Open now'], total = coins ? new Set(list.map((t) => t.symbol)).size : list.length;
    const dayText = this.dayOnly && new Date(`${this.dayOnly}T12:00:00`).toLocaleDateString(locale, { day: 'numeric', month: 'long' });
    const press = (key, on, text, tip) => `<button type="button" data-closed="${key}" aria-pressed="${on}" title="${tip}">${text}</button>`;
    return `${st.trades ? `<div class="bt-tiles">${tile('Closed trades', st.trades)}${tile('Winners', `${fixed(st.winRate, 0)}%`)}${tile('Profit of closed trades', signed(st.net), cls(st.net))}${tile('Profit factor', st.factor == null ? '—' : fixed(st.factor, 2))}${tile('Best / worst', `${signed(st.best, 1)}% / ${signed(st.worst, 1)}%`)}${tile('Largest drop', `${fixed(st.drawdown, 1)}%`)}</div>` : ''}${this.curveHtml()}
      ${again ? `<p class="bt-note bt-again"><b>${again.n} of these coins ${again.n === 1 ? 'is' : 'are'} open again:</b> ${[again.up ? `<span class="up">${again.up} in profit</span>` : '', again.down ? `<span class="down">${again.down} at a loss</span>` : ''].filter(Boolean).join(', ') || 'unchanged'}, together <b class="${cls(again.pnl)}">${signed(again.pnl)} USDT</b>${watched ? '' : ' at the last prices seen: the bot is off'}.</p>` : ''}
      ${s.trades.length ? this.sortHtml('sortClosed', `<span class="bt-pick">${press('coin', coins, 'By coin', 'Each coin once, with its trades added up')}${again || this.openOnly ? press('open', !!this.openOnly, 'Open now only', 'Only coins with a position open now') : ''}${this.dayOnly ? press('day', true, `${esc(dayText)} ×`, 'Show all days again') : ''}</span>`) : ''}${rows.length ? `<div class="bt-scroll"><table class="bt-closed"><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr>${rows.join('')}</table></div>${total > most ? `<p class="bt-note">The first ${most} of ${total}. The CSV file has them all.</p>` : ''}` : `<p class="bt-note">${s.trades.length ? `No closed trades${this.dayOnly ? ` on ${esc(dayText)}` : ''}${this.openOnly ? ' of coins that are open now' : ''}.` : 'No closed trades yet.'}</p>`}
      ${s.trades.length || s.log.length ? `<div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px"><button type="button" class="btn-primary" data-do="review"${this.making ? ' disabled' : ''}>${this.making ? 'Collecting…' : 'Download review file'}</button>${s.trades.length ? '<button type="button" class="btn-ghost" data-do="csv">Download trades (CSV)</button>' : ''}${this.bot.on ? '' : '<button type="button" class="btn-ghost" data-do="reset">Start over</button>'}</div><p class="bt-note">The review file holds the settings, every trade and signal, also the skipped ones, the balance, and the strategy's code and candles. No keys or account details.</p>` : ''}`;
  }

  /** Real money starts only after this. */
  sure(bot) {
    const problem = bot.problem(), c = bot.state.config, each = (bot.engine.equity * c.size * c.leverage) / 100;
    if (problem) { bot.error = problem; this.paint(); return false; }
    return askConfirm(`Start with REAL MONEY? ${bot.chosen()?.label.replace(/^Strategy: /, '')}, ${c.tf.toUpperCase()}, ${bot.coinsText()}. About ${formatNumber(each, 2)} USDT per trade at ${c.leverage}x, up to ${c.max} at once. A trade that hits its safety stop loses about ${formatNumber((each * c.safety) / 100, 2)} USDT. In the tests this kind of strategy lost most of its trades, fell 30 to 60% at times, and lost money from May 2025 to December 2026. You can lose this money.`, { ok: 'Start with real money' });
  }

  /** One position closed by hand. */
  async shut(key) {
    const bot = this.bot, p = bot.state.positions.find((x) => x.key === key);
    if (!p || !await askConfirm(`Close ${p.side} ${p.symbol} at the price of now?`, { ok: 'Close position' })) return;
    await bot.compare(true);
    await bot.engine.close(p, bot.engine.prices.get(p.symbol) ?? p.last, 'Closed by hand');
    bot.save(true);
    this.paint(true);
  }

  onChange(e) {
    const d = e.target.dataset;
    if (d.o) { this.opts[d.o] = e.target.checked; store.set('botView', this.opts); return; }
    if (e.target.matches('[data-show]')) { this.opts.show = e.target.value; store.set('botView', this.opts); this.paint(true); return; }
    if (!d.c || this.bot.on) return;
    const v = e.target.type === 'checkbox' ? e.target.checked : d.c === 'coins' ? e.target.value.split(/[\s,;]+/) : e.target.value;
    this.bot.setConfig({ [d.c]: v, ...(d.c === 'strategy' ? { btc: btcFor(v) } : {}) }); // each strategy's own filter
  }

  async onClick(e) {
    if (e.target.closest('.close')) { this.close(); return; }
    const sort = e.target.closest('[data-sort]')?.dataset, log = e.target.closest('[data-log]')?.dataset.log;
    if (sort || log) { if (sort) this.opts[sort.list] = sort.sort; else this.setLog(log === '1'); store.set('botView', this.opts); this.paint(true); return; }
    const closed = e.target.closest('[data-closed]')?.dataset.closed;
    if (closed) { if (closed === 'coin') { this.opts.byCoin = this.opts.byCoin !== true; store.set('botView', this.opts); } else if (closed === 'open') this.openOnly = !this.openOnly; else this.dayOnly = null; this.paint(true); return; }
    if (e.target.closest('.bt-alone')) { this.unhelp(); this.setAlone(!this.opts.alone); return; }
    const zoom = e.target.closest('[data-zoom]')?.dataset.zoom;
    if (zoom) { this.unhelp(); this.setZoom(+zoom ? this.opts.zoom + Number(zoom) : 100); store.set('botView', this.opts); return; }
    const ask = e.target.closest('[data-help]');
    if (ask) { if (this.tip?.btn === ask && this.tip.pinned) this.unhelp(); else this.help(ask, true); return; }
    const sym = e.target.closest('[data-sym]')?.dataset.sym, what = e.target.closest('[data-do]')?.dataset.do;
    const shut = e.target.closest('[data-close]')?.dataset.close, tab = e.target.closest('[data-view]')?.dataset.view;
    if (shut) { this.shut(shut); return; }
    if (tab) { this.tab = tab; this.paint(); return; }
    if (sym) { this.onPick(`BINANCEF:${sym}`); this.lines(); setTimeout(() => this.paint(true), 60); return; }
    const mode = e.target.closest('[data-bot]')?.dataset.bot;
    if (mode) { this.bot = this.bots.find((b) => b.mode.id === mode); this.opts.mode = mode; store.set('botView', this.opts); this.paint(); return; }
    if (what === 'funds') { this.funds = null; this.tab = 'settings'; this.paint(); const f = this.el.querySelector('[name=amount]'); f?.scrollIntoView({ block: 'center' }); f?.focus(); return; }
    if (what === 'wake') { showWakeHelp(); return; }
    if (what === 'key-off') { if (await askConfirm(this.bot.live && this.bot.state.positions.length ? 'Remove the key? The open positions stay at Binance with their stop orders, and the bot can\'t close them any more.' : `Remove the ${this.bot.live ? 'real-money' : 'demo'} key from this PC?`, { ok: 'Remove' })) { const { id } = this.bot.mode; this.keys[id] = await askApp(id, 'disconnect'); this.paint(); } return; }
    if (what === 'trial') {
      const { id } = this.bot.mode;
      if (this.bot.live && !await askConfirm('Buy about 6 USDT of a coin with REAL money and sell it again at once? It costs a few cents in fees.', { ok: 'Test with real money' })) return;
      this.trying = true;
      this.tried = null;
      this.paint();
      try {
        const r = await askApp(id, 'trial');
        this.tried = { text: `It works: bought ${formatNumber(r.usdt, 2)} USDT of ${r.symbol.replace(/USDT$/, '')} at ${px(r.entry)}, placed its stop at ${px(r.stop)}, sold at ${px(r.exit)} and took the stop away.` };
      } catch (err) { this.tried = { bad: true, text: `The test order failed: ${err.message}` }; } finally { this.trying = false; this.paint(); }
      return;
    }
    const bot = this.bot; // the tab may change while a question is open
    if (what === 'start') {
      if (this.bot.state.positions.length && !await askConfirm('Positions from before are still open. The bot goes on with them, by the strategy chosen now.', { ok: 'Start', danger: false })) return;
      if (bot.live && !await this.sure(bot)) return;
      this.tab = 'live';
      bot.start();
    } else if (what === 'stop') this.bot.stop();
    else if (what === 'close-all') { if (await askConfirm(`Close all ${this.bot.state.positions.length} positions of this bot at the price of now?`, { ok: 'Close all' })) { await bot.compare(true); await bot.engine.closeAll(); await bot.compare(true); bot.save(true); this.paint(); } } else if (what === 'few') this.bot.setConfig({ ...BOT_DEFAULTS, ...FEW_COINS, balance: this.bot.state.config.balance, floor: this.bot.state.config.floor }); else if (what === 'tested') this.bot.setConfig({ ...BOT_DEFAULTS, balance: this.bot.state.config.balance }); else if (what === 'coins-main') this.bot.setConfig({ coins: BOT_DEFAULTS.coins });
    else if (what === 'coins-list') {
      const coins = this.watchlist().filter((s) => /^BINANCEF?:.+(USDT|USDC)$/.test(s)).map((s) => s.replace(/^BINANCEF?:/, ''));
      if (coins.length) this.bot.setConfig({ coins }); else this.toast('No Binance coins in this watchlist');
    } else if (what === 'review') {
      if (this.making) return;
      this.making = true;
      this.paint(true);
      try {
        const r = await this.bot.review();
        downloadFile(`wickline-bot-${this.bot.atBinance ? `${this.bot.mode.id}-` : ''}review-${new Date().toLocaleDateString('sv')}.json`, JSON.stringify(r), 'application/json');
        this.toast(r.missing.length ? `Saved, but without the candles of ${r.missing.length} coins: try again later for a complete file` : 'Review file saved');
      } finally { this.making = false; this.paint(true); }
    } else if (what === 'csv') {
      downloadFile(`wickline-bot-${this.bot.atBinance ? `${this.bot.mode.id}-` : ''}${new Date().toLocaleDateString('sv')}.csv`, ['Coin,Side,Quantity,Entry,Exit,Opened,Closed,Profit USDT,Profit %,Fees,Furthest up %,Furthest down %,Bitcoin vs average %,Change 24h %,Change 30d %,ATR %,Relative volume,Strategy,Timeframe,Leverage,Reversed,Why', ...this.bot.state.trades.map((t) => [t.symbol, t.side, t.qty, t.in, t.out, new Date(t.t0).toISOString(), new Date(t.t1).toISOString(), t.pnl.toFixed(4), t.pct.toFixed(3), t.fees.toFixed(4), t.up?.toFixed(3) ?? '', t.down?.toFixed(3) ?? '', t.facts?.btc ?? '', t.facts?.ch24 ?? '', t.facts?.ch30d ?? '', t.facts?.atr ?? '', t.facts?.relVol ?? '', `"${String(this.bot.chosen(t.by)?.label ?? t.by ?? '').replace(/^Strategy: /, '').replace(/"/g, '""')}"`, t.tf ?? '', t.lev ?? '', t.rev ? 'yes' : '', `"${String(t.why).replace(/"/g, '""')}"`].join(','))].join('\n'), 'text/csv');
    } else if (what === 'reset') {
      if (bot.atBinance && bot.state.positions.length) { this.toast(`Close the open positions first: they are on the ${bot.broker.where}`); return; }
      if (!await askConfirm('Start over with the starting balance? The trades and the journal are deleted: download the review file first if you want to keep them.', { ok: 'Start over' })) return;
      const c = bot.state.config;
      for (const k of Object.keys(bot.state)) delete bot.state[k];
      Object.assign(bot.state, newState(c));
      bot.engine.journal.length = 0;
      bot.engine.noted = true;
      bot.feed.length = 0;
      this.log.key = null;
      bot.save(true);
      this.paint();
    }
  }
}
