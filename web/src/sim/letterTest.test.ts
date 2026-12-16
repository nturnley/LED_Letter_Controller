import { describe, expect, it } from 'vitest';
import { buildReport, celebrateTimeline, FLASHES, DEFAULT_PARAMS, deduceColorOrder, estimateAmps, hopStats, PATTERNS, renderPattern, type PatternContext } from './letterTest';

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

  it('celebrate: silver/gold base, one pink racer on the outer ring, then 10 pink flashes', () => {
    const c = { ...ctx(6), owner: Int32Array.from([0, 0, 0, 1, 1, 1]), outer: Uint8Array.from([1, 1, 0, 1, 1, 0]) };
    const out = new Uint8Array(18);
    // speed 1 -> 3 LEDs/s; ring has 4 LEDs, so the lap takes 4/3 s
    renderPattern(out, c, 'celebrate', { ...p, speed: 1 }, 0.4);
    expect([...out.subarray(3, 6)]).toEqual([255, 20, 147]); // head is ring position floor(1.2)=1, i.e. LED 1
    expect(out[0]).toBe(191); // the LED behind it is a dimmer tail
    expect([...out.subarray(6, 9)]).toEqual([205, 205, 215]); // inner LED keeps silver
    expect([...out.subarray(9, 12)]).toEqual([255, 170, 0]); // second letter is gold
    const pinkCount = (b: Uint8Array) => Array.from({ length: 6 }, (_, i) => i).filter((i) => b[i * 3] === 255 && b[i * 3 + 1] === 20).length;
    expect(pinkCount(out)).toBeGreaterThan(0);
    // count flash bursts over one cycle
    let on = 0;
    let prev = false;
    for (let t = 4 / 3; t < 4 / 3 + FLASHES * 0.14 + 0.05; t += 0.01) {
      renderPattern(out, c, 'celebrate', { ...p, speed: 1 }, t + 0.0001);
      const all = pinkCount(out) === 6;
      if (all && !prev) on++;
      prev = all;
    }
    expect(on).toBe(FLASHES);
    expect(celebrateTimeline(c, 1, 0).flashing).toBe(false);
    expect(celebrateTimeline(c, 1, 4 / 3 + 0.01).flashing).toBe(true);
    // after the burst it laps again
    expect(celebrateTimeline(c, 1, 4 / 3 + FLASHES * 0.14 + 0.05).flashing).toBe(false);
  });

  it('drift: each LED fades at its own rate through the palette, smoothly', () => {
    const out = new Uint8Array(150);
    renderPattern(out, ctx(50), 'drift', { ...p, master: 1 }, 10);
    const colours = new Set(Array.from({ length: 50 }, (_, i) => `${out[i * 3]},${out[i * 3 + 1]},${out[i * 3 + 2]}`));
    expect(colours.size).toBeGreaterThan(40); // a blur, not four flat colours
    const before = Uint8Array.from(out);
    renderPattern(out, ctx(50), 'drift', { ...p, master: 1 }, 10.05);
    let maxStep = 0;
    let moved = 0;
    for (let i = 0; i < 150; i++) {
      maxStep = Math.max(maxStep, Math.abs(out[i]! - before[i]!));
      if (out[i] !== before[i]) moved++;
    }
    expect(maxStep).toBeLessThan(25); // 50 ms later nothing jumps
    expect(moved).toBeGreaterThan(20);
    // rates differ: two LEDs drift apart over time
    const d = (t: number) => {
      renderPattern(out, ctx(50), 'drift', { ...p, master: 1 }, t);
      return [out[0], out[1], out[2], out[3], out[4], out[5]].join();
    };
    expect(d(0)).not.toBe(d(30));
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
