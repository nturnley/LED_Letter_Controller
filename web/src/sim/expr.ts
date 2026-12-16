/**
 * A tiny, safe expression language for user-defined LED patterns, so a pattern can be added or
 * changed at runtime (even sent by Claude through the bridge) without redeploying or evaluating
 * arbitrary JavaScript. Only numbers, the variables and functions listed here, and arithmetic.
 */
export const MAX_EXPR_LENGTH = 1500;
export const MAX_NODES = 600;

export const BUILTIN_VARS = ['i', 'n', 't', 'x', 'y', 'nx', 'ny', 'u', 'owner', 'owners', 'outer', 'ring', 'ringN', 'pi', 'speed', 'master', 'index', 'count', 'every', 'trail'] as const;

type Node =
  | { k: 'num'; v: number }
  | { k: 'var'; name: string }
  | { k: 'un'; op: '-' | '!'; a: Node }
  | { k: 'bin'; op: string; a: Node; b: Node }
  | { k: 'cond'; c: Node; a: Node; b: Node }
  | { k: 'call'; name: string; args: Node[] };

export class ExprError extends Error {
  constructor(message: string, readonly at: number) {
    super(`${message} (at character ${at})`);
  }
}

// ----------------------------------------------------------------------------- tokenizer
interface Tok {
  t: 'num' | 'id' | 'op' | 'end';
  s: string;
  at: number;
}

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(c)) {
      const m = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i));
      if (!m) throw new ExprError('Bad number', i);
      out.push({ t: 'num', s: m[0], at: i });
      i += m[0].length;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))!;
      out.push({ t: 'id', s: m[0], at: i });
      i += m[0].length;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (['==', '!=', '<=', '>=', '&&', '||'].includes(two)) {
      out.push({ t: 'op', s: two, at: i });
      i += 2;
      continue;
    }
    if ('+-*/%^<>!?:(),'.includes(c)) {
      out.push({ t: 'op', s: c, at: i });
      i++;
      continue;
    }
    throw new ExprError(`Unexpected character "${c}"`, i);
  }
  out.push({ t: 'end', s: '', at: src.length });
  return out;
}

// ----------------------------------------------------------------------------- parser
const BIN_PREC: Record<string, number> = { '||': 1, '&&': 2, '==': 3, '!=': 3, '<': 4, '<=': 4, '>': 4, '>=': 4, '+': 5, '-': 5, '*': 6, '/': 6, '%': 6, '^': 8 };

class Parser {
  private p = 0;
  nodes = 0;
  constructor(private toks: Tok[]) {}

  private peek(): Tok {
    return this.toks[this.p]!;
  }
  private next(): Tok {
    return this.toks[this.p++]!;
  }
  private node<T extends Node>(n: T): T {
    if (++this.nodes > MAX_NODES) throw new ExprError('Expression is too complicated', this.peek().at);
    return n;
  }
  private expect(s: string): void {
    const t = this.next();
    if (t.s !== s) throw new ExprError(`Expected "${s}"`, t.at);
  }

  parse(): Node {
    const e = this.ternary();
    if (this.peek().t !== 'end') throw new ExprError(`Unexpected "${this.peek().s}"`, this.peek().at);
    return e;
  }

  private ternary(): Node {
    const c = this.binary(1);
    if (this.peek().s === '?') {
      this.next();
      const a = this.ternary();
      this.expect(':');
      const b = this.ternary();
      return this.node({ k: 'cond', c, a, b });
    }
    return c;
  }

  private binary(minPrec: number): Node {
    let left = this.unary();
    for (;;) {
      const t = this.peek();
      const prec = t.t === 'op' ? BIN_PREC[t.s] : undefined;
      if (prec === undefined || prec < minPrec) return left;
      this.next();
      // ^ is right-associative; everything else left-associative
      const right = this.binary(t.s === '^' ? prec : prec + 1);
      left = this.node({ k: 'bin', op: t.s, a: left, b: right });
    }
  }

  private unary(): Node {
    const t = this.peek();
    if (t.t === 'op' && (t.s === '-' || t.s === '!')) {
      this.next();
      return this.node({ k: 'un', op: t.s, a: this.unary() });
    }
    return this.primary();
  }

