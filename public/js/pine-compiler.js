// Runs Pine Script (v5 / v6) in the script worker. parsePine() gives a syntax tree, compile() turns
// it into JavaScript that runs once per bar, and the results go through the same functions the
// JavaScript scripts use (indicator, input, plot, marker, draw…), so the chart needs nothing new.
//
// Every name and text from the script is renamed or quoted on the way, so the generated code can
// only do what this file lets it. What can't be calculated correctly is an error that names the line;
// what only changes the looks (bar colors, candle plots) is skipped with a note in the console.

import { parsePine, PineError, pineVersion } from './pine-parser.js';
import { DRAW_LIMITS } from './script-drawings-data.js';
import { createLib, isNa, COLORS, parseColor, hex6, toText, tfSeconds, tfName, tfBucket, inSession, datePart } from './pine-lib.js';

const HIDDEN = 'rgba(0, 0, 0, 0)';

// --- names ---------------------------------------------------------------------------------
const PRICES = { open: 'open', high: 'high', low: 'low', close: 'close', volume: 'volume', hl2: 'hl2', hlc3: 'hlc3', ohlc4: 'ohlc4', hlcc4: 'hlcc4' };
const VARS = {
  na: 'NaN', bar_index: 'i$', last_bar_index: '(R.n - 1)', time: 'R.timeMs()', time_close: '(R.timeMs() + R.tfSec * 1000)', timenow: 'R.now',
  last_bar_time: 'R.msAt(R.n - 1)', time_tradingday: '(Math.floor(A.time[i$] / 86400) * 86400000)',
  'barstate.isfirst': '(i$ === 0)', 'barstate.islast': '(i$ === R.n - 1)', 'barstate.ishistory': '(i$ < R.n - 1)', 'barstate.isrealtime': '(i$ === R.n - 1)',
  'barstate.isnew': 'true', 'barstate.isconfirmed': '(i$ < R.n - 1)', 'barstate.islastconfirmedhistory': '(i$ === R.n - 2)',
  'syminfo.tickerid': 'R.symbol', 'syminfo.ticker': 'R.ticker', 'syminfo.root': 'R.ticker', 'syminfo.prefix': 'R.prefix', 'syminfo.description': 'R.ticker',
  'syminfo.mintick': 'R.mintick', 'syminfo.type': 'R.type', 'syminfo.pointvalue': '1', 'syminfo.timezone': '""', 'syminfo.session': '"regular"',
  'timeframe.period': 'R.tf', 'timeframe.main_period': 'R.tf', 'timeframe.multiplier': 'R.tfMult', 'timeframe.isintraday': '(R.tfSec < 86400)', 'timeframe.isminutes': '(R.tfSec < 86400 && R.tfSec >= 60)',
  'timeframe.isseconds': '(R.tfSec < 60)', 'timeframe.isdaily': '/D$/.test(R.tf)', 'timeframe.isweekly': '/W$/.test(R.tf)', 'timeframe.ismonthly': '/M$/.test(R.tf)', 'timeframe.isdwm': '(R.tfSec >= 86400)',
  'math.pi': 'Math.PI', 'math.e': 'Math.E', 'math.phi': '1.618033988749895', 'math.rphi': '0.618033988749895',
  'strategy.position_size': 'R.pos().size', 'strategy.position_avg_price': 'R.pos().avg', 'strategy.openprofit': 'R.pos().profit',
  'strategy.equity': 'R.equity()', 'strategy.initial_capital': 'R.capital', 'strategy.netprofit': '(R.equity() - R.capital - R.pos().profit)',
  'strategy.long': '"long"', 'strategy.short': '"short"', 'chart.fg_color': '"#787B86"', 'chart.bg_color': '"#0F0F11"',
  'line.all': 'R.all("line")', 'label.all': 'R.all("label")', 'box.all': 'R.all("box")',
};
for (const [k, v] of Object.entries(COLORS)) VARS[`color.${k}`] = JSON.stringify(v.toLowerCase());
for (const [k, d] of ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'].entries()) VARS[`dayofweek.${d}`] = String(k + 1);
// Variables that are really functions without arguments.
const CALL_VARS = { 'ta.tr': [], 'ta.vwap': ['A.hlc3[i$]'], 'ta.obv': [], 'ta.accdist': [], 'ta.pvt': [],
  ...Object.fromEntries(['year', 'month', 'dayofmonth', 'dayofweek', 'hour', 'minute', 'second', 'weekofyear'].map((k) => [k, ['R.timeMs()']])) };
// Families of constants: the value is the name itself.
const CONSTS = /^(shape|location|size|plot\.(style|linestyle)_|line\.style_|label\.style_|hline\.style_|extend|xloc|yloc|display|position|text|format|barmerge|alert|currency|order|session|scale|font|adjustment|strategy\.(fixed|cash|percent_of_equity|commission|oca|direction|risk))/;

// What a script's calls to the chart look like: the parameter names, in order.
const DECL = 'title, shorttitle, overlay, format, precision, scale, ';
const SIGS = {
  indicator: `${DECL}max_bars_back, timeframe, timeframe_gaps, explicit_plot_zorder, max_lines_count, max_labels_count, max_boxes_count, max_polylines_count, dynamic_requests, behind_chart, calc_bars_count`,
  strategy: `${DECL}pyramiding, calc_on_order_fills, calc_on_every_tick, max_bars_back, backtest_fill_limits_assumption, default_qty_type, default_qty_value, initial_capital, currency, slippage, commission_type, commission_value, process_orders_on_close, close_entries_rule, margin_long, margin_short, explicit_plot_zorder, max_lines_count, max_labels_count, max_boxes_count, calc_bars_count, risk_free_rate, use_bar_magnifier, fill_orders_on_standard_ohlc, max_polylines_count, dynamic_requests, behind_chart`,
  plot: 'series, title, color, linewidth, style, trackprice, histbase, offset, join, editable, show_last, display, format, precision, force_overlay, linestyle',
  plotshape: 'series, title, style, location, color, offset, text, textcolor, editable, size, show_last, display, format, precision, force_overlay',
  plotchar: 'series, title, char, location, color, offset, text, textcolor, editable, size, show_last, display, format, precision, force_overlay',
  plotarrow: 'series, title, colorup, colordown, offset, minheight, maxheight, editable, show_last, display, format, precision, force_overlay',
  hline: 'price, title, color, linestyle, linewidth, editable, display',
  fill: 'plot1, plot2, color, title, editable, show_last, fillgaps, display',
  bgcolor: 'color, offset, editable, show_last, title, display, force_overlay',
  alert: 'message, freq', 'runtime.error': 'message',
  'log.info': '*', 'log.warning': '*', 'log.error': '*',
  'strategy.entry': 'id, direction, qty, limit, stop, oca_name, oca_type, comment, alert_message, disable_alert, when',
  'strategy.close': 'id, comment, qty, qty_percent, alert_message, immediately, disable_alert, when',
  'strategy.close_all': 'comment, alert_message, immediately, disable_alert, when',
  'strategy.exit': 'id, from_entry, qty, qty_percent, profit, limit, loss, stop, trail_price, trail_points, trail_offset, oca_name, comment, comment_profit, comment_loss, comment_trailing, alert_message, alert_profit, alert_loss, alert_trailing, disable_alert, when',
  'line.new': 'x1, y1, x2, y2, xloc, extend, color, style, width, force_overlay',
  'label.new': 'x, y, text, xloc, yloc, color, style, textcolor, size, textalign, tooltip, text_font_family, force_overlay, text_formatting',
  'box.new': 'left, top, right, bottom, border_color, border_width, border_style, extend, xloc, bgcolor, text, text_size, text_color, text_halign, text_valign, text_wrap, text_font_family, force_overlay, text_formatting',
  'table.new': 'position, columns, rows, bgcolor, frame_color, frame_width, border_color, border_width, force_overlay',
  'table.cell': 'table_id, column, row, text, width, height, text_color, text_halign, text_valign, text_size, bgcolor, tooltip, text_font_family, text_formatting',
  'table.clear': 'table_id, start_column, start_row, end_column, end_row', 'table.delete': 'table_id', 'table.cell_set_text': 'table_id, column, row, text',
};
// input.*: (defval, title, …). Older scripts call input() with a type or without.
const NUMERIC = 'defval, title, minval, maxval, step, tooltip, inline, group, confirm, display, active';
const PLAIN = 'defval, title, tooltip, inline, group, confirm, display, active';
const LISTED = 'defval, title, options, tooltip, inline, group, confirm, display, active';
const INPUTS = {
  input: 'defval, title, tooltip, inline, group, display, active', 'input.int': NUMERIC, 'input.float': NUMERIC, 'input.price': PLAIN, 'input.time': PLAIN, 'input.bool': PLAIN, 'input.color': PLAIN,
  'input.string': LISTED, 'input.text_area': 'defval, title, tooltip, group, confirm, display, active', 'input.source': PLAIN,
  'input.timeframe': LISTED, 'input.session': LISTED, 'input.symbol': PLAIN, 'input.enum': LISTED,
};
for (const [k, v] of Object.entries(INPUTS)) SIGS[k] = v;
// Same-place helpers of drawings: lbl.set_text(…), line.set_xy1(l, …). Each sets the fields listed.
const SETTERS = {
  line: { set_x1: ['x1'], set_x2: ['x2'], set_y1: ['y1'], set_y2: ['y2'], set_xy1: ['x1', 'y1'], set_xy2: ['x2', 'y2'], set_color: ['color'], set_width: ['width'], set_style: ['style'], set_extend: ['extend'], set_xloc: ['x1', 'x2', 'xloc'] },
  label: { set_x: ['x'], set_y: ['y'], set_xy: ['x', 'y'], set_text: ['text'], set_color: ['color'], set_textcolor: ['textcolor'], set_style: ['style'], set_size: ['size'], set_yloc: ['yloc'], set_tooltip: ['tooltip'], set_textalign: ['textalign'], set_xloc: ['x', 'xloc'] },
  box: { set_left: ['left'], set_right: ['right'], set_top: ['top'], set_bottom: ['bottom'], set_lefttop: ['left', 'top'], set_rightbottom: ['right', 'bottom'], set_bgcolor: ['bgcolor'], set_border_color: ['border_color'], set_border_width: ['border_width'], set_border_style: ['border_style'], set_extend: ['extend'], set_text: ['text'], set_text_color: ['text_color'], set_text_size: ['text_size'], set_text_halign: ['text_halign'], set_text_valign: ['text_valign'] },
};
const GETTERS = { line: ['x1', 'x2', 'y1', 'y2'], label: ['x', 'y', 'text'], box: ['left', 'right', 'top', 'bottom'] };
for (const [ns, all] of Object.entries(SETTERS)) {
  for (const [fn, fields] of Object.entries(all)) SIGS[`${ns}.${fn}`] = ['id', ...fields].join(', ');
  for (const f of GETTERS[ns]) SIGS[`${ns}.get_${f}`] = 'id';
  SIGS[`${ns}.delete`] = 'id'; SIGS[`${ns}.copy`] = 'id';
}
// Looks only: skipped, with one note in the console.
const SKIPPED = new Set(['barcolor', 'plotcandle', 'plotbar', 'alertcondition', 'linefill.new', 'linefill.set_color', 'linefill.delete', 'polyline.new', 'polyline.delete', 'max_bars_back',
  'table.cell_set_bgcolor', 'table.cell_set_text_color', 'table.cell_set_text_size', 'table.cell_set_tooltip', 'table.set_bgcolor', 'table.set_position', 'table.set_border_color', 'table.set_frame_color', 'table.merge_cells', 'table.cell_set_width', 'table.cell_set_height',
  'strategy.risk.allow_entry_in', 'strategy.risk.max_drawdown', 'strategy.risk.max_intraday_loss', 'strategy.risk.max_position_size', 'strategy.risk.max_cons_loss_days', 'strategy.risk.max_intraday_filled_orders']);
const NO_STATE = new Set(['alert', 'runtime.error', 'log.info', 'log.warning', 'log.error', 'table.cell', 'table.clear', 'table.delete', 'table.cell_set_text']);
const METHOD_SPACES = ['array', 'map', 'line', 'label', 'box', 'table'];

const LIB_NAMES = createLib({ A: {} }); // only for its names and parameters
const split = (s) => s.split(',').map((x) => x.trim()).filter(Boolean);
const paramsOf = (name) => (SIGS[name] !== undefined ? split(SIGS[name]) : LIB_NAMES[name] && split(LIB_NAMES[name][0]));

// --- compiler --------------------------------------------------------------------------------

/** Returns { create(R), declaration, title }: `create` gives the function that runs one bar. */
export function compile(code) {
  const version = pineVersion(code);
  if (version !== 5 && version !== 6) {
    throw new PineError(`This is Pine Script v${version}. Only v5 and v6 work here: in TradingView's editor, use "Convert code to v6" and paste the result`, 1);
  }
  const tree = parsePine(code);
  let uid = 0, site = 0;
  const hoisted = [], functions = [];
  const funcs = new Map(), types = new Map(), enums = new Map();
  const histNames = new Set(); // variables read with [n] somewhere: only these keep their history
  (function scan(x) {
    if (!x || typeof x !== 'object') return;
    if (Array.isArray(x)) { x.forEach(scan); return; }
    if (x.k === 'hist' && x.a.k === 'id') histNames.add(x.a.name);
    for (const v of Object.values(x)) if (v && typeof v === 'object') scan(v);
  })(tree.body);

  const err = (msg, node) => { throw new PineError(msg, node.line); };
  const q = JSON.stringify;
  const find = (scope, name) => { for (let s = scope; s; s = s.up) if (s.vars.has(name)) return s.vars.get(name); return null; };
  const inner = (scope, extra = {}) => ({ up: scope, vars: new Map(), fn: scope.fn, loop: scope.loop, ...extra });
  const pathOf = (e) => (e.k === 'id' ? e.name : e.k === 'member' ? (pathOf(e.a) === null ? null : `${pathOf(e.a)}.${e.name}`) : null);
  const rootOf = (e) => (e.k === 'member' ? rootOf(e.a) : e);

  function declare(scope, name, node, persist = false) {
    if (scope.vars.has(name)) err(`"${name}" is already declared here: use := to change it`, node);
    const v = { js: `v${++uid}_${name}`, hist: histNames.has(name) ? ++site : 0, slot: persist && scope.up ? ++site : 0, global: !scope.up };
    if (v.global) hoisted.push(v.js);
    scope.vars.set(name, v);
    return v;
  }
  const keep = (v) => (v.slot ? `S($, ${v.slot}).v = ${v.js}; ` : '') + (v.hist ? `H($${v.global ? '0' : ''}, ${v.hist})[i$] = ${v.js}; ` : '');

  // --- expressions
  function expr(e, scope) {
    const x = (n) => expr(n, scope);
    switch (e.k) {
      case 'num': return String(e.v);
      case 'str': return q(e.v);
      case 'bool': return String(e.v);
      case 'color': { const c = parseColor(e.v); return q(c[3] >= 1 ? hex6(c) : `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${c[3]})`); }
      case 'paren': return `(${x(e.a)})`;
      case 'list': return `[${e.items.map(x).join(', ')}]`;
      case 'cond': return `(T(${x(e.cond)}) ? ${x(e.a)} : ${x(e.b)})`;
      case 'un': return e.op === 'not' ? `(!T(${x(e.a)}))` : `(${e.op} ${x(e.a)})`;
      case 'bin': {
        const a = x(e.a), b = x(e.b);
        if (e.op === '==') return `Eq(${a}, ${b})`;
        if (e.op === '!=') return `Ne(${a}, ${b})`;
        // v6 stops at the first operand that settles it; v5 always runs both.
        if (e.op === 'and') return version >= 6 ? `(T(${a}) && T(${b}))` : `And(${a}, ${b})`;
        if (e.op === 'or') return version >= 6 ? `(T(${a}) || T(${b}))` : `Or(${a}, ${b})`;
        if (e.op === '/' && version === 5 && e.a.int && e.b.int) return `Math.trunc(${a} / ${b})`;
        return `(${a} ${e.op} ${b})`;
      }
      case 'hist': {
        const n = x(e.n);
        if (e.a.k === 'id') {
          const v = find(scope, e.a.name);
          if (v) return v.hist ? `Back(H($${v.global ? '0' : ''}, ${v.hist}), ${n}, ${v.js})` : err(`"${e.a.name}" has no history`, e);
          if (PRICES[e.a.name]) return `Back(A.${PRICES[e.a.name]}, ${n})`;
          if (e.a.name === 'bar_index') return `(i$ >= ${n} ? i$ - ${n} : NaN)`;
          if (e.a.name === 'time') return `R.msAt(i$ - ${n})`;
        }
        return `Past(H($, ${++site}), ${x(e.a)}, ${n})`;
      }
      case 'id': {
        const v = find(scope, e.name);
        if (v) return v.js;
        return builtin(e.name, e);
      }
      case 'member': {
        const root = rootOf(e), path = pathOf(e);
        if (root.k === 'id' && !find(scope, root.name)) {
          if (enums.has(root.name) && e.a.k === 'id') {
            const f = enums.get(root.name).find((y) => y.name === e.name);
            return f ? q(f.title) : err(`The enum "${root.name}" has no value "${e.name}"`, e);
          }
          return builtin(path, e);
        }
        return `Field(${x(e.a)}, ${q(e.name)})`;
      }
      case 'call': return call(e, scope);
      default: return err('This is not supported here', e);
    }
  }

  function builtin(name, node) {
    if (PRICES[name]) return `A.${PRICES[name]}[i$]`;
    if (Object.hasOwn(VARS, name)) return VARS[name];
    if (Object.hasOwn(CALL_VARS, name)) return lib(name, CALL_VARS[name]);
    if (/^syminfo\.(currency|basecurrency|country|industry|sector|volumetype)$/.test(name)) return '""';
    if (name.includes('.') && CONSTS.test(name)) return q(name);
    if (/^strategy\./.test(name)) return err(`${name} isn't supported yet`, node);
    if (funcs.has(name) || paramsOf(name)) return err(`"${name}" is a function: call it with ( )`, node);
    return err(name.includes('.') ? `"${name}" isn't supported here` : `"${name}" isn't declared`, node);
  }
  const lib = (name, args) => `L[${q(name)}](${[...(LIB_NAMES[name][2] ? [`S($, ${++site})`] : []), ...args].join(', ')})`;

  /** Puts named arguments in their places. */
  function arrange(name, params, args, scope, node, defaults = null) {
    if (params[0] === '*') {
      return args.map((a) => expr(a.value, scope));
    }
    const out = [];
    let k = 0;
    for (const a of args) {
      if (a.name === null) {
        if (k >= params.length) err(`${name}() takes at most ${params.length} argument${params.length === 1 ? '' : 's'}`, node);
        out[k++] = expr(a.value, scope);
        continue;
      }
      const at = params.indexOf(a.name);
      if (at < 0) err(`${name}() has no argument called "${a.name}"`, a);
      out[at] = expr(a.value, scope);
    }
    const last = defaults ? params.length : out.length;
    for (let j = 0; j < last; j++) {
      if (out[j] === undefined) out[j] = defaults ? defaults[j] ?? err(`${name}() is missing "${params[j]}"`, node) : 'undefined';
    }
    return out;
  }

  function call(e, scope) {
    const path = pathOf(e.fn), root = rootOf(e.fn);
    const own = root.k !== 'id' || !!find(scope, root.name);
    // A function of the script
    if (e.fn.k === 'id' && funcs.has(path)) return callOwn(path, e.args, scope, e);
    if (e.fn.k === 'id' && own) err(`"${path}" is a variable, not a function`, e);
    // value.method(…)
    if (own) {
      const m = e.fn.name, self = expr(e.fn.a, scope);
      if (funcs.get(m)?.method) return callOwn(m, e.args, scope, e, self);
      if (m === 'copy' && !e.args.length) return `R.copy(${self})`;
      const named = e.args.filter((a) => a.name).map((a) => a.name);
      const ns = METHOD_SPACES.filter((s) => paramsOf(`${s}.${m}`) && named.every((a) => paramsOf(`${s}.${m}`).includes(a)));
      if (!ns.length) {
        if (SKIPPED.has(`table.${m}`)) return skip(`table.${m}`);
        err(`".${m}()" isn't supported here`, e);
      }
      const params = paramsOf(`${ns[0]}.${m}`).slice(1);
      return `Method(${self}, ${q(m)}, [${arrange(`.${m}`, ns.length > 1 && !named.length ? ['*'] : params, e.args, scope, e).join(', ')}])`;
    }
    // Type.new(…)
    if (e.fn.k === 'member' && e.fn.name === 'new' && types.has(root.name)) {
      const t = types.get(root.name);
      const vals = arrange(path, t.map((f) => f.name), e.args, scope, e, t.map((f) => (f.def ? expr(f.def, scope) : 'NaN')));
      return `{ $type: ${q(root.name)}, ${t.map((f, k) => `${q(`_${f.name}`)}: ${vals[k]}`).join(', ')} }`.replace(/^/, '(').concat(')');
    }
    if (e.fn.k === 'member' && e.fn.name === 'copy' && types.has(root.name)) return `R.copy(${expr(e.args[0].value, scope)})`;
    if (path === null) err('This can\'t be called', e);
    if (path === 'indicator' || path === 'strategy' || path === 'library') err(`${path}() must be a statement of its own at the top of the script`, e);
    if (path === 'study') err('study() is from Pine Script v4: use indicator()', e);
    if (SKIPPED.has(path)) return skip(path);
    if (path === 'request.security') return security(e, scope);
    if (path === 'request.security_lower_tf') {
      const a = arrange(path, ['symbol', 'timeframe', 'expression', 'ignore_invalid_symbol', 'currency', 'ignore_invalid_timeframe', 'calc_bars_count'], e.args, scope, e);
      return `R.lower(${a[1]}, () => ${a[2]})`;
    }
    if (path.startsWith('request.')) err(`${path}() isn't supported: this app has no such data`, e);
    if (path === 'input.source') return sourceInput(e, scope);
    if (path === 'fill' && e.args.some((a) => ['top_value', 'top_color'].includes(a.name))) {
      R.notes.add('fill() with a gradient is drawn in its top color');
      const by = (n) => e.args.find((a) => a.name === n), pos = e.args.filter((a) => !a.name);
      const [p1, p2] = [by('plot1') || pos[0], by('plot2') || pos[1]];
      const color = by('top_color') || err('fill() needs its colors by name here', e);
      return `R.fill(S($, ${++site}), ${expr(p1.value, scope)}, ${expr(p2.value, scope)}, ${expr(color.value, scope)})`;
    }
    if (path.startsWith('array.new_') && !paramsOf(path)) return lib('array.new', arrange(path, ['size', 'initial_value'], e.args, scope, e));
    const params = paramsOf(path);
    if (!params) {
      if (path.startsWith('strategy.')) err(`${path}() isn't supported yet`, e);
      err(root.name === path ? `There is no function called "${path}"` : `${path}() isn't supported yet`, e);
    }
    const args = arrange(path, params, e.args, scope, e);
    if (SIGS[path] !== undefined) {
      const isInput = Object.hasOwn(INPUTS, path);
      if (isInput) {
        const names = params.map((p, k) => (args[k] === undefined || args[k] === 'undefined' ? null : `${p}: ${args[k]}`)).filter(Boolean);
        return `R.input(S($, ${++site}), ${q(path)}, () => ({ ${names.join(', ')} }))`;
      }
      const fn = path.replace('.', '_');
      const m = /^(line|label|box)\.(set|get)_(\w+)$/.exec(path);
      if (m) return `Method(${args[0]}, ${q(`${m[2]}_${m[3]}`)}, [${args.slice(1).join(', ')}])`;
      if (/^(line|label|box)\.(delete|copy)$/.test(path)) return path.endsWith('copy') ? `R.copy(${args[0]})` : `Method(${args[0]}, "delete", [])`;
      return `R.${fn}(${[...(NO_STATE.has(path) ? [] : [`S($, ${++site})`]), ...args].join(', ')})`;
    }
    if (/^ta\.(highest|lowest)(bars)?$/.test(path) && args.length > 1) {
      const src = (e.args.find((a) => a.name === 'source') || e.args.find((a) => !a.name))?.value;
      if (src?.k === 'id' && PRICES[src.name] && !find(scope, src.name)) args[0] = q(PRICES[src.name]);
    }
    return lib(path, args);
  }
  const skip = (name) => { R.notes.add(`${name}() isn't supported and was skipped`); return 'NaN'; };

  function callOwn(name, args, scope, node, self = null) {
    const f = funcs.get(name);
    let names = f.params.map((p) => p.name), defs = f.defaults;
    if (self !== null) { names = names.slice(1); defs = defs.slice(1); }
    const vals = arrange(name, names, args, scope, node, defs);
    return `${f.js}(${[`Sub($, ${++site})`, ...(self !== null ? [self] : []), ...vals].join(', ')})`;
  }

  function sourceInput(e, scope) {
    const args = Object.fromEntries(split(PLAIN).map((p, k) => [p, e.args.find((a) => a.name === p) || e.args.filter((a) => !a.name)[k]]).filter(([, a]) => a));
    const src = args.defval?.value.k === 'id' && PRICES[args.defval.value.name] ? args.defval.value.name : 'close';
    const rest = Object.entries(args).filter(([k]) => k !== 'defval').map(([k, a]) => `${k}: ${expr(a.value, scope)}`);
    return `A[R.input(S($, ${++site}), "input.source", () => ({ defval: ${q(src)}, ${rest.join(', ')} }))][i$]`;
  }

  function security(e, scope) {
    const params = ['symbol', 'timeframe', 'expression', 'gaps', 'lookahead', 'ignore_invalid_symbol', 'currency', 'calc_bars_count'];
    const a = arrange('request.security', params, e.args, scope, e);
    if (!a[2]) err('request.security() needs a symbol, a timeframe and an expression', e);
    return `R.security($, ${++site}, ${a[0]}, ${a[1]}, () => ${a[2]}, ${a[3] || 'undefined'}, ${a[4] || 'undefined'})`;
  }

  // --- statements. `target`: the JavaScript variable that takes the block's value, if anyone wants it.
  const isBlock = (e) => ['if', 'for', 'forin', 'while', 'switch'].includes(e.k);
  function block(list, scope, target) {
    return list.map((s, k) => statement(s, scope, k === list.length - 1 ? target : null)).join('\n');
  }
  function assignValue(value, scope, js) {
    return isBlock(value) ? `${js} = NaN;\n${structure(value, scope, js)}` : `${js} = ${expr(value, scope)};`;
  }
  function structure(s, scope, target) {
    const body = (list, extra) => `{\n${block(list, inner(scope, extra), target)}\n}`;
    switch (s.k) {
      case 'if': return `if (T(${expr(s.cond, scope)})) ${body(s.then)}${s.else ? ` else ${body(s.else)}` : ''}`;
      case 'while': return `while (T(${expr(s.cond, scope)})) ${body(s.body, { loop: true })}`;
      case 'for': {
        const id = ++uid, sc = inner(scope, { loop: true }), v = declare(sc, s.name, s);
        return `{ const a${id} = ${expr(s.from, scope)}, b${id} = ${expr(s.to, scope)}, s${id} = Step(a${id}, b${id}, ${s.by ? expr(s.by, scope) : 1});
for (let k${id} = a${id}; s${id} > 0 ? k${id} <= b${id} : k${id} >= b${id}; k${id} += s${id}) { let ${v.js} = k${id}; ${keep(v)}
${block(s.body, inner(sc), target)}\n} }`;
      }
      case 'forin': {
        const id = ++uid, sc = inner(scope, { loop: true });
        const v = declare(sc, s.name, s), ix = s.index ? declare(sc, s.index, s) : null;
        return `for (const [k${id}, x${id}] of Entries(${expr(s.list, scope)})) { let ${v.js} = x${id}; ${ix ? `let ${ix.js} = k${id};` : ''}
${block(s.body, inner(sc), target)}\n}`;
      }
      case 'switch': {
        const id = ++uid;
        let out = s.subject ? `{ const w${id} = ${expr(s.subject, scope)};\n` : '{\n';
        s.cases.forEach((c, k) => {
          const cond = c.cond ? `if (${s.subject ? `Eq(w${id}, ${expr(c.cond, scope)})` : `T(${expr(c.cond, scope)})`}) ` : k ? '' : 'if (true) ';
          out += `${k ? ' else ' : ''}${cond}${body(c.body)}`;
        });
        return `${out}\n}`;
      }
      default: return err('This is not supported here', s);
    }
  }

  function statement(s, scope, target = null) {
    const L = `R.line = ${s.line}; `;
    const give = (js) => (target ? `\n${target} = ${js};` : '');
    switch (s.k) {
      case 'if': case 'for': case 'forin': case 'while': case 'switch': return L + structure(s, scope, target);
      case 'break': case 'continue': if (!scope.loop) err(`${s.k} only works inside a loop`, s); return `${s.k};`;
      case 'expr': {
        const name = s.value.k === 'call' ? pathOf(s.value.fn) : null;
        if ((name === 'indicator' || name === 'strategy') && !scope.up) return ''; // read before the first bar
        return target ? `${L}${target} = ${expr(s.value, scope)};` : `${L}${expr(s.value, scope)};`;
      }
      case 'decl': {
        if (!s.persist) {
          // The value is worked out before the name exists, so `x = x + 1` reads the outer x.
          const tmp = `t${++uid}`, code1 = assignValue(s.value, scope, tmp);
          const v = declare(scope, s.name, s);
          return `${L}${v.global ? '' : `let ${v.js}; `}{ let ${tmp};\n${code1}\n${v.js} = ${tmp}; }\n${keep(v)}${give(v.js)}`;
        }
        const tmp = `t${++uid}`, first = assignValue(s.value, scope, tmp);
        const v = declare(scope, s.name, s, true), once = ++site;
        return `${L}${v.global ? '' : `let ${v.js} = S($, ${v.slot}).v; `}if (!S($, ${once}).done) { S($, ${once}).done = true; let ${tmp};\n${first}\n${v.js} = ${tmp}; }\n${keep(v)}${give(v.js)}`;
      }
      case 'tuple': {
        const tmp = `t${++uid}`, code1 = assignValue(s.value, scope, tmp);
        const vs = s.names.map((name) => (name === '_' ? null : declare(scope, name, s)));
        const names = vs.filter((v) => v && !v.global).map((v) => v.js);
        return `${L}${names.length ? `let ${names.join(', ')};` : ''} { let ${tmp};\n${code1}\n${tmp} = Tuple(${tmp}, ${vs.length});\n${vs.map((v, k) => (v ? `${v.js} = ${tmp}[${k}]; ${keep(v)}` : '')).join('')}}`;
      }
      case 'assign': {
        const op = s.op === ':=' ? null : s.op[0];
        if (s.target.k === 'member') {
          const obj = expr(s.target.a, scope), key = q(`_${s.target.name}`), tmp = `t${++uid}`;
          return `${L}{ let ${tmp};\n${assignValue(s.value, scope, tmp)}\nSetField(${obj}, ${key}, ${op ? `Field(${obj}, ${q(s.target.name)}) ${op} ${tmp}` : tmp}); }`;
        }
        const v = find(scope, s.target.name) || err(`"${s.target.name}" isn't declared yet: use = the first time`, s);
        if (v.global && scope.fn) err(`A function can't change "${s.target.name}", which is declared outside it`, s);
        const tmp = `t${++uid}`;
        return `${L}{ let ${tmp};\n${assignValue(s.value, scope, tmp)}\n${v.js} = ${op ? `${v.js} ${op} ${tmp}` : tmp}; }\n${keep(v)}${give(v.js)}`;
      }
      case 'func': {
        if (scope.up) err('A function has to be declared at the top level', s);
        if (funcs.has(s.name)) err(`There are two functions called "${s.name}": overloads aren't supported, so rename one`, s);
        const sc = { up: scope, vars: new Map(), fn: true, loop: false };
        const f = { js: `f${++uid}_${s.name}`, params: s.params, method: s.method, defaults: s.params.map((p) => (p.def ? expr(p.def, scope) : undefined)) };
        const vs = s.params.map((p) => declare(sc, p.name, s));
        const ret = `r${++uid}`;
        const body = block(s.body, inner(sc), ret);
        functions.push(`function ${f.js}($, ${vs.map((v) => v.js).join(', ')}) { let ${ret} = NaN; ${vs.map(keep).join('')}\n${body}\nreturn ${ret}; }`);
        funcs.set(s.name, f); // after its body: a Pine function can't call itself
        return '';
      }
      case 'type': types.set(s.name, s.fields); return '';
      case 'enum': enums.set(s.name, s.fields); return '';
      default: return err('This is not supported here', s);
    }
  }

  const R = { notes: new Set() };
  const top = { up: null, vars: new Map(), fn: false, loop: false };
  const decl = tree.body.find((s) => s.k === 'expr' && s.value.k === 'call' && ['indicator', 'strategy'].includes(pathOf(s.value.fn)));
  if (!decl) {
    const other = tree.body.find((s) => s.k === 'expr' && s.value.k === 'call' && ['study', 'library'].includes(pathOf(s.value.fn)));
    if (other) err(pathOf(other.value.fn) === 'library' ? "A library can't go on the chart: use a script with indicator()" : 'study() is from Pine Script v4: use indicator()', other);
    throw new PineError('A Pine script needs a line like indicator("My script", overlay = true)', 1);
  }
  const kind = pathOf(decl.value.fn), names = paramsOf(kind);
  const declArgs = {};
  let pos = 0;
  for (const a of decl.value.args) {
    const key = a.name ?? names[pos++];
    if (!names.includes(key)) err(`${kind}() has no argument called "${key}"`, a);
    declArgs[key] = constant(a.value);
  }
  function constant(e) {
    const v = e.k === 'paren' ? constant(e.a) : e.k === 'un' && e.op === '-' ? -constant(e.a) : ['num', 'str', 'bool'].includes(e.k) ? e.v : pathOf(e);
    return v === null ? undefined : v;
  }
  if (declArgs.timeframe) R.notes.add(`${kind}(timeframe = …) is ignored: the script runs on the chart's timeframe`);

  const main = block(tree.body, top, null);
  const js = `"use strict";
const { S, Sub, H, T, Eq, Ne, And, Or, Tuple, Step, Entries, Field, SetField, Method } = R.ops;
const { A, L } = R;
const $0 = R.root;
let i$ = 0;
const Back = (a, n, now) => { if (n !== n || n == null) return NaN; const k = Math.trunc(n); if (k < 0) throw new Error("History offsets can't be negative"); if (k === 0 && now !== undefined) return now; const v = a[i$ - k]; return v === undefined ? NaN : v; };
const Past = (a, v, n) => { a[i$] = v; return Back(a, n); };
let ${['$z', ...hoisted].join(' = NaN, ')} = NaN;
${functions.join('\n')}
return function bar(k) { i$ = k; const $ = $0;
${main}
};`;
  return { create: new Function('R', js), kind, args: declArgs, notes: [...R.notes], js }; // eslint-disable-line no-new-func
}

// --- running ------------------------------------------------------------------------------------

const T = (v) => v === true || (!!v && v === v); // eslint-disable-line no-self-compare
const ops = {
  S: ($, k) => $.m[k] || ($.m[k] = { key: `${$.path}/${k}` }),
  Sub: ($, k) => $.m[k] || ($.m[k] = { m: [], path: `${$.path}/${k}` }),
  H: ($, k) => $.m[k] || ($.m[k] = []),
  T,
  Eq: (a, b) => a === b,
  Ne: (a, b) => !isNa(a) && !isNa(b) && a !== b,
  And: (a, b) => T(a) && T(b),
  Or: (a, b) => T(a) || T(b),
  Tuple: (v, k) => { if (Array.isArray(v)) return v; return new Array(k).fill(NaN); },
  Step: (a, b, by) => { const s = Math.abs(by) || 1; return isNa(a) || isNa(b) ? 1 : a <= b ? s : -s; },
  Entries: (v) => { if (Array.isArray(v)) return v.entries(); if (v instanceof Map) return v.entries(); throw new Error('for … in needs an array or a map, but got na'); },
  Field: (o, k) => { if (isNa(o) || typeof o !== 'object') throw new Error(`Can't read ".${k}": the object is na`); if (!Object.hasOwn(o, `_${k}`)) throw new Error(`This object has no field called "${k}"`); return o[`_${k}`]; },
  SetField: (o, k, v) => { if (isNa(o) || typeof o !== 'object') throw new Error(`Can't set ".${k.slice(1)}": the object is na`); if (!Object.hasOwn(o, k)) throw new Error(`This object has no field called "${k.slice(1)}"`); o[k] = v; },
};

const MARKER_SHAPES = { triangleup: 'up', arrowup: 'up', labelup: 'up', triangledown: 'down', arrowdown: 'down', labeldown: 'down', circle: 'circle', square: 'square', diamond: 'square', flag: 'square', cross: 'circle', xcross: 'circle' };
const SIZES = { tiny: 0.6, small: 1, normal: 1.5, large: 2.2, huge: 3, auto: 1 };
const FONT = { tiny: 8, small: 10, normal: 12, large: 16, huge: 22, auto: 10 };
const tail = (s) => String(s ?? '').split(/[.]/).at(-1);
const PLOT_TYPES = { style_stepline: 'step', style_steplinebr: 'step', style_stepline_diamond: 'step', style_histogram: 'histogram', style_columns: 'histogram', style_circles: 'dots', style_cross: 'dots' };

/** Smallest price step the prices show (the chart doesn't pass one on). */
function guessTick(close) {
  const last = close.slice(-200).filter(Number.isFinite);
  for (let d = 0; d <= 8; d++) if (last.length && last.every((v) => Math.abs(Number(v.toFixed(d)) - v) < Math.abs(v) * 1e-7)) return d < 2 && last[0] < 100000 ? 0.01 : 10 ** -d;
  return last[0] >= 1 ? 0.01 : 0.00001;
}

/** syminfo.type, from the app's symbol names (BINANCE:BTCUSDT, YAHOO:EURUSD=X, YAHOO:^GSPC…). */
function symbolType(symbol) {
  const [source, name] = symbol.includes(':') ? symbol.split(':') : ['YAHOO', symbol];
  if (!['YAHOO', 'VCI'].includes(source) || /-USD[TC]?$/.test(name)) return 'crypto';
  return /=X$/.test(name) ? 'forex' : /^\^/.test(name) ? 'index' : /=F$/.test(name) ? 'futures' : 'stock';
}

/** One instance of a compiled script over one set of bars. `shared` holds what a higher timeframe's instance has in common with the chart's. */
function instance(program, bars, ctx, shared, api) {
  const n = bars.time.length;
  const A = { ...bars };
  A.hl2 = A.high.map((h, k) => (h + A.low[k]) / 2);
  A.hlc3 = A.high.map((h, k) => (h + A.low[k] + A.close[k]) / 3);
  A.ohlc4 = A.high.map((h, k) => (A.open[k] + h + A.low[k] + A.close[k]) / 4);
  A.hlcc4 = A.high.map((h, k) => (h + A.low[k] + 2 * A.close[k]) / 4);
  const symbol = String(ctx.symbol || '');
  const outputs = [], drawn = { line: [], label: [], box: [] }, tables = [];
  const main = !!api;
  const R = {
    i: 0, n, A, line: null, root: { m: [], path: '' }, symbol, ticker: symbol.split(':').at(-1), prefix: symbol.includes(':') ? symbol.split(':')[0] : '',
    mintick: ctx.mintick, offset: ctx.offset, tfSec: ctx.tfSec, tf: tfName(ctx.tfSec), dayStart: ctx.dayStart, now: Date.now(), capital: ctx.capital,
    msAt: (k) => (k >= 0 && k < n ? A.utc[k] * 1000 : NaN),
    timeMs: () => A.utc[R.i] * 1000,
    s: null, // the backtest's view of the position, set on every bar of a strategy
  };
  R.type = symbolType(symbol);
  R.tfMult = Number(/^\d+/.exec(R.tf)?.[0] || 1);
  // Values the chart gives without a function around them
  R.pos = () => {
    const p = R.s?.position;
    return p?.side ? { size: p.side === 'long' ? p.qty : -p.qty, avg: p.avgPrice, profit: p.openProfit } : { size: 0, avg: NaN, profit: 0 };
  };
  R.equity = () => (R.s ? R.s.equity : R.capital);
  R.all = (k) => drawn[k].filter((o) => !o.gone);
  R.timeOf = (tf, session, tz, local) => {
    const own = tf === undefined || tf === '' || tf === R.tf || tfSeconds(tf) <= R.tfSec;
    const t = A.time[R.i];
    if (session !== undefined && session !== '' && !isNa(session) && !inSession(tz === undefined ? t * 1000 : local(R.timeMs(), tz), session)) return NaN;
    if (own) return R.timeMs();
    if (Number.isNaN(tfSeconds(tf))) throw new Error(`"${tf}" isn't a timeframe`);
    // The time the candle of that timeframe opened: its first bar on the chart.
    const b = tfBucket(t, tf, R.dayStart);
    let k = (R.tfOpen ||= {})[tf] ?? 0;
    if (tfBucket(A.time[k], tf, R.dayStart) !== b) { k = R.i; while (k > 0 && tfBucket(A.time[k - 1], tf, R.dayStart) === b) k--; R.tfOpen[tf] = k; }
    return R.msAt(k);
  };

  // --- inputs: read once, on the first bar that reaches them
  R.input = (st, kind, args) => {
    if (st.done) return st.v;
    st.done = true;
    if (!shared.inputs.has(st.key)) shared.inputs.set(st.key, readInput(kind, args(), shared));
    st.v = shared.inputs.get(st.key);
    return st.v;
  };

  // --- plots
  const register = (st, make) => { if (!st.out) { st.out = make(); if (main) outputs.push(st.out); } return st.out; };
  const colors = () => new Array(n).fill(null);
  R.plot = (st, v, title, color, width, style, _t, _h, offset = 0, _j, _e, last, display) => {
    const o = register(st, () => ({ kind: 'plot', values: new Float64Array(n).fill(NaN), colors: colors(), title, width, style: tail(style), offset, last, hidden: display === 'display.none' }));
    o.values[R.i] = isNa(v) ? NaN : Number(v);
    o.colors[R.i] = color === undefined ? COLORS.blue : isNa(color) ? HIDDEN : color;
    return o;
  };
  const marks = (st, on, more) => {
    const o = register(st, () => ({ kind: 'marks', at: [] }));
    if (on) { const at = R.i + Math.trunc(more.offset || 0); if (at >= 0 && at < n) o.at.push({ ...more, i: at }); }
    return o;
  };
  const place = (location) => ({ abovebar: 'above', belowbar: 'below', top: 'above', bottom: 'below' }[tail(location)] || 'inside');
  const shown = (display) => display !== 'display.none';
  R.plotshape = (st, v, _t, style = 'shape.circle', location = 'location.abovebar', color = COLORS.blue, offset, text = '', _tc, _e, size, last, display) => marks(st,
    (tail(location) === 'absolute' ? !isNa(v) : T(v)) && !isNa(color) && shown(display) && (!last || R.i >= n - last),
    { shape: MARKER_SHAPES[tail(style).replace('_', '')] || 'circle', position: place(location), color, text, size: SIZES[tail(size)] ?? 1, offset });
  R.plotchar = (st, v, _t, char = '★', location = 'location.abovebar', color = COLORS.blue, offset, text = '', _tc, _e, _s, last, display) => marks(st,
    (tail(location) === 'absolute' ? !isNa(v) : T(v)) && !isNa(color) && shown(display) && (!last || R.i >= n - last),
    { shape: 'circle', position: place(location), color, text: `${char}${text ? ` ${text}` : ''}`, size: 0, offset });
  R.plotarrow = (st, v, _t, up = COLORS.green, down = COLORS.red, offset) => marks(st, T(v), v > 0 ? { shape: 'up', position: 'below', color: up, text: '', offset } : { shape: 'down', position: 'above', color: down, text: '', offset });
  R.hline = (st, price, _t, color = COLORS.gray, _ls, _lw, _e, display) => register(st, () => ({ kind: 'hline', price, color: isNa(color) ? HIDDEN : color, hidden: !shown(display) }));
  R.fill = (st, a, b, color = 'rgba(41, 98, 255, 0.1)', _t, _e, _s, _g, display) => {
    const o = register(st, () => ({ kind: 'fill', a, b, colors: colors(), hidden: !shown(display) }));
    if (!isNa(color)) o.colors[R.i] = color;
    return o;
  };
  R.bgcolor = (st, color, offset = 0, _e, last, _t, display) => {
    const o = register(st, () => ({ kind: 'bg', colors: colors() })), at = R.i + Math.trunc(offset);
    if (!isNa(color) && at >= 0 && at < n && shown(display) && (!last || R.i >= n - last)) o.colors[at] = color;
    return o;
  };

  // --- drawings: kept as objects the script can change, drawn at the end
  const create = (type, fields) => (st, ...v) => {
    const o = { $draw: type, i: R.i };
    fields.forEach((f, k) => { o[f] = v[k]; });
    drawn[type].push(o);
    // Like on TradingView, the oldest go when there are too many.
    const live = drawn[type];
    if (live.length > 1200) drawn[type] = live.filter((x) => !x.gone).slice(-600);
    return o;
  };
  for (const k of ['line', 'label', 'box']) R[`${k}_new`] = create(k, split(SIGS[`${k}.new`]));
  R.table_new = (st, position, _c, _r, bg) => { const o = { $draw: 'table', position, bg, cells: new Map() }; tables.push(o); return o; };
  const cellKey = (c, r) => `${c},${r}`;
  R.table_cell = (t, c, r, text = '', _w, _h, color, _ha, _va, size, bg) => { if (!isNa(t)) t.cells.set(cellKey(c, r), { c, r, text: toText(text, undefined, R.mintick), color, size, bg }); return NaN; };
  R.table_cell_set_text = (t, c, r, text) => { const x = isNa(t) ? null : t.cells.get(cellKey(c, r)); if (x) x.text = toText(text, undefined, R.mintick); return NaN; };
  R.table_clear = (t, c1 = 0, r1 = 0, c2 = c1, r2 = r1) => { if (!isNa(t)) for (const [k, x] of t.cells) if (x.c >= c1 && x.c <= c2 && x.r >= r1 && x.r <= r2) t.cells.delete(k); return NaN; };
  R.table_delete = (t) => { if (!isNa(t)) t.gone = true; return NaN; };
  R.copy = (o) => {
    if (Array.isArray(o)) return [...o];
    if (o instanceof Map) return new Map(o);
    if (isNa(o)) return NaN;
    const c = { ...o };
    if (c.$draw && drawn[c.$draw]) drawn[c.$draw].push(c);
    return c;
  };
  R.alert = (message) => { if (main && R.i === n - 1) api.notify(`pine-${A.time[R.i]}-${String(message).slice(0, 40)}`, toText(message)); return NaN; };
  R.runtime_error = (message) => { throw new Error(String(message)); };
  for (const k of ['info', 'warning', 'error']) R[`log_${k}`] = (f, ...a) => { if (main) api.log(typeof f === 'string' ? lib['str.format'][1](f, ...a) : toText(f)); return NaN; };

  // --- orders
  const order = (fn) => (st, ...v) => { if (R.s) fn(...v); return NaN; };
  const whenOk = (w) => w === undefined || T(w);
  R.strategy_entry = order((id, dir, qty, limit, stop, _o, _t, comment, _a, _d, when) => {
    if (!isNa(limit) || !isNa(stop)) throw new Error('strategy.entry() with a limit or stop price is not supported yet: only market orders are');
    if (!whenOk(when)) return;
    const side = dir === 'short' || dir === false ? 'short' : 'long';
    if (!R.pos().size) R.side = side;
    R.s[side](id, { qty: isNa(qty) ? undefined : qty, comment: isNa(comment) ? undefined : comment });
  });
  R.strategy_close = order((id, comment, _q, _p, _a, _i, _d, when) => { if (whenOk(when)) R.s.close(id, { comment: isNa(comment) ? undefined : comment }); });
  R.strategy_close_all = order((comment, _a, _i, _d, when) => { if (whenOk(when)) R.s.close(null, { comment: isNa(comment) ? undefined : comment }); });
  R.strategy_exit = order((id, from, qty, pct, profit, limit, loss, stop, trailPrice, trailPoints, trailOffset, ...rest) => {
    if (!whenOk(rest.at(10))) return;
    if ([limit, stop, profit, loss, trailPrice, trailPoints].every(isNa)) { R.s.close(isNa(from) ? null : from); return; }
    if ((!isNa(qty) || (!isNa(pct) && pct < 100))) shared.notes.add('strategy.exit() always closes the whole entry: partial exits (qty, qty_percent) are not supported');
    const key = `${id}|${isNa(from) ? '' : from}`, best = shared.exits.get(key)?.best ?? NaN;
    shared.exits.set(key, { from: isNa(from) || from === '' ? null : from, profit, limit, loss, stop, trailPrice, trailPoints, trailOffset, best, at: R.i });
  });

  // --- request.security: the whole script runs once more on that timeframe's candles
  R.security = ($, k, sym, tf, value, _gaps, lookahead) => {
    const key = `${$.path}/${k}`;
    const same = (x) => isNa(x) || x === '' || String(x).toUpperCase() === symbol.toUpperCase() || String(x).toUpperCase() === R.ticker.toUpperCase();
    if (!same(sym)) throw new Error(`request.security() only works with the chart's own symbol here, not "${sym}"`);
    const want = tf === '' || isNa(tf) ? shared.tf : tfName(tfSeconds(tf));
    if (Number.isNaN(tfSeconds(tf)) && tf !== '' && !isNa(tf)) throw new Error(`"${tf}" isn't a timeframe`);
    if (!main) { // inside the other timeframe's run: note this value if it's for us
      const v = want === R.tf ? value() : NaN;
      if (want === R.tf) { if (!shared.higher.get(want).has(key)) shared.higher.get(want).set(key, new Array(n).fill(NaN)); shared.higher.get(want).get(key)[R.i] = v; }
      return v;
    }
    if (want === R.tf) return value();
    if (tfSeconds(want) < R.tfSec) throw new Error(`request.security() can't read "${want}" candles from a chart with longer ones`);
    if (!shared.higher.has(want)) {
      shared.higher.set(want, new Map());
      runHigher(program, A, want, ctx, shared);
    }
    const { at, last } = shared.maps.get(want), list = shared.higher.get(want).get(key);
    if (!list) return NaN;
    // Without lookahead a bar sees the last finished candle, or its own on that candle's last bar.
    const c = at[R.i] - (lookahead === 'barmerge.lookahead_on' || lookahead === true || last[R.i] || R.i === n - 1 ? 0 : 1);
    return c >= 0 ? list[c] : NaN;
  };

  // The chart has no candles shorter than its own, so scripts get empty lists: the same answer
  // TradingView gives where it has no intrabar data. On the chart's own timeframe it's the bar itself.
  R.lower = (tf, value) => {
    if (tfName(tfSeconds(tf)) === R.tf) return [value()];
    shared.notes.add('request.security_lower_tf() has no data here, so the script gets empty lists. Parts that use lower-timeframe data won\'t match TradingView');
    return [];
  };

  // --- what the generated code calls
  const lib = createLib(R);
  R.L = Object.fromEntries(Object.entries(lib).map(([k, f]) => [k, f[1]]));
  R.ops = { ...ops, Method: (o, m, args) => method(o, m, args) };
  function method(o, m, args) {
    const type = Array.isArray(o) ? 'array' : o instanceof Map ? 'map' : o?.$draw;
    if (!type) { if (m === 'delete' || m.startsWith('set_')) return NaN; if (m.startsWith('get_')) return NaN; throw new Error(`Can't use ".${m}()": the value is na`); }
    if (type === 'array' || type === 'map') {
      const f = lib[`${type}.${m}`];
      if (!f) throw new Error(`An ${type} has no method "${m}"`);
      return f[1](o, ...args);
    }
    if (type === 'table') { const f = R[`table_${m}`]; if (!f) throw new Error(`A table has no method "${m}"`); return f(o, ...args); }
    if (m === 'delete') { o.gone = true; return NaN; }
    if (m.startsWith('get_')) return o[m.slice(4)];
    const fields = SETTERS[type][m];
    if (!fields) throw new Error(`A ${type} has no method "${m}"`);
    fields.forEach((f, k) => { o[f] = args[k]; });
    return NaN;
  }
  R.bar = program.create(R);
  R.outputs = outputs; R.drawn = drawn; R.tables = tables;
  return R;
}

function step(R, i) {
  R.i = i;
  try { R.bar(i); } catch (e) {
    if (e instanceof PineError) throw e;
    throw new PineError(e instanceof RangeError || e instanceof TypeError || e instanceof ReferenceError ? `This line can't be run (${e.message})` : e.message, R.line);
  }
}

function runHigher(program, A, tf, ctx, shared) {
  const n = A.time.length, at = new Int32Array(n), last = new Uint8Array(n);
  const h = { time: [], utc: [], open: [], high: [], low: [], close: [], volume: [] };
  let prev = null;
  for (let i = 0; i < n; i++) {
    const b = tfBucket(A.time[i], tf, ctx.dayStart);
    if (b !== prev) {
      if (i) last[i - 1] = 1;
      prev = b;
      for (const k of Object.keys(h)) h[k].push(A[k][i]);
    } else {
      const j = h.time.length - 1;
      h.high[j] = Math.max(h.high[j], A.high[i]); h.low[j] = Math.min(h.low[j], A.low[i]);
      h.close[j] = A.close[i]; h.volume[j] += A.volume[i];
    }
    at[i] = h.time.length - 1;
  }
  shared.maps.set(tf, { at, last });
  const R = instance(program, h, { ...ctx, tfSec: tfSeconds(tf) }, shared, null);
  for (let i = 0; i < R.n; i++) step(R, i);
}

function readInput(kind, a, shared) {
  const { api } = shared;
  let { defval: def } = a;
  const title = a.title === undefined || a.title === '' ? (a.tooltip ? '' : 'Input') : String(a.title);
  const o = { group: a.group, inline: a.inline, tooltip: a.tooltip };
  if (title === '') o.hideLabel = true;
  const name = title || String(a.tooltip || 'Input').slice(0, 40);
  if (kind === 'input.source') return api.input(name, def, { ...o, options: ['open', 'high', 'low', 'close', 'hl2', 'hlc3', 'ohlc4', 'hlcc4', 'volume'] });
  if (kind === 'input.color' || (kind === 'input' && parseColor(def))) {
    const c = parseColor(def);
    if (!c) return def;
    const plain = hex6(c).toLowerCase(), v = api.input(name, plain, { ...o, type: 'color' });
    if (v.toLowerCase() === plain) return def;
    const x = parseColor(v);
    return c[3] < 1 ? `rgba(${x[0]}, ${x[1]}, ${x[2]}, ${c[3]})` : v; // the setting has no opacity, so the script's is kept
  }
  if (isNa(def)) def = kind === 'input.bool' ? false : ['input.int', 'input.float', 'input.price', 'input.time', 'input'].includes(kind) ? 0 : '';
  if (typeof def === 'number') {
    const int = kind === 'input.int' || kind === 'input.time';
    if (Array.isArray(a.options ?? a.minval)) { // input.int(14, "Length", options = [7, 14, 21])
      const v = api.input(name, String(def), { ...o, options: (a.options ?? a.minval).map(String) });
      return Number(v);
    }
    const v = api.input(name, def, { ...o, min: a.minval, max: a.maxval, step: a.step ?? (int ? 1 : undefined) });
    return int ? Math.round(v) : v;
  }
  if (typeof def === 'boolean') return api.input(name, def, o);
  if (kind === 'input.text_area') return api.input(name, String(def), { ...o, type: 'textarea' });
  return api.input(name, String(def), Array.isArray(a.options) ? { ...o, options: a.options } : o);
}

/**
 * Runs a Pine script. `api`: the functions a JavaScript script gets (script-worker.js); `data`: the bars.
 * Returns { onBar } for a strategy (the backtest calls it on every bar, then finish()), or null when done.
 */
let compiled = null; // the last script: a live chart runs the same one again and again

export function runPine(code, { api, data, ctx, noPlots, exits }) {
  if (compiled?.code !== code) compiled = { code, program: compile(code) };
  const { program } = compiled, d = program.args;
  const n = data.time.length, offset = Number.isFinite(ctx.tzOffset) ? ctx.tzOffset : 0;
  const bars = { time: data.time, open: data.open, high: data.high, low: data.low, close: data.close, volume: data.volume,
    utc: data.time.map((t, i) => (Number.isFinite(data.utc?.[i]) ? data.utc[i] : t - offset)) };
  const tfSec = ctx.tfSec || 86400;
  let dayStart = 86400;
  if (tfSec < 86400) for (const t of data.time) dayStart = Math.min(dayStart, t - Math.floor(t / 86400) * 86400);
  const shared = { api, inputs: new Map(), higher: new Map(), maps: new Map(), notes: new Set(program.notes), exits: new Map(), tf: tfName(tfSec) };
  const capital = ctx.strategy?.initialCapital ?? d.initial_capital ?? 1000000;
  const R = instance(program, bars, { symbol: ctx.symbol, tfSec, offset, dayStart: dayStart === 86400 ? 0 : dayStart, mintick: guessTick(data.close), capital }, shared, api);

  const overlay = d.overlay === true;
  const common = { shortName: d.shorttitle, overlay, precision: Number.isFinite(d.precision) ? d.precision : undefined };
  const title = d.title || d.shorttitle || 'Untitled script';
  const finish = () => {
    if (!noPlots) output(R, api, d, overlay);
    for (const note of shared.notes) api.log(`Note: ${note}`);
  };
  if (program.kind === 'indicator') {
    api.indicator(title, common);
    for (let i = 0; i < n; i++) step(R, i);
    if (shared.inputs.size > 8) api.indicator(title, { ...common, inputsInLegend: false }); // too many to list beside the name
    finish();
    return null;
  }

  const type = { 'strategy.cash': 'cash', 'strategy.percent_of_equity': 'percent' }[d.default_qty_type] || 'qty';
  if (d.commission_type && !/percent/.test(d.commission_type) && d.commission_value) shared.notes.add('Commissions per order or contract are not supported: only a percentage is');
  const last = data.close.at(-1);
  api.strategy(title, {
    ...common, capital: d.initial_capital ?? 1000000, size: { [type]: d.default_qty_value ?? 1 },
    commission: !d.commission_type || /percent/.test(d.commission_type) ? d.commission_value : undefined,
    slippage: d.slippage ? ((d.slippage * R.mintick) / last) * 100 : undefined, pyramiding: Math.max(1, d.pyramiding || 1), fillOn: d.process_orders_on_close === true ? 'close' : undefined,
  });
  const rules = new Map(); // the backtest's exit rules: a stop and a target price per bar
  let wasOpen = false;
  const onBar = (i, s) => {
    R.s = s;
    step(R, i);
    // An exit stays in force until its position closes, like a resting order.
    const p = R.pos();
    if (wasOpen && !p.size) for (const [k, x] of shared.exits) if (x.at < i) shared.exits.delete(k);
    wasOpen = !!p.size;
    for (const [k, x] of shared.exits) {
      let rule = rules.get(k);
      if (!rule) {
        rule = { from: x.from, stopLoss: 0, takeProfit: 0, trailing: 0, stopPrice: new Array(n).fill(NaN), limitPrice: new Array(n).fill(NaN) };
        rules.set(k, rule);
        exits.push(rule);
      }
      // Before the order fills, this bar's close stands in for the entry price.
      const long = p.size ? p.size > 0 : R.side !== 'short', sign = long ? 1 : -1, entry = p.size ? p.avg : data.close[i];
      const tick = (v, dir) => (isNa(v) ? NaN : entry + dir * sign * v * R.mintick);
      const pick = (a, b, fn) => (isNa(a) ? (isNa(b) ? NaN : b) : isNa(b) ? a : fn(a, b));
      const near = long ? Math.max : Math.min, soon = long ? Math.min : Math.max;
      let stop = pick(x.stop, tick(x.loss, -1), near);
      const limit = pick(x.limit, tick(x.profit, 1), soon);
      const start = !isNa(x.trailPrice) ? x.trailPrice : tick(x.trailPoints, 1);
      if (p.size && !isNa(start)) {
        const reach = long ? data.high[i] : data.low[i];
        x.best = isNa(x.best) ? reach : near(x.best, reach);
        if (sign * (x.best - start) >= 0) stop = pick(stop, x.best - sign * (isNa(x.trailOffset) ? 0 : x.trailOffset) * R.mintick, near);
      }
      rule.stopPrice[i] = stop; rule.limitPrice[i] = limit;
    }
  };
  return { onBar, finish };
}

// --- results → the chart -----------------------------------------------------------------------------

function output(R, api, decl, overlay) {
  const { n, A } = R;
  const used = new Set(R.outputs.filter((o) => o.kind === 'fill' && !o.hidden).flatMap((o) => [o.a, o.b]));
  const keys = new Map(); // plot → the name fill() knows it by
  let lo = Infinity, hi = -Infinity;
  for (const o of R.outputs) {
    if (o.kind === 'plot') {
      if (o.hidden && !used.has(o)) continue;
      let { values, colors } = o;
      const off = Math.trunc(o.offset || 0);
      if (off) {
        values = Float64Array.from(values, (_, i) => o.values[i - off] ?? NaN);
        colors = colors.map((_, i) => o.colors[i - off] ?? null);
      }
      if (o.last) for (let i = 0; i < n - o.last; i++) values[i] = NaN;
      if (o.hidden) colors = colors.map(() => HIDDEN);
      if (/br$/.test(o.style)) { // these styles leave gaps open: the piece that would bridge one is hidden
        colors = [...colors];
        for (let i = 0; i + 1 < n; i++) if (Number.isNaN(values[i + 1]) && !Number.isNaN(values[i])) colors[i] = HIDDEN;
      }
      for (const v of values) if (v === v) { if (v < lo) lo = v; if (v > hi) hi = v; } // eslint-disable-line no-self-compare
      const first = colors.find((c) => c && c !== HIDDEN) || colors.find(Boolean) || COLORS.blue;
      const uniform = colors.every((c, i) => c === first || Number.isNaN(values[i]) || c === null);
      const key = api.plot(values, { title: isNa(o.title) || o.title === '' ? undefined : o.title, color: uniform ? first : colors.map((c, i) => (!i || !c || Number.isNaN(values[i]) ? first : c)),
        style: PLOT_TYPES[o.style] || 'line', width: isNa(o.width) ? undefined : o.width, editable: o.hidden ? false : undefined });
      keys.set(o, key);
    } else if (o.kind === 'hline') {
      keys.set(o, o.price);
      if (!o.hidden && !isNa(o.price) && o.color !== HIDDEN) api.hline(o.price, { color: o.color });
      if (!isNa(o.price)) { lo = Math.min(lo, o.price); hi = Math.max(hi, o.price); }
    }
  }
  for (const o of R.outputs) {
    if (o.kind !== 'fill' || o.hidden || !keys.has(o.a) || !keys.has(o.b)) continue;
    const seen = [...new Set(o.colors.filter(Boolean))];
    if (!seen.length) continue;
    const every = seen.length === 1 && o.colors.every((c, i) => c || Number.isNaN(o.a.values?.[i]) || Number.isNaN(o.b.values?.[i]));
    api.fill(keys.get(o.a), keys.get(o.b), { color: seen.at(-1), colors: every ? undefined : o.colors.map((c) => c || HIDDEN) });
  }

  // Markers: the newest 5,000, one call per look.
  const all = R.outputs.filter((o) => o.kind === 'marks').flatMap((o) => o.at);
  const labels = R.drawn.label.filter((l) => !l.gone).slice(-Math.min(500, decl.max_labels_count ?? 50));
  const xAt = (o, x) => {
    if (o.xloc === 'xloc.bar_time') {
      let a = 0, b = n - 1;
      while (a < b) { const m = (a + b + 1) >> 1; if (A.utc[m] * 1000 <= x) a = m; else b = m - 1; }
      return a;
    }
    return Math.round(x);
  };
  const texts = [];
  for (const l of labels) {
    const i = Math.max(0, Math.min(n - 1, xAt(l, l.x)));
    if (isNa(l.x)) continue;
    const text = isNa(l.text) ? '' : String(l.text).replace(/\s*\n\s*/g, ' ').trim();
    const style = tail(l.style ?? 'label.style_label_down').replace('style_', ''), above = l.yloc === 'yloc.abovebar', below = l.yloc === 'yloc.belowbar';
    const clear = (c) => isNa(c) || (parseColor(c)?.[3] ?? 1) < 0.15;
    const color = clear(l.color) || style === 'none' ? l.textcolor : l.color;
    if (!text) { if (!clear(l.color)) all.push({ i, shape: MARKER_SHAPES[style.replace('label_', 'label').replace('_', '')] || 'circle', position: above ? 'above' : below ? 'below' : 'inside', color: l.color ?? COLORS.blue, text: '', size: 0.8 }); continue; }
    const p = above ? A.high[i] : below ? A.low[i] : l.y;
    if (isNa(p)) continue;
    const side = above || /down$|lower/.test(style) ? 'above' : below || /up$|upper/.test(style) ? 'below' : 'right';
    texts.push(() => api.draw.text(i, p, { text, color: isNa(color) ? COLORS.gray : color, fontSize: FONT[tail(l.size)] ?? 12, position: side, align: /label_left|left$/.test(style) ? 'left' : /label_right|right$/.test(style) ? 'right' : 'center' }));
  }
  const looks = new Map();
  for (const m of all.sort((a, b) => a.i - b.i).slice(-5000)) {
    const k = JSON.stringify([m.shape, m.position, m.color, m.text, m.size]);
    if (!looks.has(k)) looks.set(k, { ...m, at: [] });
    looks.get(k).at.push(m.i);
  }
  for (const m of looks.values()) {
    const on = new Uint8Array(n);
    for (const i of m.at) on[i] = 1;
    api.marker(on, { shape: m.shape, position: m.position, color: m.color, text: isNa(m.text) ? '' : String(m.text).replace(/\n/g, ' '), size: m.size });
  }

  // Lines and boxes. One that runs past the last bar is cut there.
  const lines = [], boxes = [];
  const dash = (s) => ({ style_dashed: 'dashed', style_dotted: 'dotted' }[tail(s)] || 'solid');
  for (const l of R.drawn.line.filter((x) => !x.gone).slice(-Math.min(500, decl.max_lines_count ?? 50))) {
    let [x1, y1, x2, y2] = [xAt(l, l.x1), l.y1, xAt(l, l.x2), l.y2];
    if ([x1, y1, x2, y2].some(isNa) || isNa(l.color ?? 1)) continue;
    if (x1 > x2) [x1, y1, x2, y2] = [x2, y2, x1, y1];
    const o = { color: l.color ?? COLORS.blue, width: l.width ?? 1, style: dash(l.style) }, ext = tail(l.extend);
    if (x1 === x2) {
      if (x1 < 0 || x1 >= n) continue;
      lines.push(() => (ext === 'both' ? api.draw.vline(x1, o) : api.draw.line(x1, y1, x1, y2, o)));
      continue;
    }
    const slope = (y2 - y1) / (x2 - x1), y = (x) => y1 + slope * (x - x1);
    const from = ext === 'left' || ext === 'both' ? 0 : Math.max(0, x1), to = ext === 'right' || ext === 'both' ? n - 1 : Math.min(n - 1, x2);
    if (from < to) lines.push(() => api.draw.line(from, y(from), to, y(to), o));
  }
  for (const b of R.drawn.box.filter((x) => !x.gone).slice(-Math.min(500, decl.max_boxes_count ?? 50))) {
    const ext = tail(b.extend), left = xAt(b, b.left), right = xAt(b, b.right);
    if ([left, right, b.top, b.bottom].some(isNa)) continue;
    const from = ext === 'left' || ext === 'both' ? 0 : Math.max(0, Math.min(left, right)), to = ext === 'right' || ext === 'both' ? n - 1 : Math.min(n - 1, Math.max(left, right));
    if (from > to) continue;
    const bg = isNa(b.bgcolor ?? 1) ? null : parseColor(b.bgcolor ?? COLORS.blue);
    const edge = isNa(b.border_color ?? 1) || b.border_width === 0 ? null : parseColor(b.border_color ?? COLORS.blue);
    const c = bg && bg[3] > 0 ? bg : edge;
    if (!c) continue;
    boxes.push(() => api.draw.box(from, b.top, to, b.bottom, { color: hex6(c), opacity: c === bg ? c[3] * 100 : 0, borderWidth: edge && edge[3] > 0 ? b.border_width ?? 1 : 0 }));
    if (!isNa(b.text) && b.text !== '') texts.push(() => api.draw.text(Math.round((from + to) / 2), (b.top + b.bottom) / 2, { text: String(b.text).replace(/\s*\n\s*/g, ' '), color: isNa(b.text_color) ? COLORS.gray : b.text_color, fontSize: FONT[tail(b.text_size)] ?? 10, align: 'center' }));
  }

  // bgcolor(): one tall box per stretch of the same color, behind everything else.
  if (overlay) { lo = Infinity; hi = -Infinity; for (let i = 0; i < n; i++) { lo = Math.min(lo, A.low[i]); hi = Math.max(hi, A.high[i]); } }
  const [bottom, topPrice] = !Number.isFinite(lo) ? [0, 1] : overlay && lo > 0 ? [lo / 4, hi * 4] : [lo - 5 * (hi - lo || 1), hi + 5 * (hi - lo || 1)];
  const stripes = [];
  for (const o of R.outputs) {
    if (o.kind !== 'bg') continue;
    for (let i = 0; i < n; i++) {
      const c = o.colors[i];
      if (!c) continue;
      const from = i;
      while (i + 1 < n && o.colors[i + 1] === c) i++;
      const v = parseColor(c);
      if (v && v[3] > 0) stripes.push([from, i, v]);
    }
  }
  const table = R.tables.filter((t) => !t.gone && t.cells.size).at(-1);
  let room = 512 - (table ? 1 : 0);
  const take = (list) => { const x = list.slice(-Math.max(0, room)); room -= x.length; return x; };
  const [t, l, b] = [take(texts), take(lines), take(boxes)];
  for (const [from, to, v] of room > 0 ? stripes.sort((x, y) => x[0] - y[0]).slice(-room) : []) api.draw.box(from, topPrice, to, bottom, { color: hex6(v), opacity: v[3] * 100, borderWidth: 0 });
  for (const f of [...b, ...l, ...t]) f();
  if (table) {
    const cells = [...table.cells.values()], rows = Math.min(DRAW_LIMITS.pineRows, Math.max(...cells.map((c) => c.r)) + 1), cols = Math.min(DRAW_LIMITS.columns, Math.max(...cells.map((c) => c.c)) + 1);
    const make = () => Array.from({ length: rows }, () => new Array(cols).fill(''));
    const grid = make(), colors = make(), fills = make();
    for (const c of cells) {
      if (c.r >= rows || c.c >= cols) continue;
      grid[c.r][c.c] = c.text.replace(/\s*\n\s*/g, ' ');
      if (!isNa(c.color)) colors[c.r][c.c] = c.color;
      if (!isNa(c.bg)) fills[c.r][c.c] = c.bg;
    }
    const at = tail(table.position);
    api.draw.table(grid, { position: `${/bottom/.test(at) ? 'bottom' : 'top'}${/left/.test(at) ? 'Left' : 'Right'}`, colors, fills, fit: true,
      background: isNa(table.bg) ? undefined : table.bg, fontSize: Math.max(...cells.map((c) => FONT[tail(c.size)] ?? 12)) });
  }
}
