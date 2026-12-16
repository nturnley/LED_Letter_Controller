import { describe, expect, it } from 'vitest';
import { buildReport, DEFAULT_PARAMS, deduceColorOrder, estimateAmps, hopStats, PATTERNS, renderPattern, type PatternContext } from './letterTest';

const ctx = (n: number): PatternContext => ({
  n,
  xs: Float32Array.from({ length: n }, (_, i) => i * 10),
  ys: Float32Array.from({ length: n }, () => 0),
});
const lit = (b: Uint8Array, n: number) => Array.from({ length: n }, (_, i) => i).filter((i) => b[i * 3]! + b[i * 3 + 1]! + b[i * 3 + 2]! > 0);

describe('letter test patterns', () => {
  const p = { ...DEFAULT_PARAMS, master: 1 };

  it('walk lights one head pixel plus its tail and advances with time', () => {
    const out = new Uint8Array(150);
    renderPattern(out, ctx(50), 'walk', { ...p, speed: 10, trail: 0 }, 0.35);
    expect(lit(out, 50)).toEqual([3]);
    renderPattern(out, ctx(50), 'walk', { ...p, speed: 10, trail: 2 }, 0.05);
    expect(lit(out, 50)).toEqual([0, 48, 49]);
  });

  it('inspect lights the chosen LED white with dim red/blue neighbours', () => {
    const out = new Uint8Array(150);
    renderPattern(out, ctx(50), 'inspect', { ...p, index: 7 }, 0);
    expect(lit(out, 50)).toEqual([6, 7, 8]);
    expect([...out.subarray(21, 24)]).toEqual([255, 255, 255]);
    expect(out[18]).toBeGreaterThan(0);
    expect(out[20]).toBe(0);
    renderPattern(out, ctx(50), 'inspect', { ...p, index: 7, neighbors: false }, 0);
    expect(lit(out, 50)).toEqual([7]);
  });

  it('firstN lights exactly N and marks the last with white', () => {
    const out = new Uint8Array(150);
    renderPattern(out, ctx(50), 'firstN', { ...p, count: 12, color: [0, 0, 255] }, 0);
    expect(lit(out, 50)).toHaveLength(12);
    expect([...out.subarray(33, 36)]).toEqual([255, 255, 255]);
  });

  it('markers light every Nth LED with cycling colours', () => {
    const out = new Uint8Array(150);
    renderPattern(out, ctx(50), 'markers', { ...p, every: 10 }, 0);
    expect(lit(out, 50)).toEqual([0, 10, 20, 30, 40]);
    expect([...out.subarray(0, 3)]).toEqual([255, 0, 0]);
    expect([...out.subarray(60, 63)]).toEqual([0, 255, 0]);
  });

  it('probe sends pure channels and the master scales them', () => {
    const out = new Uint8Array(150);
    renderPattern(out, ctx(50), 'probe', { ...p, probe: 2, master: 0.5 }, 0);
    expect([...out.subarray(0, 3)]).toEqual([0, 0, 128]);
  });

  it('ramp ignores the master and steps every two seconds', () => {
    const out = new Uint8Array(150);
    renderPattern(out, ctx(50), 'ramp', { ...p, master: 0.1 }, 0.5);
    expect(out[0]).toBe(26);
    renderPattern(out, ctx(50), 'ramp', { ...p, master: 0.1 }, 18.5);
    expect(out[0]).toBe(255);
  });

  it('sweep moves along the chosen axis', () => {
    const out = new Uint8Array(150);
    renderPattern(out, ctx(50), 'sweep', { ...p, speed: 10 }, 0.2);
    const early = lit(out, 50);
    renderPattern(out, ctx(50), 'sweep', { ...p, speed: 10 }, 3.0);
    const later = lit(out, 50);
    expect(Math.min(...later)).toBeGreaterThan(Math.min(...early));
  });

  it('swap alternates green and red between letters and trades them each beat', () => {
    const out = new Uint8Array(12);
    const c = { ...ctx(4), owner: Int32Array.from([0, 0, 1, 1]) };
    renderPattern(out, c, 'swap', { ...p, speed: 8 }, 0.5);
    expect([...out.subarray(0, 3)]).toEqual([0, 255, 0]);
    expect([...out.subarray(6, 9)]).toEqual([255, 0, 0]);
    renderPattern(out, c, 'swap', { ...p, speed: 8 }, 1.5);
    expect([...out.subarray(0, 3)]).toEqual([255, 0, 0]);
    expect([...out.subarray(6, 9)]).toEqual([0, 255, 0]);
  });

  it('every pattern renders without throwing, including zero LEDs', () => {
    for (const info of PATTERNS) {
      renderPattern(new Uint8Array(150), ctx(50), info.id, DEFAULT_PARAMS, 1.234);
      renderPattern(new Uint8Array(3), ctx(0), info.id, DEFAULT_PARAMS, 1.234);
      expect(info.expect.length).toBeGreaterThan(20);
    }
  });
});

describe('diagnostics helpers', () => {
  it('deduces the colour order from what was seen for R, G, B bytes', () => {
    expect(deduceColorOrder('R', 'G', 'B')).toBe('RGB');
    expect(deduceColorOrder('g', 'r', 'b')).toBe('GRB');
    expect(deduceColorOrder('R', 'R', 'B')).toBeNull();
  });

  it('estimates current from the frame (0.022 A per LED at full white)', () => {
    const f = new Uint8Array(150).fill(255);
    expect(estimateAmps(f, 50)).toBeCloseTo(1.1, 5);
    expect(estimateAmps(new Uint8Array(150), 50)).toBe(0);
  });

  it('measures hops between consecutive holes', () => {
    const h = hopStats(Float32Array.from([0, 3, 3]), Float32Array.from([0, 4, 10]), 3);
    expect(h.hops).toEqual([5, 6]);
    expect(h.max).toBe(6);
  });

  it('builds a readable report listing only the problem LEDs', () => {
    const text = buildReport({
      letter: 'M',
      count: 50,
      channel: 1,
      gpio: 16,
      entryIndex: 0,
      reversed: false,
      colorOrder: 'RGB',
      verdicts: { 0: 'ok', 1: 'ok', 17: 'dark', 18: 'wrong' },
      localIndexOf: (k) => k,
      positionOf: () => [1, 2],
      hop: { hops: [], min: 1, mean: 2, max: 3 },
      device: { version: '0.15.4' },
      stream: { fps: 20 },
      when: 'now',
    });
    expect(text).toContain('Checked 4 of 50: 2 ok, 2 with problems; 46 not checked');
    expect(text).toContain('LED 17');
    expect(text).toContain('DARK');
    expect(text).not.toContain('LED 0 ');
    expect(text).toContain('version: 0.15.4');
  });
});