  private primary(): Node {
    const t = this.next();
    if (t.t === 'num') return this.node({ k: 'num', v: Number(t.s) });
    if (t.t === 'id') {
      if (this.peek().s === '(') {
        this.next();
        const args: Node[] = [];
        if (this.peek().s !== ')') {
          for (;;) {
            args.push(this.ternary());
            if (this.peek().s === ',') this.next();
            else break;
          }
        }
        this.expect(')');
        return this.node({ k: 'call', name: t.s, args });
      }
      return this.node({ k: 'var', name: t.s });
    }
    if (t.s === '(') {
      const e = this.ternary();
      this.expect(')');
      return e;
    }
    throw new ExprError(t.t === 'end' ? 'Unexpected end of expression' : `Unexpected "${t.s}"`, t.at);
  }
}

// ----------------------------------------------------------------------------- functions
const frac = (x: number) => x - Math.floor(x);
export function hash01(i: number, salt: number): number {
  let x = (Math.imul(Math.floor(i) + 1, 0x9e3779b1) ^ Math.imul(Math.floor(salt) + 7, 0x85ebca6b)) >>> 0;
  x = Math.imul(x ^ (x >>> 15), 0x2c1b3c6d) >>> 0;
  x = Math.imul(x ^ (x >>> 12), 0x297a2d39) >>> 0;
  return ((x ^ (x >>> 15)) >>> 0) / 4294967296;
}

const FUNCS: Record<string, { arity: number | [number, number]; fn: (...a: number[]) => number }> = {
  sin: { arity: 1, fn: Math.sin },
  cos: { arity: 1, fn: Math.cos },
  tan: { arity: 1, fn: Math.tan },
  abs: { arity: 1, fn: Math.abs },
  floor: { arity: 1, fn: Math.floor },
  ceil: { arity: 1, fn: Math.ceil },
  round: { arity: 1, fn: Math.round },
  sqrt: { arity: 1, fn: (a) => Math.sqrt(Math.max(a, 0)) },
  exp: { arity: 1, fn: (a) => Math.exp(Math.min(a, 50)) },
  log: { arity: 1, fn: (a) => Math.log(Math.max(a, 1e-12)) },
  sign: { arity: 1, fn: Math.sign },
  frac: { arity: 1, fn: frac },
  pow: { arity: 2, fn: (a, b) => Math.pow(a, Math.max(-20, Math.min(20, b))) },
  min: { arity: 2, fn: Math.min },
  max: { arity: 2, fn: Math.max },
  mod: { arity: 2, fn: (a, b) => (b === 0 ? 0 : ((a % b) + b) % b) },
  clamp: { arity: 3, fn: (a, lo, hi) => Math.min(Math.max(a, lo), hi) },
  mix: { arity: 3, fn: (a, b, m) => a + (b - a) * m },
  step: { arity: 2, fn: (edge, x) => (x >= edge ? 1 : 0) },
  smooth: { arity: 3, fn: (a, b, x) => { const m = Math.min(Math.max((x - a) / (b - a || 1e-9), 0), 1); return m * m * (3 - 2 * m); } },
  tri: { arity: 1, fn: (x) => 1 - Math.abs(2 * frac(x) - 1) },
  hash: { arity: [1, 2], fn: (i, salt = 0) => hash01(i, salt) },
  pulse: { arity: 2, fn: (x, w) => Math.max(0, 1 - Math.abs(x) / (w || 1e-9)) },
  if: { arity: 3, fn: (c, a, b) => (c ? a : b) },
};

// ----------------------------------------------------------------------------- compile
export type Evaluator = (vars: Float64Array) => number;

export interface Compiled {
  eval: Evaluator;
  /** Identifiers the expression reads. */
  uses: string[];
}

