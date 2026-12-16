import { describe, expect, it } from 'vitest';
import { definePattern, findSpec, removePattern, renderCustom, useCustomPatterns } from '../sim/customPatterns';
import { DEFAULT_PARAMS } from '../sim/letterTest';
import { sanitizeSession } from './testStore';

describe('saved test settings', () => {
  it('keeps good values', () => {
    const s = sanitizeSession({ picked: ['0-0', '0-1'], pattern: 'drift', fps: 30, params: { ...DEFAULT_PARAMS, master: 0.2 } });
    expect(s.picked).toEqual(['0-0', '0-1']);
    expect(s.pattern).toBe('drift');
    expect(s.fps).toBe(30);
    expect(s.params?.master).toBe(0.2);
  });

  it('falls back instead of crashing on junk, old or hostile storage', () => {
    for (const junk of [null, undefined, 5, 'x', [], { picked: 'no', pattern: 42, params: 'bad', fps: 'fast' }, { pattern: 'gone-pattern', params: { master: 9e9, color: [1, 2], probe: 7, axis: 'z' } }]) {
      const s = sanitizeSession(junk);
      expect(s.pattern).toBeUndefined();
      expect(s.picked).toBeUndefined();
      if (s.params) {
        expect(s.params.master).toBeLessThanOrEqual(1);
        expect(s.params.color).toHaveLength(3);
        expect([0, 1, 2, 3]).toContain(s.params.probe);
        expect(['x', 'y']).toContain(s.params.axis);
      }
      expect(s.fps ?? 20).toBeGreaterThanOrEqual(1);
    }
  });

  it('accepts custom pattern ids and the show step', () => {
    expect(sanitizeSession({ pattern: 'custom:mine' }).pattern).toBe('custom:mine');
    expect(sanitizeSession({ pattern: 'step' }).pattern).toBe('step');
  });
});

describe('custom pattern store', () => {
  const env = { n: 4, xs: Float32Array.from([0, 1, 2, 3]), ys: new Float32Array(4) };
  const B = { speed: 8, master: 1, index: 0, count: 4, every: 4, trail: 4 };

  it('adds, replaces and removes without a reload', () => {
    useCustomPatterns.setState({ specs: [] });
    expect(definePattern({ id: 'a', label: 'A', rgb: ['255', '0', '0'] })).toMatchObject({ ok: true, replaced: false });
    expect(definePattern({ id: 'a', label: 'A2', rgb: ['0', '255', '0'] })).toMatchObject({ ok: true, replaced: true });
    expect(useCustomPatterns.getState().specs).toHaveLength(1);
    const out = new Uint8Array(12);
    expect(renderCustom(out, env, 'custom:a', B, 0)).toBe(true);
    expect([...out.subarray(0, 3)]).toEqual([0, 255, 0]); // the replacement took effect immediately
    expect(removePattern('a')).toBe(true);
    expect(removePattern('a')).toBe(false);
    expect(findSpec('custom:a')).toBeUndefined();
  });

  it('keeps the old pattern when an edit is broken', () => {
    useCustomPatterns.setState({ specs: [] });
    definePattern({ id: 'keep', label: 'K', rgb: ['255', '0', '0'] });
    const bad = definePattern({ id: 'keep', label: 'K', rgb: ['oops(', '0', '0'] });
    expect(bad.ok).toBe(false);
    const out = new Uint8Array(12);
    renderCustom(out, env, 'custom:keep', B, 0);
    expect(out[0]).toBe(255);
  });

  it('draws black for a missing pattern rather than throwing', () => {
    useCustomPatterns.setState({ specs: [] });
    const out = new Uint8Array(12).fill(9);
    expect(renderCustom(out, env, 'custom:nope', B, 0)).toBe(false);
    expect([...out]).toEqual(new Array(12).fill(0));
  });

  it('caps how many patterns are kept', () => {
    useCustomPatterns.setState({ specs: [] });
    for (let i = 0; i < 60; i++) definePattern({ id: `p${i}`, label: 'x', rgb: ['0', '0', '0'] });
    expect(useCustomPatterns.getState().specs.length).toBeLessThanOrEqual(40);
  });
});
