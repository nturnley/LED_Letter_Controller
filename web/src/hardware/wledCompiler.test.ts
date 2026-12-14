import { describe, expect, it } from 'vitest';
import { blankStep, OFF, segState } from '../studio/macros';
import { buildSign, fakeManifest, realManifest } from '../test/fixtures';
import type { Choreography } from '../types';
import { GLEDOPTO_ELITE_4CH } from './profiles';
import {
  cfgFragment,
  compileShow,
  compileStep,
  jsonLine,
  ledmapFile,
  presetSaveLine,
  presetsFile,
  showCommandLines,
} from './wledCompiler';

const red = segState({ col: [[255, 0, 0], [0, 0, 0], [0, 0, 0]], fx: 0, sx: 128, ix: 128, pal: 0 });

function choreo(steps: Choreography['steps'], p: Partial<Choreography> = {}): Choreography {
  return { steps, grouping: 'letter', firstPresetId: 1, playlistId: 100, playlistName: 'Main_Show', repeat: 0, ...p };
}

describe('preset payloads', () => {
  it('matches the WLED psave line format exactly', () => {
    const { map } = buildSign(['A'], fakeManifest({ A: 50 }));
    const show = compileShow(choreo([blankStep('Step_01', { bri: 200, fallback: red })]), map, GLEDOPTO_ELITE_4CH);
    const p = show.presets[0]!;
    expect(presetSaveLine(p.id, p.name, p.body)).toBe(
      '{"psave":1,"n":"Step_01","on":true,"bri":200,"tt":0,"seg":[{"id":0,"start":0,"stop":50,"grp":1,"spc":0,"on":true,"bri":255,"col":[[255,0,0],[0,0,0],[0,0,0]],"fx":0,"sx":128,"ix":128,"pal":0,"rev":false,"mi":false}]}\n',
    );
  });

  it('builds the master playlist with durations and transitions in tenths of a second', () => {
    const { map } = buildSign(['A'], fakeManifest({ A: 10 }));
    const steps = [1, 1, 1, 3].map((d, i) => blankStep(`S${i}`, { durationS: d, transitionMs: i === 3 ? 700 : 0, fallback: red }));
    const show = compileShow(choreo(steps), map, GLEDOPTO_ELITE_4CH);
    expect(presetSaveLine(show.playlist.id, show.playlist.name, show.playlist.body)).toBe(
      '{"psave":100,"n":"Main_Show","playlist":{"ps":[1,2,3,4],"dur":[10,10,10,30],"transition":[0,0,0,7],"repeat":0,"end":0}}\n',
    );
  });

  it('emits single-line JSON ending in exactly one newline', () => {
    const { map } = buildSign(['MERRY CHRISTMAS', 'EDGEWOOD'], realManifest);
    const show = compileShow(choreo([blankStep('a', { fallback: red }), blankStep('b', { fallback: OFF })]), map, GLEDOPTO_ELITE_4CH);
    const lines = showCommandLines(show);
    expect(lines).toHaveLength(3);
    for (const l of lines) {
      expect(l.line.endsWith('\n')).toBe(true);
      expect(l.line.indexOf('\n')).toBe(l.line.length - 1);
      expect(() => JSON.parse(l.line)).not.toThrow();
      expect(l.flash).toBe(true);
    }
    expect(lines[1]!.label).toBe('Saving preset 2 of 3 (b)');
    expect(() => jsonLine({ n: 'a\nb' })).not.toThrow(); // JSON escapes the newline
  });
});