function emit(node: Node, slot: (name: string) => number): Evaluator {
  switch (node.k) {
    case 'num': {
      const v = node.v;
      return () => v;
    }
    case 'var': {
      const s = slot(node.name);
      return (v) => v[s]!;
    }
    case 'un': {
      const a = emit(node.a, slot);
      return node.op === '-' ? (v) => -a(v) : (v) => (a(v) ? 0 : 1);
    }
    case 'cond': {
      const c = emit(node.c, slot);
      const a = emit(node.a, slot);
      const b = emit(node.b, slot);
      return (v) => (c(v) ? a(v) : b(v));
    }
    case 'bin': {
      const a = emit(node.a, slot);
      const b = emit(node.b, slot);
      switch (node.op) {
        case '+': return (v) => a(v) + b(v);
        case '-': return (v) => a(v) - b(v);
        case '*': return (v) => a(v) * b(v);
        case '/': return (v) => { const d = b(v); return d === 0 ? 0 : a(v) / d; };
        case '%': return (v) => { const d = b(v); return d === 0 ? 0 : ((a(v) % d) + d) % d; };
        case '^': return (v) => Math.pow(a(v), Math.max(-20, Math.min(20, b(v))));
        case '<': return (v) => (a(v) < b(v) ? 1 : 0);
        case '<=': return (v) => (a(v) <= b(v) ? 1 : 0);
        case '>': return (v) => (a(v) > b(v) ? 1 : 0);
        case '>=': return (v) => (a(v) >= b(v) ? 1 : 0);
        case '==': return (v) => (a(v) === b(v) ? 1 : 0);
        case '!=': return (v) => (a(v) !== b(v) ? 1 : 0);
        case '&&': return (v) => (a(v) && b(v) ? 1 : 0);
        case '||': return (v) => (a(v) || b(v) ? 1 : 0);
        default: throw new ExprError(`Unknown operator ${node.op}`, 0);
      }
    }
    case 'call': {
      const f = Object.prototype.hasOwnProperty.call(FUNCS, node.name) ? FUNCS[node.name] : undefined;
      if (!f) throw new ExprError(`Unknown function "${node.name}"`, 0);
      const [lo, hi] = Array.isArray(f.arity) ? f.arity : [f.arity, f.arity];
      if (node.args.length < lo || node.args.length > hi) throw new ExprError(`${node.name}() takes ${lo === hi ? lo : `${lo}-${hi}`} argument(s), got ${node.args.length}`, 0);
      const args = node.args.map((x) => emit(x, slot));
      const fn = f.fn;
      if (args.length === 1) return (v) => fn(args[0]!(v));
      if (args.length === 2) return (v) => fn(args[0]!(v), args[1]!(v));
      return (v) => fn(...args.map((g) => g(v)));
    }
  }
}

/** Parse and compile one expression. `names` maps every allowed identifier to a slot index. */
export function compileExpr(src: string, names: ReadonlyMap<string, number>): Compiled {
  if (typeof src !== 'string' || !src.trim()) throw new ExprError('Empty expression', 0);
  if (src.length > MAX_EXPR_LENGTH) throw new ExprError(`Expression is longer than ${MAX_EXPR_LENGTH} characters`, MAX_EXPR_LENGTH);
  const ast = new Parser(tokenize(src)).parse();
  const uses = new Set<string>();
  const fn = emit(ast, (name) => {
    const s = Object.prototype.hasOwnProperty.call(names, name) ? undefined : names.get(name);
    if (s === undefined) throw new ExprError(`Unknown name "${name}"`, 0);
    uses.add(name);
    return s;
  });
  return { eval: fn, uses: [...uses] };
}

// ----------------------------------------------------------------------------- patterns
export interface CustomPatternSpec {
  id: string;
  label: string;
  /** What a working letter should look like. */
  expect?: string;
  /** Named tunables, readable as variables. */
  params?: Record<string, number>;
  /** Named sub-expressions evaluated per LED, in order; later ones can use earlier ones. */
  lets?: [string, string][];
  /** Red, green, blue 0-255 … */
  rgb?: [string, string, string];
  /** … or hue 0-1, saturation 0-1, value 0-1. */
  hsv?: [string, string, string];
}

export interface PatternEnv {
  n: number;
  xs: Float32Array;
  ys: Float32Array;
  owner?: Int32Array;
  outer?: Uint8Array;
}

export interface CompiledPattern {
  spec: CustomPatternSpec;
  render(out: Uint8Array, env: PatternEnv, t: number, builtin: { speed: number; master: number; index: number; count: number; every: number; trail: number }): void;
}

const RESERVED = new Set<string>(BUILTIN_VARS);

function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  const hh = ((h % 1) + 1) % 1 * 6;
  const i = Math.floor(hh);
  const f = hh - i;
  const p = v * (1 - s);
  const q = v * (1 - s * f);
  const tt = v * (1 - s * (1 - f));
  const c = [[v, tt, p], [q, v, p], [p, v, tt], [p, q, v], [tt, p, v], [v, p, q]][i % 6]!;
  return [c[0]! * 255, c[1]! * 255, c[2]! * 255];
}

