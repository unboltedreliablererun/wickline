// Pine Script (v5 / v6) parser: source text → syntax tree. Written for this app; no TradingView code.
// pine-compiler.js turns the tree into a function that runs once per bar.

export class PineError extends Error {
  constructor(message, line = null) { super(message); this.name = 'PineError'; this.line = line; }
}

const VERSION_RE = /^[ \t]*\/\/[ \t]*@version[ \t]*=[ \t]*(\d+)/m;
/** A script is Pine Script when it has a `//@version=N` line, like every Pine script on TradingView. */
export const isPine = (code) => VERSION_RE.test(String(code ?? ''));
export const pineVersion = (code) => Number(VERSION_RE.exec(String(code ?? ''))?.[1]) || null;

export const PINE_KEYWORDS = new Set(['if', 'else', 'for', 'to', 'by', 'in', 'while', 'switch', 'break', 'continue', 'and', 'or', 'not',
  'true', 'false', 'var', 'varip', 'import', 'export', 'method', 'type', 'enum']);
const OPS = ['=>', ':=', '+=', '-=', '*=', '/=', '%=', '==', '!=', '<=', '>=', '+', '-', '*', '/', '%', '<', '>', '=', '?', ':', ',', '.', '(', ')', '[', ']'];
// A line ending in one of these, or starting with one of LEADING, goes on with the previous line.
const TRAILING = new Set([':=', '+=', '-=', '*=', '/=', '%=', '==', '!=', '<=', '>=', '+', '-', '*', '/', '%', '<', '>', '=', '?', ':', ',', '.', 'and', 'or', 'not']);
const LEADING = new Set(['==', '!=', '<=', '>=', '+', '*', '/', '%', '<', '>', '?', ':', '.', 'and', 'or']);
const OPENERS = new Set(['if', 'else', 'for', 'while', 'switch', 'type', 'enum']);

function lexLine(text, line, out) {
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && text[i + 1] === '/') break;
    if (c === '"' || c === "'") {
      let s = '', j = i + 1;
      for (; j < text.length && text[j] !== c; j++) {
        if (text[j] === '\\' && j + 1 < text.length) { j++; s += text[j] === 'n' ? '\n' : text[j] === 't' ? '\t' : text[j]; } else s += text[j];
      }
      if (j >= text.length) throw new PineError('This text is missing its closing quote', line);
      out.push({ t: 'str', v: s, line });
      i = j + 1;
      continue;
    }
    const rest = text.slice(i);
    let m;
    if ((m = /^(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?/.exec(rest))) {
      out.push({ t: 'num', v: Number(m[0]), int: /^\d+$/.test(m[0]), line });
    } else if ((m = /^#[0-9a-fA-F]+/.exec(rest))) {
      if (m[0].length !== 7 && m[0].length !== 9) throw new PineError(`"${m[0]}" isn't a color: use #RRGGBB or #RRGGBBAA`, line);
      out.push({ t: 'color', v: m[0], line });
    } else if ((m = /^[A-Za-z_]\w*/.exec(rest))) {
      out.push({ t: PINE_KEYWORDS.has(m[0]) ? 'kw' : 'id', v: m[0], line });
    } else {
      const op = OPS.find((o) => rest.startsWith(o));
      if (!op) throw new PineError(`Unexpected character "${c}"`, line);
      m = [op];
      out.push({ t: 'op', v: op, line });
    }
    i += m[0].length;
  }
}