describe('segments across channels', () => {
  it('numbers segments cumulatively CH1 -> CH4 in physical order', () => {
    const m = fakeManifest({ A: 10, B: 20, C: 30, D: 40 });
    const { map } = buildSign(['ABCD'], m, {
      channels: [
        { id: 1, gpio: 16, letterIds: ['0-1'] },
        { id: 2, gpio: 12, letterIds: ['0-0', '0-3'] },
        { id: 3, gpio: 4, letterIds: [] },
        { id: 4, gpio: 2, letterIds: ['0-2'] },
      ],
    });
    const c = compileStep(blankStep('x', { fallback: red }), map, 'letter');
    expect(c.ranges.map((r) => [r.start, r.stop])).toEqual([
      [0, 20], // B on CH1
      [20, 30], // A
      [30, 70], // D
      [70, 100], // C on CH4
    ]);
    expect(map.channels.map((ch) => [ch.start, ch.count])).toEqual([
      [0, 20],
      [20, 50],
      [70, 0],
      [70, 30],
    ]);
  });

  it('merges identical neighbours and deletes leftover segments in later presets', () => {
    const { map } = buildSign(['ABC'], fakeManifest({ A: 5, B: 5, C: 5 }), { gpios: [16] });
    const varied = blankStep('varied', { letters: { '0-1': OFF }, fallback: red });
    const same = blankStep('same', { fallback: red });
    const show = compileShow(choreo([varied, same], { grouping: 'merge' }), map, GLEDOPTO_ELITE_4CH);
    expect(show.maxSegments).toBe(3);
    const segs = show.presets[1]!.body.seg as Record<string, unknown>[];
    expect(segs[0]).toMatchObject({ id: 0, start: 0, stop: 15 });
    expect(segs.slice(1)).toEqual([
      { id: 1, stop: 0 },
      { id: 2, stop: 0 },
    ]);
  });

  it('uses one segment per word and warns when a word is split', () => {
    const { map } = buildSign(['AB CD'], fakeManifest({ A: 5, B: 5, C: 5, D: 5 }), {
      gpios: [16],
      channels: [{ id: 1, gpio: 16, letterIds: ['0-0', '0-2', '0-1', '0-3'] }],
    });
    const c = compileStep(blankStep('w', { fallback: red }), map, 'word');
    expect(c.ranges).toHaveLength(4);
    expect(c.warnings).toHaveLength(2);
    const ok = buildSign(['AB CD'], fakeManifest({ A: 5, B: 5, C: 5, D: 5 }), { gpios: [16] });
    expect(compileStep(blankStep('w', { fallback: red }), ok.map, 'word').ranges.map((r) => [r.start, r.stop])).toEqual([
      [0, 10],
      [10, 20],
    ]);
  });

  it('warns past the segment limit', () => {
    const { map } = buildSign(['MERRY CHRISTMAS', 'EDGEWOOD'], realManifest);
    const show = compileShow(choreo([blankStep('a', { fallback: red })]), map, GLEDOPTO_ELITE_4CH, 16);
    expect(show.maxSegments).toBe(22);
    expect(show.warnings.some((w) => w.includes('allows 16'))).toBe(true);
  });

  it('runs spatial steps as one whole-sign segment on ledmap 1', () => {
    const { map } = buildSign(['AB'], fakeManifest({ A: 4, B: 4 }), { gpios: [16] });
    const spatial = blankStep('sweep', { spatial: { axis: 'x', reverse: false, state: red } });
    const show = compileShow(choreo([blankStep('plain', { fallback: red }), spatial]), map, GLEDOPTO_ELITE_4CH);
    expect(show.usesLedmap).toBe(true);
    expect(show.presets[0]!.body.ledmap).toBe(0);
    expect(show.presets[1]!.body.ledmap).toBe(1);
    expect((show.presets[1]!.body.seg as { start: number; stop: number }[])[0]).toMatchObject({ start: 0, stop: 8 });
  });
});

describe('files', () => {
  it('writes presets.json with an empty slot 0 and named presets', () => {
    const { map } = buildSign(['A'], fakeManifest({ A: 3 }));
    const file = presetsFile(compileShow(choreo([blankStep('One', { fallback: red })]), map, GLEDOPTO_ELITE_4CH));
    expect(Object.keys(file)).toEqual(['0', '1', '100']);
    expect(file['1']).toMatchObject({ n: 'One', on: true });
    expect(file['100']).toMatchObject({ n: 'Main_Show', playlist: { ps: [1] } });
  });

  it('maps cfg outputs to the GLEDOPTO pins with cumulative starts', () => {
    const { map } = buildSign(['MERRY CHRISTMAS', 'EDGEWOOD'], realManifest);
    const cfg = cfgFragment(GLEDOPTO_ELITE_4CH, map) as { hw: { led: { total: number; ins: { pin: number[]; start: number; len: number; type: number }[] }; relay: unknown } };
    expect(cfg.hw.led.total).toBe(858);
    expect(cfg.hw.led.ins.map((b) => b.pin[0])).toEqual([16, 12, 4, 2]);
    let start = 0;
    for (const b of cfg.hw.led.ins) {
      expect(b.start).toBe(start);
      expect(b.type).toBe(22);
      start += b.len;
    }
    expect(start).toBe(858);
    expect(cfg.hw.relay).toEqual({ pin: 18, rev: true });
  });

  it('writes a ledmap that is a permutation ordered by X', () => {
    const { map } = buildSign(['MERRY'], realManifest);
    const { map: order } = ledmapFile(map, 'x', false);
    expect([...order].sort((a, b) => a - b)).toEqual(Array.from({ length: map.total }, (_, i) => i));
    for (let i = 1; i < order.length; i++) expect(map.positions[order[i]! * 3]!).toBeGreaterThanOrEqual(map.positions[order[i - 1]! * 3]!);
  });
});
