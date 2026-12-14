import { describe, expect, it } from 'vitest';
import { defaultLayout } from '../state/store';
import { buildSign, fakeManifest, realManifest } from '../test/fixtures';
import { catenaryAt, circleAt, layoutSign, physicalOrder, reconcileChannels } from './layout';

describe('curves', () => {
  it('hangs a catenary whose arc length equals the row and whose middle sags by the set depth', () => {
    const f = catenaryAt(4000, 300);
    expect(f(0).y).toBeCloseTo(-300, 3);
    expect(f(0).angle).toBeCloseTo(0, 6);
    const end = f(2000);
    expect(end.y).toBeCloseTo(0, 3);
    expect(end.angle).toBeGreaterThan(0);
    expect(Math.abs(end.x)).toBeLessThan(2000);
  });

  it('arches a positive radius up and smiles a negative one', () => {
    expect(circleAt(5000)(1000).y).toBeLessThan(0);
    expect(circleAt(-5000)(1000).y).toBeGreaterThan(0);
  });
});

describe('layout', () => {
  it('lays MERRY CHRISTMAS / EDGEWOOD out with 858 LEDs and real letter coordinates', () => {
    const r = layoutSign(['MERRY CHRISTMAS', 'EDGEWOOD'], defaultLayout(), realManifest, {}, {});
    expect(r.missing).toEqual([]);
    expect(r.letters).toHaveLength(22);
    expect(r.letters.reduce((a, l) => a + l.def.leds.length, 0)).toBe(858);
    expect(new Set(r.letters.map((l) => l.word))).toEqual(new Set([0, 1, 2]));
    // Reading order runs left to right on line 1.
    const line1 = r.letters.filter((l) => l.line === 0);
    for (let i = 1; i < line1.length; i++) expect(line1[i]!.position[0]).toBeGreaterThan(line1[i - 1]!.position[0]);
  });

  it('top-aligns letters so Q hangs its tail below the baseline', () => {
    const r = layoutSign(['QO'], defaultLayout(), realManifest, {}, {});
    const [q, o] = r.letters;
    const top = (l: typeof q) => l!.position[1] + l!.def.height / 2;
    expect(top(q)).toBeCloseTo(top(o), 5);
    expect(q!.position[1] - q!.def.height / 2).toBeLessThan(o!.position[1] - o!.def.height / 2 - 100);
  });

  it('reports characters without a model', () => {
    expect(layoutSign(['A1!'], defaultLayout(), realManifest, {}, {}).missing).toEqual(['1', '!']);
  });
});

describe('wiring', () => {
  it('rotates the entry point and reverses direction', () => {
    expect(physicalOrder(5, 0, false)).toEqual([0, 1, 2, 3, 4]);
    expect(physicalOrder(5, 2, false)).toEqual([2, 3, 4, 0, 1]);
    expect(physicalOrder(5, 2, true)).toEqual([2, 1, 0, 4, 3]);
  });

  it('auto-assigns every letter once, in reading order, roughly balanced', () => {
    const { map, channels } = buildSign(['MERRY CHRISTMAS', 'EDGEWOOD'], realManifest);
    expect(channels.flatMap((c) => c.letterIds)).toHaveLength(22);
    expect(new Set(channels.flatMap((c) => c.letterIds)).size).toBe(22);
    expect(map.channels.map((c) => c.count)).toEqual([208, 208, 203, 239]);
  });

  it('keeps manual order and slots new letters after their reading-order neighbour', () => {
    const m = fakeManifest({ A: 3, B: 3, C: 3 });
    const two = layoutSign(['AC'], defaultLayout(), m, {}, {}).letters;
    const manual = [
      { id: 1, gpio: 16, letterIds: ['0-1', '0-0'] },
      { id: 2, gpio: 12, letterIds: [] },
    ];
    expect(reconcileChannels(manual, two, [16, 12])[0]!.letterIds).toEqual(['0-1', '0-0']);
    const three = layoutSign(['ACB'], defaultLayout(), m, {}, {}).letters;
    expect(reconcileChannels(manual, three, [16, 12])[0]!.letterIds).toEqual(['0-1', '0-2', '0-0']);
  });

  it('builds global pixel positions from manifest LEDs plus overrides', () => {
    const { map } = buildSign(['I'], realManifest, { gpios: [16] });
    const led0 = realManifest.letters.I!.leds[0]!.position;
    expect(map.total).toBe(20);
    expect([map.positions[0], map.positions[1], map.positions[2]].map((v) => Math.round(v! * 10) / 10)).toEqual(
      [led0[0] + map.letters[0]!.position[0], led0[1] + map.letters[0]!.position[1], led0[2]].map((v) => Math.round(v * 10) / 10),
    );
  });
});