function tokenize(src) {
  const tokens = [];
  const stack = [0];
  let depth = 0, start = -1; // start: where the current logical line begins in `tokens`
  const opensBlock = () => {
    if (start < 0) return false;
    const l = tokens.slice(start);
    if (l.at(-1)?.v === '=>' && l.at(-1).t === 'op') return true;
    return l.some((k, n) => k.t === 'kw' && OPENERS.has(k.v) && (n === 0 || l[n - 1].v === '=' || l[n - 1].v === ':=' || l[n - 1].v === '=>' || l[n - 1].v === 'export' || l[n - 1].v === 'else'));
  };
  src.split(/\r\n|\r|\n/).forEach((raw, k) => {
    const line = k + 1;
    const toks = [];
    lexLine(raw, line, toks);
    if (!toks.length) return;
    let indent = 0;
    for (const c of raw) { if (c === ' ') indent++; else if (c === '\t') indent += 4; else break; }
    if (depth === 0) {
      const last = tokens.at(-1), first = toks[0];
      const wraps = start >= 0 && ((last.t !== 'str' && TRAILING.has(last.v)) || (first.t !== 'str' && LEADING.has(first.v))
        || (indent > stack.at(-1) && !opensBlock()));
      if (!wraps) {
        if (start >= 0) tokens.push({ t: 'nl', v: 'end of line', line: last.line });
        if (indent > stack.at(-1)) {
          if (start < 0) throw new PineError('This line is indented, but nothing above it opens a block', line);
          stack.push(indent);
          tokens.push({ t: 'in', v: 'indent', line });
        }
        while (indent < stack.at(-1)) { stack.pop(); tokens.push({ t: 'de', v: 'end of block', line }); }
        if (indent !== stack.at(-1)) throw new PineError("This line's indentation doesn't match the block above it", line);
        start = tokens.length;
      }
    }
    for (const x of toks) {
      if (x.t === 'op' && (x.v === '(' || x.v === '[')) depth++;
      if (x.t === 'op' && (x.v === ')' || x.v === ']')) { if (--depth < 0) throw new PineError(`Unexpected "${x.v}"`, line); }
      tokens.push(x);
    }
  });
  const line = tokens.at(-1)?.line || 1;
  if (depth > 0) throw new PineError('A bracket is never closed', line);
  if (start >= 0) tokens.push({ t: 'nl', v: 'end of line', line });
  while (stack.length > 1) { stack.pop(); tokens.push({ t: 'de', v: 'end of block', line }); }
  tokens.push({ t: 'eof', v: 'end of script', line });
  return tokens;
}

const QUALIFIERS = new Set(['const', 'simple', 'series', 'input']);
const ASSIGN = new Set([':=', '+=', '-=', '*=', '/=', '%=']);
const LEVELS = [['or'], ['and'], ['==', '!='], ['>', '<', '>=', '<='], ['+', '-'], ['*', '/', '%']];

