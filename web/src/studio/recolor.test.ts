import { describe, expect, it } from 'vitest';
import { defaultChoreo } from '../state/store';
import { mapShowColors } from './recolor';

describe('mapShowColors', () => {
  it('swaps exact colours in every state and leaves others alone', () => {
    const c = defaultChoreo();
    const st = (col: [number, number, number]) => ({ ...c.steps[0]!.fallback, col: [col, [0, 0, 0], [1, 2, 3]] as never });
    c.steps[0] = { ...c.steps[0]!, fallback: st([255, 40, 30]), letters: { '0-0': st([20, 200, 60]), '0-1': st([9, 9, 9]) } };
    const { choreo, changed } = mapShowColors(c, [[[255, 40, 30], [255, 0, 0]], [[20, 200, 60], [0, 255, 0]]]);
    expect(changed).toBe(2);
    expect(choreo.steps[0]!.fallback.col[0]).toEqual([255, 0, 0]);
    expect(choreo.steps[0]!.letters['0-0']!.col[0]).toEqual([0, 255, 0]);
    expect(choreo.steps[0]!.letters['0-1']!.col[0]).toEqual([9, 9, 9]);
    expect(choreo.steps[0]!.fallback.col[2]).toEqual([1, 2, 3]);
    expect(c.steps[0]!.fallback.col[0]).toEqual([255, 40, 30]); // input untouched
  });
});
