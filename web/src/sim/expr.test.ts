import { describe, expect, it } from 'vitest';
import { compileExpr, compilePattern, ExprError, MAX_EXPR_LENGTH, type CustomPatternSpec } from './expr';

const names = new Map([['x', 0], ['y', 1], ['t', 2]]);
const run = (src: string, x = 0, y = 0, t = 0) => compileExpr(src, names).eval(Float64Array.from([x, y, t]));

describe('expression language', () => {
  it('follows arithmetic precedence and associativity', () => {
    expect(run('1 + 2 * 3')).toBe(7);
    expect(run('(1 + 2) * 3')).toBe(9);
    expect(run('2 ^ 3 ^ 2')).toBe(512);
    expect(run('10 - 4 - 3')).toBe(3);
    expect(run('-x + 5', 2)).toBe(3);
    expect(run('7 % 4')).toBe(3);
    expect(run('-7 % 4')).toBe(1);
  });

  it('compares, combines and branches', () => {
    expect(run('x < 3 && y > 1', 2, 2)).toBe(1);
    expect(run('x < 3 && y > 1', 4, 2)).toBe(0);
    expect(run('x == 1 || y == 1', 0, 1)).toBe(1);
    expect(run('!x', 0)).toBe(1);
    expect(run('x > 0 ? 10 : 20', 1)).toBe(10);
    expect(run('x > 0 ? 10 : x < 0 ? 30 : 20', -1)).toBe(30);
  });

  it('has the documented functions', () => {
    expect(run('sin(0)')).toBe(0);
    expect(run('clamp(5, 0, 1)')).toBe(1);
    expect(run('mix(10, 20, 0.5)')).toBe(15);
    expect(run('floor(2.7) + ceil(2.1) + round(2.5)')).toBe(8);
    expect(run('frac(2.25)')).toBeCloseTo(0.25);
    expect(run('tri(0.25)')).toBeCloseTo(0.5);
    expect(run('min(3, 4) + max(3, 4)')).toBe(7);
    expect(run('if(1, 5, 6)')).toBe(5);
    const h = run('hash(7, 1)');
    expect(h).toBeGreaterThanOrEqual(0);
    expect(h).toBeLessThan(1);
    expect(run('hash(7, 1)')).toBe(h);
  });

  it('never divides by zero or overflows', () => {
    expect(run('1 / 0')).toBe(0);
    expect(run('5 % 0')).toBe(0);
    expect(Number.isFinite(run('9 ^ 999'))).toBe(true);
    expect(Number.isFinite(run('exp(1000)'))).toBe(true);
    expect(run('sqrt(-4)')).toBe(0);
  });

  it('rejects anything that is not the language, with a position', () => {
    for (const bad of ['', '   ', '1 +', '(1', '1 2', 'foo', 'x(1)', 'sin()', 'sin(1,2)', 'x = 1', 'x; y', '`a`', '"s"', 'a.b', 'x[0]', 'constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      expect(() => run(bad), bad).toThrow(ExprError);
    }
    expect(() => run('x'.repeat(MAX_EXPR_LENGTH + 1))).toThrow(/longer/);
    expect(() => run(Array(700).fill('1').join('+'))).toThrow(/complicated/);
    try {
      run('1 + $');
    } catch (e) {
      expect((e as ExprError).at).toBe(4);
    }
  });
});

const env = (n = 10) => ({
  n,
  xs: Float32Array.from({ length: n }, (_, i) => i * 10),
  ys: new Float32Array(n),
  owner: Int32Array.from({ length: n }, (_, i) => (i < n / 2 ? 0 : 1)),
  outer: Uint8Array.from({ length: n }, (_, i) => (i % 2 === 0 ? 1 : 0)),
});
const B = { speed: 8, master: 1, index: 0, count: 10, every: 10, trail: 4 };

describe('custom patterns', () => {
  const base: CustomPatternSpec = { id: 'test', label: 'Test', rgb: ['255 * owner', '255 * outer', 'u * 255'] };

  it('evaluates per LED with the geometry variables', () => {
    const out = new Uint8Array(30);
    compilePattern(base).render(out, env(), 0, B);
    expect([...out.subarray(0, 3)]).toEqual([0, 255, 0]); // owner 0, outer, u=0
    expect([...out.subarray(3, 6)]).toEqual([0, 0, 28]); // inner
    expect(out[5 * 3]).toBe(255); // owner 1
    expect(out[9 * 3 + 2]).toBe(255); // u = 1
  });

  it('supports params, lets and hsv', () => {
    const spec: CustomPatternSpec = { id: 'p', label: 'P', params: { rate: 2 }, lets: [['phase', 'frac(u + t * rate)']], hsv: ['phase', '1', '1'] };
    const out = new Uint8Array(30);
    compilePattern(spec).render(out, env(), 0, B);
    expect([...out.subarray(0, 3)]).toEqual([255, 0, 0]); // hue 0 = red
    const out2 = new Uint8Array(30);
    compilePattern(spec).render(out2, env(), 0.25, B);
    expect(Array.from(out2)).not.toEqual(Array.from(out));
  });

  it('applies master brightness and clamps', () => {
    const out = new Uint8Array(30);
    compilePattern({ id: 'c', label: 'C', rgb: ['999', '-5', 'x / 0'] }).render(out, env(), 0, { ...B, master: 0.5 });
    expect([...out.subarray(0, 3)]).toEqual([255, 0, 0]);
  });

  it('exposes the outer ring for racing lights', () => {
    const spec: CustomPatternSpec = { id: 'r', label: 'R', rgb: ['ring == floor(t * 2) ? 255 : 0', '0', '0'] };
    const out = new Uint8Array(30);
    compilePattern(spec).render(out, env(), 1, B); // ring index 2 = LED 4
    const lit = Array.from({ length: 10 }, (_, i) => i).filter((i) => out[i * 3]);
    expect(lit).toEqual([4]);
  });

  it('refuses bad specs with a message naming the problem', () => {
    expect(() => compilePattern({ id: 'Bad Id', label: 'x', rgb: ['0', '0', '0'] })).toThrow(/id/);
    expect(() => compilePattern({ id: 'a', label: 'x' })).toThrow(/rgb or hsv/);
    expect(() => compilePattern({ id: 'a', label: 'x', rgb: ['0', '0', '0'], hsv: ['0', '0', '0'] })).toThrow(/not both/);
    expect(() => compilePattern({ id: 'a', label: 'x', rgb: ['0', '0'] as never })).toThrow(/three/);
    expect(() => compilePattern({ id: 'a', label: 'x', rgb: ['nope', '0', '0'] })).toThrow(/rgb\[0\].*nope/);
    expect(() => compilePattern({ id: 'a', label: 'x', params: { t: 1 }, rgb: ['0', '0', '0'] })).toThrow(/reserved/);
    expect(() => compilePattern({ id: 'a', label: 'x', lets: [['u', '1']], rgb: ['0', '0', '0'] })).toThrow(/duplicate|reserved/);
    expect(() => compilePattern({ id: 'a', label: 'x', lets: [['v', 'w']], rgb: ['0', '0', '0'] })).toThrow(/Unknown name/);
  });

  it('handles empty strings and tiny letters', () => {
    const out = new Uint8Array(3);
    compilePattern(base).render(out, env(1), 0, B);
    compilePattern(base).render(new Uint8Array(0), env(0), 0, B);
  });

  it('is fast enough for a whole sign every frame', () => {
    const spec: CustomPatternSpec = { id: 'f', label: 'F', lets: [['h', 'hash(i, 3)'], ['p', 'frac(h + t * (0.04 + h * 0.2))']], hsv: ['p', '1', '0.8'] };
    const c = compilePattern(spec);
    const e = env(2000);
    const out = new Uint8Array(6000);
    const t0 = performance.now();
    for (let k = 0; k < 20; k++) c.render(out, e, k * 0.05, B);
    expect((performance.now() - t0) / 20).toBeLessThan(8);
  });
});