/** Returns { version, body: [statement] }. Every node has `k` (its kind) and `line`. */
export function parsePine(src) {
  const T = tokenize(src);
  let p = 0;
  const peek = (o = 0) => T[Math.min(p + o, T.length - 1)];
  const is = (v, o = 0) => { const x = peek(o); return (x.t === 'op' || x.t === 'kw') && x.v === v; };
  const fail = (msg, tok = peek()) => { throw new PineError(msg, tok.line); };
  const eat = (v) => (is(v) ? T[p++] : null);
  const expect = (v) => eat(v) || fail(`Expected "${v}" but found "${peek().v}"`);
  const ident = (what = 'a name') => (peek().t === 'id' || (peek().t === 'kw' && ['type', 'method', 'to', 'by', 'in'].includes(peek().v)) ? T[p++].v : fail(`Expected ${what} but found "${peek().v}"`));

  /** Skips a type at offset o ("series float", "array<int>", "float[]", "chart.point"); returns the offset after it, or -1. */
  function skipType(o) {
    while (peek(o).t === 'id' && QUALIFIERS.has(peek(o).v) && (peek(o + 1).t === 'id')) o++;
    if (peek(o).t !== 'id') return -1;
    o++;
    while (is('.', o) && peek(o + 1).t === 'id') o += 2;
    if (is('<', o)) {
      let d = 0;
      do {
        if (is('<', o)) d++; else if (is('>', o)) d--;
        else if (peek(o).t !== 'id' && !is(',', o) && !is('.', o)) return -1;
        o++;
      } while (d > 0);
    }
    if (is('[', o) && is(']', o + 1)) o += 2;
    return o;
  }
  /** Skips a leading type when a name and one of `after` follow it. Returns the type's first word, or null. */
  function optType(after) {
    const o = skipType(0);
    if (o < 0 || peek(o).t !== 'id' || !after.some((v) => is(v, o + 1)) ) return null;
    const words = T.slice(p, p + o).filter((x) => x.t === 'id' && !QUALIFIERS.has(x.v));
    p += o;
    return words[0]?.v || null;
  }

  function block() {
    if (peek().t !== 'nl') return statementLine();
    p++;
    if (peek().t !== 'in') fail('Expected an indented block here');
    p++;
    const body = [];
    while (peek().t !== 'de') body.push(...statementLine());
    p++;
    return body;
  }

  function statementLine() {
    const list = [statement()];
    while (eat(',')) list.push(statement());
    if (peek().t === 'nl') p++;
    else if (!['de', 'eof'].includes(peek().t) && !list.at(-1).block) fail(`Unexpected "${peek().v}"`);
    return list;
  }

  function structure() {
    const { line } = peek();
    if (eat('if')) {
      const node = { k: 'if', line, block: true, cond: expr(), then: null, else: null };
      node.then = block();
      if (is('else')) { p++; node.else = is('if') ? [structure()] : block(); }
      return node;
    }
    if (eat('while')) { const cond = expr(); return { k: 'while', line, block: true, cond, body: block() }; }
    if (eat('for')) {
      if (eat('[')) {
        const a = ident(); expect(','); const b = ident(); expect(']'); expect('in');
        const list = expr();
        return { k: 'forin', line, block: true, index: a, name: b, list, body: block() };
      }
      optType(['=', 'in']);
      const name = ident();
      if (eat('in')) { const list = expr(); return { k: 'forin', line, block: true, index: null, name, list, body: block() }; }
      expect('=');
      const from = expr(); expect('to'); const to = expr();
      const by = eat('by') ? expr() : null;
      return { k: 'for', line, block: true, name, from, to, by, body: block() };
    }
    if (eat('switch')) {
      const subject = peek().t === 'nl' ? null : expr();
      if (peek().t !== 'nl') fail(`Unexpected "${peek().v}"`);
      p++;
      if (peek().t !== 'in') fail('switch needs its cases on indented lines below it');
      p++;
      const cases = [];
      while (peek().t !== 'de') {
        const cond = is('=>') ? null : expr();
        expect('=>');
        cases.push({ cond, body: block() });
      }
      p++;
      return { k: 'switch', line, block: true, subject, cases };
    }
    return null;
  }

  const value = () => structure() || expr();

  function isFunctionDef(o) {
    if (peek(o).t !== 'id' || !is('(', o + 1)) return false;
    let d = 0;
    for (let j = o + 1; ; j++) {
      const x = peek(j);
      if (x.t === 'eof' || x.t === 'nl') return false;
      if (is('(', j) || is('[', j)) d++;
      if ((is(')', j) || is(']', j)) && --d === 0) return is('=>', j + 1);
    }
  }

  function functionDef(line, method) {
    const name = ident();
    expect('(');
    const params = [];
    while (!is(')')) {
      const type = optType([',', ')', '=']);
      const pname = ident('a parameter name');
      params.push({ name: pname, type, def: eat('=') ? expr() : null });
      if (!eat(',')) break;
    }
    expect(')'); expect('=>');
    const s = peek().t === 'nl' ? null : structure();
    const body = s ? [s] : block();
    return { k: 'func', line, block: true, name, params, body, method };
  }

  function statement() {
    const tok = peek(), { line } = tok;
    if (is('import')) fail("import isn't supported: paste the library's functions into the script instead");
    eat('export');
    if (is('type') && peek(1).t === 'id') {
      p++;
      const name = ident();
      if (peek().t !== 'nl' || peek(1).t !== 'in') fail('A type needs its fields on indented lines below it');
      p += 2;
      const fields = [];
      while (peek().t !== 'de') {
        eat('varip');
        optType(['=']) ?? (skipType(0) > 0 && (p += skipType(0)));
        fields.push({ name: ident('a field name'), def: eat('=') ? expr() : null });
        if (peek().t === 'nl') p++; else fail(`Unexpected "${peek().v}"`);
      }
      p++;
      return { k: 'type', line, block: true, name, fields };
    }
    if (is('enum') && peek(1).t === 'id') {
      p++;
      const name = ident();
      if (peek().t !== 'nl' || peek(1).t !== 'in') fail('An enum needs its values on indented lines below it');
      p += 2;
      const fields = [];
      while (peek().t !== 'de') {
        const f = ident();
        fields.push({ name: f, title: eat('=') ? T[p++].v : f });
        if (peek().t === 'nl') p++; else fail(`Unexpected "${peek().v}"`);
      }
      p++;
      return { k: 'enum', line, block: true, name, fields };
    }
    if (is('method') && isFunctionDef(1)) { p++; return functionDef(line, true); }
    if (isFunctionDef(0)) return functionDef(line, false);
    const s = structure();
    if (s) return s;
    if (eat('break')) return { k: 'break', line };
    if (eat('continue')) return { k: 'continue', line };
    if (eat('var') || eat('varip')) {
      optType(['=']);
      const name = ident();
      expect('=');
      const v = value();
      return { k: 'decl', line, name, persist: true, value: v, block: v.block };
    }
    if (is('[')) {
      // [a, b] = f() declares; a plain [a, b] is a function's result
      let j = 1;
      while (!is(']', j) && peek(j).t !== 'nl' && peek(j).t !== 'eof') j++;
      if (is('=', j + 1)) {
        p++;
        const names = [];
        do names.push(ident()); while (eat(','));
        expect(']'); expect('=');
        const v = value();
        return { k: 'tuple', line, names, value: v, block: v.block };
      }
    }
    const typed = optType(['=']);
    if (typed) {
      const name = ident(); expect('=');
      const v = value();
      return { k: 'decl', line, name, value: v, block: v.block };
    }
    const e = expr();
    if (eat('=')) {
      if (e.k !== 'id') fail('Only a name can go before "="', tok);
      const v = value();
      return { k: 'decl', line, name: e.name, value: v, block: v.block };
    }
    if (peek().t === 'op' && ASSIGN.has(peek().v)) {
      const op = T[p++].v;
      if (e.k !== 'id' && e.k !== 'member') fail(`Only a variable or a field can go before "${op}"`, tok);
      const v = value();
      return { k: 'assign', line, target: e, op, value: v, block: v.block };
    }
    return { k: 'expr', line, value: e };
  }

  function expr() {
    const { line } = peek();
    const cond = binary(0);
    if (!eat('?')) return cond;
    const a = expr();
    expect(':');
    return { k: 'cond', line, cond, a, b: expr() };
  }
  function binary(level) {
    if (level === LEVELS.length) return unary();
    let a = binary(level + 1);
    for (;;) {
      const op = LEVELS[level].find((o) => is(o));
      if (!op) return a;
      const { line } = T[p++];
      a = { k: 'bin', line, op, a, b: binary(level + 1) };
    }
  }
  function unary() {
    const { line } = peek();
    for (const op of ['not', '-', '+']) if (eat(op)) return { k: 'un', line, op, a: unary() };
    return postfix(primary());
  }
  function args() {
    const list = [];
    while (!is(')')) {
      const { line } = peek();
      let name = null;
      if ((peek().t === 'id' || peek().t === 'kw') && is('=', 1)) { name = peek().v; p += 2; }
      list.push({ name, value: expr(), line });
      if (!eat(',')) break;
    }
    expect(')');
    return list;
  }
  function postfix(e) {
    for (;;) {
      const { line } = peek();
      if (eat('(')) e = { k: 'call', line, fn: e, args: args() };
      else if (eat('[')) { const n = expr(); expect(']'); e = { k: 'hist', line, a: e, n }; }
      else if (eat('.')) {
        const tok = peek();
        if (tok.t !== 'id' && tok.t !== 'kw') fail(`Expected a name after "." but found "${tok.v}"`);
        p++;
        e = { k: 'member', line, a: e, name: tok.v };
        // array.new<float>(…), map.new<string, float>()
        if (tok.v === 'new' && is('<')) {
          const o = skipGeneric();
          if (o > 0) p += o;
        }
      } else return e;
    }
  }
  function skipGeneric() {
    let o = 0, d = 0;
    do {
      if (is('<', o)) d++; else if (is('>', o)) d--;
      else if (peek(o).t !== 'id' && !is(',', o) && !is('.', o) && !is('[', o) && !is(']', o)) return -1;
      o++;
    } while (d > 0);
    return is('(', o) ? o : -1;
  }
  function primary() {
    const tok = peek(), { line } = tok;
    if (tok.t === 'num') { p++; return { k: 'num', line, v: tok.v, int: tok.int }; }
    if (tok.t === 'str') { p++; return { k: 'str', line, v: tok.v }; }
    if (tok.t === 'color') { p++; return { k: 'color', line, v: tok.v }; }
    if (tok.t === 'id') { p++; return { k: 'id', line, name: tok.v }; }
    if (tok.t === 'kw' && (tok.v === 'true' || tok.v === 'false')) { p++; return { k: 'bool', line, v: tok.v === 'true' }; }
    if (tok.t === 'kw' && ['type', 'method', 'to', 'by', 'in'].includes(tok.v)) { p++; return { k: 'id', line, name: tok.v }; }
    if (eat('(')) { const e = expr(); expect(')'); return { k: 'paren', line, a: e }; }
    if (eat('[')) {
      const items = [];
      while (!is(']')) { items.push(expr()); if (!eat(',')) break; }
      expect(']');
      return { k: 'list', line, items };
    }
    return fail(tok.t === 'nl' || tok.t === 'eof' ? 'This line ends too early' : `Unexpected "${tok.v}"`);
  }

  const body = [];
  while (peek().t !== 'eof') {
    if (peek().t === 'nl') { p++; continue; }
    body.push(...statementLine());
  }
  return { version: pineVersion(src), body };
}
