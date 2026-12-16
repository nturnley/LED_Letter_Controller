import { create } from 'zustand';
import type { PatternId, PatternParams, Verdict } from '../sim/letterTest';
import { DEFAULT_PARAMS } from '../sim/letterTest';

/** Test-tab settings kept outside React so the remote link (Claude) can read and change them. */
export interface TestSession {
  picked: string[];
  pattern: PatternId | 'step';
  stepSel: string;
  params: PatternParams;
  fps: number;
  blankRest: boolean;
  verdicts: Record<number, Verdict>;
  /** Published by the panel a few times a second. */
  snapshot: { n: number; label: string; ampsNow: number; ampsPeak: number; mounted: boolean };
}

export const useTestStore = create<TestSession>()(() => ({
  picked: ['0-0'],
  pattern: 'walk',
  stepSel: '',
  params: DEFAULT_PARAMS,
  fps: 20,
  blankRest: true,
  verdicts: {},
  snapshot: { n: 0, label: '', ampsNow: 0, ampsPeak: 0, mounted: false },
}));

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