/** Compile a spec, or throw an ExprError / Error that names what is wrong. */
export function compilePattern(spec: CustomPatternSpec): CompiledPattern {
  if (!spec || typeof spec !== 'object') throw new Error('Pattern must be an object');
  if (!/^[a-z][a-z0-9_-]{0,31}$/.test(spec.id)) throw new Error('Pattern id must be lowercase letters, digits, _ or -, starting with a letter (max 32)');
  if (!spec.rgb && !spec.hsv) throw new Error('Give either rgb or hsv (three expressions)');
  if (spec.rgb && spec.hsv) throw new Error('Give rgb or hsv, not both');
  const colour = spec.rgb ?? spec.hsv!;
  if (!Array.isArray(colour) || colour.length !== 3) throw new Error('rgb/hsv needs exactly three expressions');

  const names = new Map<string, number>();
  for (const v of BUILTIN_VARS) names.set(v, names.size);
  const paramNames = Object.keys(spec.params ?? {});
  for (const name of paramNames) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || RESERVED.has(name) || name in FUNCS) throw new Error(`Bad or reserved parameter name "${name}"`);
    names.set(name, names.size);
  }
  const letSteps: { slot: number; ev: Evaluator }[] = [];
  for (const [name, src] of spec.lets ?? []) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || names.has(name) || name in FUNCS) throw new Error(`Bad, reserved or duplicate name "${name}"`);
    const c = wrap(`let ${name}`, () => compileExpr(src, names));
    names.set(name, names.size);
    letSteps.push({ slot: names.get(name)!, ev: c.eval });
  }
  const channels = colour.map((src, k) => wrap(`${spec.rgb ? 'rgb' : 'hsv'}[${k}]`, () => compileExpr(src, names)).eval);
  const paramSlots = paramNames.map((name) => [names.get(name)!, spec.params![name]!] as const);
  const S = Object.fromEntries(BUILTIN_VARS.map((v) => [v, names.get(v)!])) as Record<(typeof BUILTIN_VARS)[number], number>;
  const vars = new Float64Array(names.size);
  const rings = new WeakMap<object, { ring: Int32Array; count: number; lox: number; hix: number; loy: number; hiy: number }>();

  const geometry = (env: PatternEnv) => {
    let g = rings.get(env.xs);
    if (!g || g.ring.length !== env.n) {
      const ring = new Int32Array(env.n).fill(-1);
      let count = 0;
      let lox = Infinity, hix = -Infinity, loy = Infinity, hiy = -Infinity;
      for (let i = 0; i < env.n; i++) {
        if (!env.outer || env.outer[i]) ring[i] = count++;
        lox = Math.min(lox, env.xs[i]!); hix = Math.max(hix, env.xs[i]!);
        loy = Math.min(loy, env.ys[i]!); hiy = Math.max(hiy, env.ys[i]!);
      }
      g = { ring, count, lox, hix, loy, hiy };
      rings.set(env.xs, g);
    }
    return g;
  };

  return {
    spec,
    render(out, env, t, b) {
      const n = env.n;
      out.fill(0, 0, n * 3);
      if (n === 0) return;
      const g = geometry(env);
      let owners = 1;
      if (env.owner) for (let i = 0; i < n; i++) owners = Math.max(owners, env.owner[i]! + 1);
      vars[S.n] = n; vars[S.t] = t; vars[S.pi] = Math.PI; vars[S.owners] = owners; vars[S.ringN] = g.count;
      vars[S.speed] = b.speed; vars[S.master] = b.master; vars[S.index] = b.index; vars[S.count] = b.count; vars[S.every] = b.every; vars[S.trail] = b.trail;
      for (const [slot, v] of paramSlots) vars[slot] = v;
      const sx = g.hix - g.lox || 1;
      const sy = g.hiy - g.loy || 1;
      for (let i = 0; i < n; i++) {
        vars[S.i] = i; vars[S.x] = env.xs[i]!; vars[S.y] = env.ys[i]!;
        vars[S.nx] = (env.xs[i]! - g.lox) / sx; vars[S.ny] = (env.ys[i]! - g.loy) / sy;
        vars[S.u] = n > 1 ? i / (n - 1) : 0;
        vars[S.owner] = env.owner ? env.owner[i]! : 0;
        vars[S.outer] = !env.outer || env.outer[i] ? 1 : 0;
        vars[S.ring] = g.ring[i]!;
        for (const s of letSteps) vars[s.slot] = s.ev(vars);
        let r = channels[0]!(vars), gg = channels[1]!(vars), bb = channels[2]!(vars);
        if (spec.hsv) [r, gg, bb] = hsvToRgb(r, Math.min(Math.max(gg, 0), 1), Math.min(Math.max(bb, 0), 1));
        out[i * 3] = clamp255(r * b.master);
        out[i * 3 + 1] = clamp255(gg * b.master);
        out[i * 3 + 2] = clamp255(bb * b.master);
      }
    },
  };
}

function clamp255(v: number): number {
  return Number.isFinite(v) ? Math.max(0, Math.min(255, Math.round(v))) : 0;
}

function wrap<T>(where: string, f: () => T): T {
  try {
    return f();
  } catch (e) {
    if (e instanceof ExprError) throw new Error(`${where}: ${e.message}`);
    throw e;
  }
}
