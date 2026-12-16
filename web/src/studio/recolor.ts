import type { Choreography, SegmentState, Vec3 } from '../types';

const same = (a: Vec3, b: Vec3) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

/** Replace exact colours everywhere in a show (every step, letter, fallback and spatial state). */
export function mapShowColors(choreo: Choreography, pairs: [Vec3, Vec3][]): { choreo: Choreography; changed: number } {
  let changed = 0;
  const fixState = (st: SegmentState): SegmentState => ({
    ...st,
    col: st.col.map((c) => {
      const hit = pairs.find(([from]) => same(from, c));
      if (hit) changed++;
      return hit ? [...hit[1]] : c;
    }) as SegmentState['col'],
  });
  const steps = choreo.steps.map((s) => ({
    ...s,
    fallback: fixState(s.fallback),
    letters: Object.fromEntries(Object.entries(s.letters).map(([k, v]) => [k, fixState(v)])),
    spatial: s.spatial ? { ...s.spatial, state: fixState(s.spatial.state) } : undefined,
  }));
  return { choreo: { ...choreo, steps }, changed };
}
