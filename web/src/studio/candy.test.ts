import { describe, expect, it } from 'vitest';
import { GLEDOPTO_ELITE_4CH } from '../hardware/profiles';
import { candyPaletteFile, compileShow, ledmapFile, presetsFile, usesCustomPalette } from '../hardware/wledCompiler';
import { spatialOrder } from '../sign/layout';
import { buildSign, fakeManifest, realManifest } from '../test/fixtures';
import type { Choreography } from '../types';
import { renderSegment } from '../sim/effects';
import { candyCane } from './macros';

const choreo = (steps: Choreography['steps']): Choreography => ({ steps, grouping: 'letter', firstPresetId: 1, playlistId: 100, playlistName: 'Main_Show', repeat: 0 });

describe('candy cane step', () => {
  const { map } = buildSign(['AB'], fakeManifest({ A: 50, B: 42 }));
  const steps = candyCane({ durationS: 20 });

  it('is one whole-sign segment in diagonal order using the Palette effect and the custom palette', () => {
    const show = compileShow(choreo(steps), map, GLEDOPTO_ELITE_4CH);
    const preset = show.presets[0]!;
    const seg = (preset.body.seg as Record<string, unknown>[])[0]!;
    expect(show.usesLedmap).toBe(true);
    expect(preset.body.ledmap).toBe(1);
    expect(seg).toMatchObject({ start: 0, stop: map.total, fx: 65, pal: 255, c1: 0, o1: true, o3: true });
    expect(seg.col).toEqual([[255, 0, 0], [255, 255, 255], [0, 0, 0]]);
  });

  it('survives the presets.json round trip', () => {
    const show = compileShow(choreo(steps), map, GLEDOPTO_ELITE_4CH);
    const file = JSON.parse(JSON.stringify(presetsFile(show))) as Record<string, { seg: Record<string, unknown>[] }>;
    expect(file['1']!.seg[0]).toMatchObject({ fx: 65, pal: 255, o1: true });
  });

  it('knows it needs the custom palette, and plain steps do not', () => {
    expect(usesCustomPalette(choreo(steps))).toBe(true);
    expect(usesCustomPalette(choreo([]))).toBe(false);
  });

  it('palette file: 16 points, ascending, hard red/white edges, WLED limit respected', () => {
    const p = candyPaletteFile().palette;
    expect(p.length).toBe(16 * 4);
    const idx = p.filter((_, i) => i % 4 === 0);
    expect(idx[0]).toBe(0);
    expect(idx[idx.length - 1]).toBe(255);
    expect(idx.every((v, i) => i === 0 || v > idx[i - 1]!)).toBe(true);
    const colour = (k: number) => p.slice(k * 4 + 1, k * 4 + 4).join(',');
    expect(colour(0)).toBe('255,0,0');
    expect(colour(1)).toBe('255,0,0'); // a stripe is flat
    expect(colour(2)).toBe('255,255,255');
    expect(new Set(Array.from({ length: 16 }, (_, k) => colour(k)))).toEqual(new Set(['255,0,0', '255,255,255']));
  });
});

describe('diagonal ledmap', () => {
  const { map } = buildSign(['ABC'], fakeManifest({ A: 30, B: 30, C: 30 }));
  it('is a permutation of every pixel', () => {
    const order = ledmapFile(map, 'diag', false).map;
    expect(order.length).toBe(map.total);
    expect(new Set(order).size).toBe(map.total);
  });
  it('sorts by x - y, and reverse flips it', () => {
    const order = spatialOrder(map, 'diag', false);
    const key = (i: number) => map.positions[i * 3]! - map.positions[i * 3 + 1]!;
    for (let k = 1; k < order.length; k++) expect(key(order[k]!)).toBeGreaterThanOrEqual(key(order[k - 1]!));
    expect(spatialOrder(map, 'diag', true)).toEqual([...order].reverse());
  });
  it('is different from the plain left-to-right order on real letters (the bars are slanted)', () => {
    const real = buildSign(['MERRY CHRISTMAS'], realManifest).map;
    expect(spatialOrder(real, 'diag', false)).not.toEqual(spatialOrder(real, 'x', false));
  });
});

describe('candy cane preview', () => {
  const step = candyCane({ durationS: 20 })[0]!;
  const state = step.spatial!.state;
  const render = (n: number, t: number) => {
    const frame = new Uint8Array(n * 3);
    renderSegment(frame, Array.from({ length: n }, (_, i) => i), state, t, 255);
    return frame;
  };
  const klass = (f: Uint8Array, i: number) => (f[i * 3] === 255 && f[i * 3 + 1] === 0 ? 'R' : f[i * 3] === 255 && f[i * 3 + 1] === 255 ? 'W' : '.');
  it('draws both red and white bars, not solid red', () => {
    const f = render(540, 0);
    const seen = new Set(Array.from({ length: 540 }, (_, i) => klass(f, i)));
    expect(seen.has('R') && seen.has('W')).toBe(true);
  });
  it('bars are about 21 pixels wide, as on the real controller (Size 150)', () => {
    const f = render(540, 0);
    const runs: number[] = [];
    let c = klass(f, 0), n = 0;
    for (let i = 0; i < 540; i++) { const k = klass(f, i); if (k === c) n++; else { runs.push(n); c = k; n = 1; } }
    const mid = runs.slice(1, -1);
    const avg = mid.reduce((a, b) => a + b, 0) / mid.length;
    expect(avg).toBeGreaterThan(17);
    expect(avg).toBeLessThan(26);
  });
  it('the bars slide over time and scale with the segment length', () => {
    expect(Buffer.from(render(540, 0)).equals(Buffer.from(render(540, 500)))).toBe(false);
    const half = render(270, 0);
    expect(new Set(Array.from({ length: 270 }, (_, i) => klass(half, i))).size).toBeGreaterThan(1);
  });
});
