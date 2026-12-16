import { describe, expect, it } from 'vitest';
import { buildPixelMap, isPermutation, layoutSign, resolveOrder, withExtras } from './layout';
import { compactAfterDelete, hopLengths, insertSlot, removeSlot, reverseOrder, suggestOrder, type Pt } from './remap';
import { defaultLayout } from '../state/store';
import { realManifest } from '../test/fixtures';
import type { LetterOverride } from '../types';

const ring = (n: number, r = 100): Pt[] => Array.from({ length: n }, (_, i) => [r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n)] as const);

describe('order validation', () => {
  it('accepts only permutations', () => {
    expect(isPermutation([2, 0, 1], 3)).toBe(true);
    expect(isPermutation([0, 0, 1], 3)).toBe(false);
    expect(isPermutation([0, 1], 3)).toBe(false);
    expect(isPermutation([0, 1, 3], 3)).toBe(false);
    expect(isPermutation([0, 1.5, 2], 3)).toBe(false);
    expect(isPermutation(undefined, 3)).toBe(false);
  });

  it('falls back to entry/direction when the saved order is invalid', () => {
    expect(resolveOrder(4, { order: [3, 2, 1, 0], entryIndex: 0, reversed: false })).toEqual([3, 2, 1, 0]);
    expect(resolveOrder(4, { order: [3, 3, 1, 0], entryIndex: 1, reversed: false })).toEqual([1, 2, 3, 0]);
    expect(resolveOrder(4, undefined)).toEqual([0, 1, 2, 3]);
  });
});

describe('suggestOrder', () => {
  it('walks the ring forward when last is just before first', () => {
    expect(suggestOrder({ pos: ring(8), first: 3, last: 2 })).toEqual([3, 4, 5, 6, 7, 0, 1, 2]);
  });

  it('walks the ring backward when last is just after first', () => {
    expect(suggestOrder({ pos: ring(8), first: 3, last: 4 })).toEqual([3, 2, 1, 0, 7, 6, 5, 4]);
  });

  it('always visits every hole once, starts at first and ends at last', () => {
    const pos = ring(12);
    for (const [first, last] of [[0, 6], [5, 1], [11, 4], [2, 9]] as const) {
      const o = suggestOrder({ pos, first, last });
      expect(isPermutation(o, 12)).toBe(true);
      expect(o[0]).toBe(first);
      expect(o[11]).toBe(last);
    }
  });

  it('polishes a bad path: far-apart ends on a line still give short hops', () => {
    const line: Pt[] = Array.from({ length: 10 }, (_, i) => [i * 50, 0] as const);
    const o = suggestOrder({ pos: line, first: 0, last: 9 });
    expect(Math.max(...hopLengths(o, line))).toBeLessThanOrEqual(50.0001);
    expect(o).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('rejects bad input', () => {
    expect(() => suggestOrder({ pos: ring(5), first: 1, last: 1 })).toThrow();
    expect(() => suggestOrder({ pos: ring(5), first: 9, last: 1 })).toThrow();
    expect(suggestOrder({ pos: [], first: 0, last: 0 })).toEqual([]);
  });
});

describe('order edits', () => {
  it('inserts, removes, reverses and compacts', () => {
    expect(insertSlot([0, 1, 2], 3, 1)).toEqual([0, 1, 3, 2]);
    expect(insertSlot([0, 1, 2], 3, null)).toEqual([0, 1, 2, 3]);
    expect(() => insertSlot([0, 1, 2], 1, null)).toThrow();
    expect(() => insertSlot([0, 1, 2], 9, 7)).toThrow();
    expect(removeSlot([0, 3, 1, 2], 3)).toEqual([0, 1, 2]);
    expect(reverseOrder([0, 1, 2])).toEqual([2, 1, 0]);
    expect(compactAfterDelete([0, 1, 3, 2], 1)).toEqual([0, 2, 1]);
  });
});

describe('remap in the sign model', () => {
  const E = (o: Partial<LetterOverride>) => ({ dx: 0, dy: 0, dz: 0, rotZDeg: 0, entryIndex: 0, reversed: false, ledPositions: {}, ...o }) as LetterOverride;

  it('an extra LED adds a pixel to the letter, the chain and the totals', () => {
    const plain = layoutSign(['ME'], defaultLayout(), realManifest, {}, {});
    const e0 = plain.letters[1]!;
    const n = e0.def.leds.length;
    const withExtra = layoutSign(['ME'], defaultLayout(), realManifest, {}, { '0-1': E({ extras: [[10, 20, 1.8]] }) });
    expect(withExtra.letters[1]!.def.leds).toHaveLength(n + 1);
    expect(withExtra.letters[1]!.def.leds[n]!.position).toEqual([10, 20, 1.8]);
    const map = buildPixelMap(withExtra.letters, [{ id: 1, gpio: 16, letterIds: ['0-0', '0-1'] }], { '0-1': E({ extras: [[10, 20, 1.8]] }) });
    expect(map.total).toBe(plain.letters[0]!.def.leds.length + n + 1);
    expect(map.letterRanges['0-1']!.stop - map.letterRanges['0-1']!.start).toBe(n + 1);
  });

  it('an explicit order puts holes in that physical order, extras included', () => {
    const base = layoutSign(['E'], defaultLayout(), realManifest, {}, {});
    const n = base.letters[0]!.def.leds.length;
    const order = [n, ...Array.from({ length: n }, (_, i) => i)]; // extra LED first, then the design order
    const ov = { '0-0': E({ extras: [[0, 0, 1.8]], order }) };
    const sign = layoutSign(['E'], defaultLayout(), realManifest, {}, ov);
    const map = buildPixelMap(sign.letters, [{ id: 1, gpio: 16, letterIds: ['0-0'] }], ov);
    expect(map.total).toBe(n + 1);
    expect(map.localOf[0]).toBe(n);
    expect(map.localOf[1]).toBe(0);
    expect(map.localOf[n]).toBe(n - 1);
  });

  it('an invalid saved order is ignored instead of breaking the sign', () => {
    const base = layoutSign(['E'], defaultLayout(), realManifest, {}, {});
    const n = base.letters[0]!.def.leds.length;
    const ov = { '0-0': E({ order: [0, 0, 1] }) };
    const map = buildPixelMap(base.letters, [{ id: 1, gpio: 16, letterIds: ['0-0'] }], ov);
    expect(map.total).toBe(n);
    expect(new Set(Array.from(map.localOf)).size).toBe(n);
  });

  it('withExtras leaves a def alone when there are none', () => {
    const d = layoutSign(['E'], defaultLayout(), realManifest, {}, {}).letters[0]!.def;
    expect(withExtras(d, undefined)).toBe(d);
    expect(withExtras(d, [])).toBe(d);
  });
});
