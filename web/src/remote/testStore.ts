import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { CUSTOM_PREFIX } from '../sim/customPatterns';
import type { PatternId, PatternParams, Verdict } from '../sim/letterTest';
import { DEFAULT_PARAMS, PATTERNS } from '../sim/letterTest';

/** Test-tab settings kept outside React so the remote link (Claude) can read and change them. */
export interface TestSession {
  picked: string[];
  pattern: PatternId | 'step' | `custom:${string}`;
  stepSel: string;
  params: PatternParams;
  fps: number;
  blankRest: boolean;
  verdicts: Record<number, Verdict>;
  /** Published by the panel a few times a second. */
  snapshot: { n: number; label: string; ampsNow: number; ampsPeak: number; mounted: boolean };
}

const num = (v: unknown, d: number, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);

/** Make anything read back from storage safe: wrong types fall back to defaults instead of crashing the panel. */
export function sanitizeSession(raw: unknown): Partial<TestSession> {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out: Partial<TestSession> = {};
  if (Array.isArray(r.picked)) {
    const ids = r.picked.filter((x): x is string => typeof x === 'string').slice(0, 40);
    if (ids.length) out.picked = ids;
  }
  if (typeof r.pattern === 'string' && (r.pattern === 'step' || r.pattern.startsWith(CUSTOM_PREFIX) || PATTERNS.some((x) => x.id === r.pattern))) {
    out.pattern = r.pattern as TestSession['pattern'];
  }
  if (typeof r.stepSel === 'string') out.stepSel = r.stepSel;
  if (typeof r.blankRest === 'boolean') out.blankRest = r.blankRest;
  out.fps = num(r.fps, 20, 1, 60);
  if (r.params && typeof r.params === 'object') {
    const q = r.params as Partial<PatternParams>;
    const color = Array.isArray(q.color) && q.color.length === 3 && q.color.every((c) => typeof c === 'number') ? (q.color.map((c) => num(c, 255, 0, 255)) as [number, number, number]) : DEFAULT_PARAMS.color;
    out.params = {
      ...DEFAULT_PARAMS,
      color,
      master: num(q.master, DEFAULT_PARAMS.master, 0.01, 1),
      speed: num(q.speed, DEFAULT_PARAMS.speed, 0.1, 200),
      trail: num(q.trail, DEFAULT_PARAMS.trail, 0, 100),
      index: num(q.index, 0, 0, 5000),
      count: num(q.count, DEFAULT_PARAMS.count, 1, 5000),
      every: num(q.every, DEFAULT_PARAMS.every, 1, 5000),
      probe: ([0, 1, 2, 3] as const).includes(q.probe as 0) ? (q.probe as 0 | 1 | 2 | 3) : 0,
      axis: q.axis === 'y' ? 'y' : 'x',
      neighbors: typeof q.neighbors === 'boolean' ? q.neighbors : true,
    };
  }
  return out;
}

export const useTestStore = create<TestSession>()(
  persist(
    () => ({
      picked: ['0-0'],
      pattern: 'walk',
      stepSel: '',
      params: DEFAULT_PARAMS,
      fps: 20,
      blankRest: true,
      verdicts: {},
      snapshot: { n: 0, label: '', ampsNow: 0, ampsPeak: 0, mounted: false },
    }) as TestSession,
    {
      name: 'led-letter-studio:test',
      version: 1,
      partialize: (s) => ({ picked: s.picked, pattern: s.pattern, stepSel: s.stepSel, params: s.params, fps: s.fps, blankRest: s.blankRest }) as Partial<TestSession> as TestSession,
      merge: (persisted, current) => ({ ...current, ...sanitizeSession(persisted) }),
    },
  ),
);

type Updater<T> = T | ((cur: T) => T);

/** useState-shaped access to one field of the test session. */
export function useTestField<K extends keyof TestSession>(key: K): [TestSession[K], (v: Updater<TestSession[K]>) => void] {
  const value = useTestStore((s) => s[key]);
  const set = (v: Updater<TestSession[K]>) =>
    useTestStore.setState((s) => ({ [key]: typeof v === 'function' ? (v as (c: TestSession[K]) => TestSession[K])(s[key]) : v }) as Pick<TestSession, K>);
  return [value, set];
}

/** Functions the mounted Test panel offers to the remote link. */
export const testActions: { current: null | { start(): Promise<void>; stop(): Promise<void>; wled(kind: 'white' | 'rainbow' | 'off'): Promise<void> } } = { current: null };
