import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { compilePattern, type CompiledPattern, type CustomPatternSpec, type PatternEnv } from './expr';

/** Patterns made at runtime (by the user or by Claude through the bridge). Saved in the browser. */
interface CustomState {
  specs: CustomPatternSpec[];
}

export const useCustomPatterns = create<CustomState>()(
  persist(() => ({ specs: [] as CustomPatternSpec[] }), {
    name: 'led-letter-studio:patterns',
    version: 1,
    merge: (persisted, current) => {
      const raw = (persisted as Partial<CustomState> | undefined)?.specs;
      if (!Array.isArray(raw)) return current;
      // Drop anything that no longer compiles instead of crashing on load.
      const specs = raw.filter((s) => {
        try {
          compilePattern(s);
          return true;
        } catch {
          return false;
        }
      });
      return { ...current, specs };
    },
  }),
);

export const CUSTOM_PREFIX = 'custom:';
export const isCustomId = (id: string) => id.startsWith(CUSTOM_PREFIX);

const cache = new Map<string, { src: string; compiled: CompiledPattern }>();

/** Compiled pattern for a spec, recompiled only when its definition changes. */
export function getCompiled(spec: CustomPatternSpec): CompiledPattern {
  const src = JSON.stringify(spec);
  const hit = cache.get(spec.id);
  if (hit && hit.src === src) return hit.compiled;
  const compiled = compilePattern(spec);
  cache.set(spec.id, { src, compiled });
  return compiled;
}

export type DefineResult = { ok: true; id: string; replaced: boolean } | { ok: false; error: string };

/** Add or replace a pattern. A spec that fails to compile is rejected and nothing changes. */
export function definePattern(spec: CustomPatternSpec): DefineResult {
  try {
    compilePattern(spec);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  const { specs } = useCustomPatterns.getState();
  const replaced = specs.some((s) => s.id === spec.id);
  const clean: CustomPatternSpec = JSON.parse(JSON.stringify(spec));
  useCustomPatterns.setState({ specs: replaced ? specs.map((s) => (s.id === spec.id ? clean : s)) : [...specs, clean].slice(-40) });
  cache.delete(spec.id);
  return { ok: true, id: spec.id, replaced };
}

export function removePattern(id: string): boolean {
  const { specs } = useCustomPatterns.getState();
  if (!specs.some((s) => s.id === id)) return false;
  useCustomPatterns.setState({ specs: specs.filter((s) => s.id !== id) });
  cache.delete(id);
  return true;
}

export function findSpec(patternId: string): CustomPatternSpec | undefined {
  if (!isCustomId(patternId)) return undefined;
  const id = patternId.slice(CUSTOM_PREFIX.length);
  return useCustomPatterns.getState().specs.find((s) => s.id === id);
}

export interface BuiltinParams {
  speed: number;
  master: number;
  index: number;
  count: number;
  every: number;
  trail: number;
}

/** Render a custom pattern. Never throws: a broken or missing one draws black. */
export function renderCustom(out: Uint8Array, env: PatternEnv, patternId: string, p: BuiltinParams, t: number): boolean {
  const spec = findSpec(patternId);
  if (!spec) {
    out.fill(0, 0, env.n * 3);
    return false;
  }
  try {
    getCompiled(spec).render(out, env, t, p);
    return true;
  } catch {
    out.fill(0, 0, env.n * 3);
    return false;
  }
}
