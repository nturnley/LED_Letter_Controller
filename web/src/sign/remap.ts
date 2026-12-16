/** Re-mapping helpers: turn "first LED here, last LED there" into a wiring order. Pure functions. */
export type Pt = readonly [number, number];

/** Longest single hop a 4 in (101.6 mm) pixel string can span, with a little slack. */
export const MAX_HOP_MM = 104;

export function hopLengths(order: readonly number[], pos: readonly Pt[]): number[] {
  const out: number[] = [];
  for (let k = 1; k < order.length; k++) {
    const a = pos[order[k - 1]!]!;
    const b = pos[order[k]!]!;
    out.push(Math.hypot(a[0] - b[0], a[1] - b[1]));
  }
  return out;
}

/** Edge cost used when polishing a path: squared length, with hops the string cannot reach made very expensive. */
function edge(a: Pt, b: Pt, maxHop: number): number {
  const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
  return d > maxHop ? d * d * 50 : d * d;
}

export interface SuggestInput {
  pos: readonly Pt[];
  /** First and last hole (indices into pos). */
  first: number;
  last: number;
  maxHop?: number;
}

/**
 * Best-effort wiring order starting at `first` and ending at `last` that visits every hole once.
 * Starts from the design's ring order (walked either way from `first`), forces `last` to the end,
 * then polishes with 2-opt keeping both ends fixed.
 */
export function suggestOrder({ pos, first, last, maxHop = MAX_HOP_MM }: SuggestInput): number[] {
  const n = pos.length;
  if (n === 0) return [];
  if (first < 0 || first >= n || last < 0 || last >= n) throw new Error('first/last must be valid holes');
  if (n === 1) return [0];
  if (first === last) throw new Error('first and last must be different holes');
  const cost = (o: number[]) => {
    let c = 0;
    for (let k = 1; k < o.length; k++) c += edge(pos[o[k - 1]!]!, pos[o[k]!]!, maxHop);
    return c;
  };
  const fwd = Array.from({ length: n }, (_, k) => (first + k) % n);
  const bwd = Array.from({ length: n }, (_, k) => (first - k + n) % n);
  const endsAtLast = [fwd, bwd].filter((c) => c[n - 1] === last);
  let best = endsAtLast.length ? endsAtLast.sort((a, b) => cost(a) - cost(b))[0]! : [fwd, bwd].sort((a, b) => cost(a) - cost(b))[0]!;
  if (best[n - 1] !== last) {
    const j = best.indexOf(last);
    best = [...best.slice(0, j), ...best.slice(j).reverse()];
  }
  // 2-opt with both ends fixed.
  let improved = true;
  let guard = 0;
  while (improved && guard++ < 200) {
    improved = false;
    for (let i = 1; i < n - 2; i++) {
      for (let k = i + 1; k < n - 1; k++) {
        const a = pos[best[i - 1]!]!;
        const b = pos[best[i]!]!;
        const c = pos[best[k]!]!;
        const d = pos[best[k + 1]!]!;
        if (edge(a, c, maxHop) + edge(b, d, maxHop) + 1e-9 < edge(a, b, maxHop) + edge(c, d, maxHop)) {
          best = [...best.slice(0, i), ...best.slice(i, k + 1).reverse(), ...best.slice(k + 1)];
          improved = true;
        }
      }
    }
  }
  return best;
}

/** Put `slot` into `order` right after `afterSlot` (or at the end when afterSlot is null). */
export function insertSlot(order: readonly number[], slot: number, afterSlot: number | null): number[] {
  if (order.includes(slot)) throw new Error('slot is already in the order');
  if (afterSlot === null) return [...order, slot];
  const at = order.indexOf(afterSlot);
  if (at < 0) throw new Error('afterSlot is not in the order');
  return [...order.slice(0, at + 1), slot, ...order.slice(at + 1)];
}

/** Remove a slot and close the gap. */
export function removeSlot(order: readonly number[], slot: number): number[] {
  return order.filter((s) => s !== slot);
}

/** Reverse the whole wiring direction. */
export function reverseOrder(order: readonly number[]): number[] {
  return [...order].reverse();
}

/** Renumber slots after one is deleted so the order stays a permutation of 0..n-2. */
export function compactAfterDelete(order: readonly number[], deletedSlot: number): number[] {
  return order.filter((s) => s !== deletedSlot).map((s) => (s > deletedSlot ? s - 1 : s));
}
