import { describe, expect, it } from 'vitest';
import { marquee, typewriter } from '../studio/macros';
import { buildSign, realManifest } from '../test/fixtures';
import { layoutSign } from '../sign/layout';
import { defaultLayout } from '../state/store';
import type { Choreography } from '../types';
import { PreviewEngine } from './engine';

function show(steps: Choreography['steps']): Choreography {
  return { steps, grouping: 'letter', firstPresetId: 1, playlistId: 100, playlistName: 'Main_Show', repeat: 0 };
}

function litLetters(engine: PreviewEngine, ranges: Record<string, { start: number; stop: number }>): string[] {
  return Object.entries(ranges)
    .filter(([, r]) => {
      for (let g = r.start; g < r.stop; g++) if (engine.frame[g * 3]! + engine.frame[g * 3 + 1]! + engine.frame[g * 3 + 2]! > 0) return true;
      return false;
    })
    .map(([id]) => id)
    .sort();
}

describe('preview engine', () => {
  const lines = ['MERRY CHRISTMAS', 'EDGEWOOD'];
  const letters = layoutSign(lines, defaultLayout(), realManifest, {}, {}).letters;
  const { map } = buildSign(lines, realManifest);

  it('typewriter lights exactly the first k letters, every pixel of each', () => {
    const steps = typewriter(letters, { order: 'reading', color: [255, 0, 0], stepS: 1, transitionMs: 0, holdS: 2, ending: 'hold', flashes: 0, seed: 1 });
    const e = new PreviewEngine();
    e.setShow(map, show(steps));
    for (const k of [0, 1, 5, 22]) {
      e.showStep(k);
      e.tick(0);
      const expected = letters.filter((l) => l.readingIndex < k).map((l) => l.id).sort();
      expect(litLetters(e, map.letterRanges)).toEqual(expected);
      for (const id of expected) {
        const r = map.letterRanges[id]!;
        for (let g = r.start; g < r.stop; g++) expect([e.frame[g * 3], e.frame[g * 3 + 1], e.frame[g * 3 + 2]]).toEqual([200, 0, 0]);
      }
    }
  });

  it('marquee alternates odd and even letters between steps', () => {
    const steps = marquee(letters, { colorA: [255, 0, 0], colorB: [0, 255, 0], bOff: true, stepS: 1, cycles: 1, transitionMs: 0 });
    const e = new PreviewEngine();
    e.setShow(map, show(steps));
    e.showStep(0);
    e.tick(0);
    const a = litLetters(e, map.letterRanges);
    e.showStep(1);
    e.tick(0);
    const b = litLetters(e, map.letterRanges);
    expect(a.length + b.length).toBe(22);
    expect(a.filter((id) => b.includes(id))).toEqual([]);
    expect(a).toContain(letters[0]!.id);
  });

  it('plays the show on the clock and crossfades into a step', () => {
    const steps = marquee(letters, { colorA: [255, 0, 0], colorB: [0, 0, 255], bOff: false, stepS: 1, cycles: 1, transitionMs: 500 });
    const e = new PreviewEngine();
    e.setShow(map, show(steps));
    e.play(0, 0);
    e.tick(1250); // halfway through the 500 ms fade into step 2
    expect(e.stepIndex).toBe(1);
    const g = map.letterRanges[letters[0]!.id]!.start;
    expect(e.frame[g * 3]).toBeGreaterThan(40);
    expect(e.frame[g * 3 + 2]).toBeGreaterThan(40);
  });

  it('keeps per-frame work small for a 2000-LED sign', () => {
    const big = buildSign(['MERRY CHRISTMAS', 'EDGEWOOD', 'HAPPY NEW YEAR', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'], realManifest);
    expect(big.map.total).toBeGreaterThan(2000);
    const e = new PreviewEngine();
    const steps = typewriter(big.map.letters, { order: 'reading', color: [255, 0, 0], stepS: 1, transitionMs: 300, holdS: 1, ending: 'hold', flashes: 0, seed: 1 });
    for (const s of steps) s.fallback = { ...s.fallback, on: true, fx: 9 };
    e.setShow(big.map, show(steps));
    e.play(0, 0);
    const colors = new Float32Array(big.map.total * 3);
    const t0 = performance.now();
    const frames = 300;
    for (let i = 0; i < frames; i++) {
      const f = e.tick(i * 16.7);
      for (let k = 0; k < colors.length; k++) colors[k] = 0.035 + (f[k]! / 255) * 2.6;
    }
    const perFrame = (performance.now() - t0) / frames;
    // 60 fps leaves 16.7 ms per frame; the simulation should use a small part of it.
    expect(perFrame).toBeLessThan(4);
  });
});
