import type {
  ChannelConfig,
  CustomLetter,
  LayoutSettings,
  LetterOverride,
  LettersManifest,
  ManifestLed,
  Vec3,
} from '../types';

/** Cap height shared by the letter set (16 in). Letters are top-aligned to it so Q's tail hangs below. */
export const CAP_HEIGHT_MM = 406.4;

export interface LetterDef {
  key: string;
  label: string;
  width: number;
  height: number;
  depth: number;
  leds: ManifestLed[];
  glbUrl?: string;
  custom?: CustomLetter;
}

export interface PlacedLetter {
  id: string;
  char: string;
  line: number;
  word: number;
  readingIndex: number;
  def: LetterDef;
  /** World position of the letter's local origin (XY bbox centre, rear face). */
  position: Vec3;
  rotZ: number;
}

export interface LayoutResult {
  letters: PlacedLetter[];
  missing: string[];
  bounds: { min: Vec3; max: Vec3 };
}

export function defaultOverride(): LetterOverride {
  return { dx: 0, dy: 0, dz: 0, rotZDeg: 0, entryIndex: 0, reversed: false, ledPositions: {} };
}

export function resolveDef(
  char: string,
  manifest: LettersManifest,
  custom: Record<string, CustomLetter>,
  baseUrl: string,
): LetterDef | undefined {
  const c = custom[char];
  if (c) {
    return { key: `custom:${char}`, label: c.label, ...c.dimensionsMm, leds: c.leds, custom: c };
  }
  const m = manifest.letters[char.toUpperCase()];
  if (!m) return undefined;
  return {
    key: m.id,
    label: m.label,
    width: m.dimensionsMm.width,
    height: m.dimensionsMm.height,
    depth: m.dimensionsMm.depth,
    leds: m.leds,
    glbUrl: baseUrl + m.glbPath,
  };
}

// ---------------------------------------------------------------------------- curves

/** Solve a*cosh(h/a) - a = sag for a (catenary parameter). */
export function catenaryParam(halfSpan: number, sag: number): number {
  if (sag <= 1e-6 || halfSpan <= 1e-6) return Infinity;
  let lo = 1e-3;
  let hi = 1e9;
  for (let i = 0; i < 200; i++) {
    const mid = Math.sqrt(lo * hi);
    const f = mid * (Math.cosh(halfSpan / mid) - 1) - sag;
    if (f > 0) lo = mid;
    else hi = mid;
  }
  return Math.sqrt(lo * hi);
}

/** Catenary hanging between (-h, 0) and (h, 0), lowest point sag below. */
function catenaryY(x: number, a: number, sag: number): number {
  if (!Number.isFinite(a)) return 0;
  return -(sag - a * (Math.cosh(x / a) - 1));
}

function catenarySlope(x: number, a: number): number {
  return Number.isFinite(a) ? Math.sinh(x / a) : 0;
}

/**
 * Point and tangent angle at arc length s (from the centre) along a catenary whose total
 * arc length equals `length`.
 */
export function catenaryAt(length: number, sag: number): (s: number) => { x: number; y: number; angle: number } {
  // Find the chord span whose arc length matches the row length.
  let span = length;
  let a = Infinity;
  const arcLen = (h: number, aa: number) => (Number.isFinite(aa) ? 2 * aa * Math.sinh(h / aa) : 2 * h);
  for (let i = 0; i < 60; i++) {
    a = catenaryParam(span / 2, sag);
    const L = arcLen(span / 2, a);
    if (Math.abs(L - length) < 1e-6) break;
    span *= length / L;
  }
  return (s: number) => {
    // Arc length from 0 to x is a*sinh(x/a); invert it.
    const x = Number.isFinite(a) ? a * Math.asinh(s / a) : s;
    return { x, y: catenaryY(x, a, sag), angle: Math.atan(catenarySlope(x, a)) };
  };
}

export function circleAt(radius: number): (s: number) => { x: number; y: number; angle: number } {
  const r = Math.abs(radius);
  if (r < 1) return (s) => ({ x: s, y: 0, angle: 0 });
  const up = radius > 0;
  return (s) => {
    const t = s / r;
    return up
      ? { x: r * Math.sin(t), y: r * Math.cos(t) - r, angle: -t }
      : { x: r * Math.sin(t), y: r - r * Math.cos(t), angle: t };
  };
}

// ---------------------------------------------------------------------------- layout

interface RowItem {
  char: string;
  line: number;
  word: number;
  indexInLine: number;
  def?: LetterDef;
  gapBefore: number;
}

export function layoutSign(
  lines: string[],
  layout: LayoutSettings,
  manifest: LettersManifest,
  custom: Record<string, CustomLetter>,
  overrides: Record<string, LetterOverride>,
  baseUrl = './',
): LayoutResult {
  const missing = new Set<string>();
  const rows: RowItem[][] = [];
  let word = 0;
  lines.forEach((text, lineNo) => {
    const row: RowItem[] = [];
    let pendingGap = 0;
    let idx = 0;
    let inWord = false;
    for (const ch of Array.from(text)) {
      if (/\s/.test(ch)) {
        if (inWord) word++;
        inWord = false;
        if (row.length) pendingGap += layout.wordSpacingMm;
        continue;
      }
      const def = resolveDef(ch, manifest, custom, baseUrl);
      if (!def) {
        missing.add(ch);
        continue;
      }
      inWord = true;
      row.push({ char: ch, line: lineNo, word, indexInLine: idx++, def, gapBefore: row.length ? pendingGap + layout.letterSpacingMm : 0 });
      pendingGap = 0;
    }
    if (inWord) word++;
    rows.push(row);
  });

  // Straight mode puts every line on one row separated by a word gap.
  let workRows: RowItem[][];
  if (layout.mode === 'straight') {
    const merged: RowItem[] = [];
    for (const row of rows) {
      row.forEach((item, i) => {
        const gap = merged.length && i === 0 ? layout.wordSpacingMm + layout.letterSpacingMm : item.gapBefore;
        merged.push({ ...item, gapBefore: gap });
      });
    }
    workRows = [merged];
  } else {
    workRows = rows.filter((r) => r.length);
  }

  const placed: PlacedLetter[] = [];
  const rowPitch = CAP_HEIGHT_MM + layout.lineSpacingMm;
  const rowCount = workRows.length;
  const rowLength = (row: RowItem[]) => row.reduce((acc, it) => acc + it.gapBefore + it.def!.width, 0);
  // Every row hangs on the same curve (sized by the longest row) so rows stay parallel.
  const longest = Math.max(0, ...workRows.map(rowLength));
  const curve =
    layout.mode === 'arc'
      ? layout.arcShape === 'catenary'
        ? catenaryAt(longest, layout.sagMm)
        : circleAt(layout.radiusMm)
      : (s: number) => ({ x: s, y: 0, angle: 0 });
  workRows.forEach((row, r) => {
    const widths = row.map((it) => it.def!.width);
    const total = rowLength(row);
    const baseline = ((rowCount - 1) / 2 - r) * rowPitch - CAP_HEIGHT_MM / 2;
    let cursor = -total / 2;
    row.forEach((it, i) => {
      cursor += it.gapBefore;
      const centreS = cursor + widths[i]! / 2;
      cursor += widths[i]!;
      const p = curve(centreS);
      const angle = layout.mode === 'arc' && layout.followCurve ? p.angle : 0;
      // Letter origin sits so its top edge is on the cap line above the curve point.
      const up = CAP_HEIGHT_MM - it.def!.height / 2;
      const id = `${it.line}-${it.indexInLine}`;
      const o = overrides[id];
      const rot = angle + ((o?.rotZDeg ?? 0) * Math.PI) / 180;
      placed.push({
        id,
        char: it.char,
        line: it.line,
        word: it.word,
        readingIndex: placed.length,
        def: withExtras(it.def!, o?.extras),
        position: [
          p.x - Math.sin(angle) * up + (o?.dx ?? 0),
          baseline + p.y + Math.cos(angle) * up + (o?.dy ?? 0),
          o?.dz ?? 0,
        ],
        rotZ: rot,
      });
    });
  });

  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const l of placed) {
    const r = Math.hypot(l.def.width, l.def.height) / 2;
    min[0] = Math.min(min[0], l.position[0] - r);
    min[1] = Math.min(min[1], l.position[1] - r);
    min[2] = Math.min(min[2], l.position[2]);
    max[0] = Math.max(max[0], l.position[0] + r);
    max[1] = Math.max(max[1], l.position[1] + r);
    max[2] = Math.max(max[2], l.position[2] + l.def.depth);
  }
  if (!placed.length) {
    min.fill(-500);
    max.fill(500);
  }
  return { letters: placed, missing: [...missing], bounds: { min, max } };
}

export function letterToWorld(l: PlacedLetter, local: Vec3): Vec3 {
  const c = Math.cos(l.rotZ);
  const s = Math.sin(l.rotZ);
  return [
    l.position[0] + c * local[0] - s * local[1],
    l.position[1] + s * local[0] + c * local[1],
    l.position[2] + local[2],
  ];
}

export function worldToLetter(l: PlacedLetter, world: Vec3): Vec3 {
  const c = Math.cos(-l.rotZ);
  const s = Math.sin(-l.rotZ);
  const x = world[0] - l.position[0];
  const y = world[1] - l.position[1];
  return [c * x - s * y, s * x + c * y, world[2] - l.position[2]];
}

// ---------------------------------------------------------------------------- wiring

/** Manifest localIndex for each physical position along the letter's string. */
export function isPermutation(order: readonly number[] | undefined, n: number): order is number[] {
  if (!order || order.length !== n) return false;
  const seen = new Uint8Array(n);
  for (const v of order) {
    if (!Number.isInteger(v) || v < 0 || v >= n || seen[v]) return false;
    seen[v] = 1;
  }
  return true;
}

/** The pixel order to use for a letter: a valid remapped order, else entry hole + direction. */
export function resolveOrder(count: number, o?: Partial<Pick<LetterOverride, 'order' | 'entryIndex' | 'reversed'>>): number[] {
  if (isPermutation(o?.order, count)) return o!.order!;
  return physicalOrder(count, o?.entryIndex ?? 0, o?.reversed ?? false);
}

/** A letter definition with the override's extra LEDs appended as additional holes. */
export function withExtras(def: LetterDef, extras?: Vec3[]): LetterDef {
  if (!extras?.length) return def;
  const base = def.leds.length;
  return {
    ...def,
    leds: [
      ...def.leds,
      ...extras.map((position, j) => ({ localIndex: base + j, position, normal: [0, 0, 1] as Vec3, contourGroup: 'outer' })),
    ],
  };
}

export function physicalOrder(count: number, entryIndex: number, reversed: boolean): number[] {
  const e = ((entryIndex % count) + count) % count;
  return Array.from({ length: count }, (_, k) => (reversed ? (e - k + count) % count : (e + k) % count));
}

export function letterPixelCount(l: PlacedLetter): number {
  return l.def.leds.length;
}

/** Spread letters over channels in reading order, keeping pixel counts roughly even. */
export function autoAssignChannels(letters: PlacedLetter[], gpios: number[]): ChannelConfig[] {
  const channels: ChannelConfig[] = gpios.map((gpio, i) => ({ id: i + 1, gpio, letterIds: [] }));
  if (!channels.length) return channels;
  const total = letters.reduce((a, l) => a + letterPixelCount(l), 0);
  const target = total / channels.length;
  let ch = 0;
  let count = 0;
  for (const l of letters) {
    const n = letterPixelCount(l);
    const current = channels[ch]!;
    if (current.letterIds.length && count + n / 2 > target && ch < channels.length - 1) {
      ch++;
      count = 0;
    }
    channels[ch]!.letterIds.push(l.id);
    count += n;
  }
  return channels;
}

/** Keep the user's channel order, drop letters that no longer exist and place new ones. */
export function reconcileChannels(channels: ChannelConfig[], letters: PlacedLetter[], gpios: number[]): ChannelConfig[] {
  const ids = new Set(letters.map((l) => l.id));
  const next: ChannelConfig[] = gpios.map((gpio, i) => ({
    id: i + 1,
    gpio,
    letterIds: (channels[i]?.letterIds ?? []).filter((id) => ids.has(id)),
  }));
  // Letters on channels beyond the profile's count move to the last channel.
  for (const extra of channels.slice(gpios.length)) {
    next[next.length - 1]?.letterIds.push(...extra.letterIds.filter((id) => ids.has(id)));
  }
  const assigned = new Set(next.flatMap((c) => c.letterIds));
  const unassigned = letters.filter((l) => !assigned.has(l.id));
  if (!assigned.size) return autoAssignChannels(letters, gpios);
  for (const l of unassigned) {
    // Join the channel holding the previous letter in reading order, else the last channel.
    const prev = letters[l.readingIndex - 1];
    const host = (prev && next.find((c) => c.letterIds.includes(prev.id))) ?? next[next.length - 1];
    if (!host) continue;
    const at = prev ? host.letterIds.indexOf(prev.id) + 1 : host.letterIds.length;
    host.letterIds.splice(at, 0, l.id);
  }
  return next;
}

export interface PixelMap {
  total: number;
  /** World xyz per global pixel index (WLED order: CH1 first, then CH2, ...). */
  positions: Float32Array;
  letterOf: Int32Array;
  localOf: Int32Array;
  letterRanges: Record<string, { start: number; stop: number }>;
  channels: { id: number; gpio: number; start: number; count: number; letterIds: string[] }[];
  /** Placed letters indexed as in letterOf. */
  letters: PlacedLetter[];
}

export function buildPixelMap(
  letters: PlacedLetter[],
  channels: ChannelConfig[],
  overrides: Record<string, LetterOverride>,
): PixelMap {
  const byId = new Map(letters.map((l, i) => [l.id, i] as const));
  const total = channels.reduce(
    (a, c) => a + c.letterIds.reduce((b, id) => b + (byId.has(id) ? letterPixelCount(letters[byId.get(id)!]!) : 0), 0),
    0,
  );
  const positions = new Float32Array(total * 3);
  const letterOf = new Int32Array(total);
  const localOf = new Int32Array(total);
  const letterRanges: PixelMap['letterRanges'] = {};
  const chOut: PixelMap['channels'] = [];
  let g = 0;
  for (const ch of channels) {
    const start = g;
    for (const id of ch.letterIds) {
      const li = byId.get(id);
      if (li === undefined) continue;
      const l = letters[li]!;
      const o = overrides[id];
      const n = letterPixelCount(l);
      const order = resolveOrder(n, o);
      letterRanges[id] = { start: g, stop: g + n };
      for (const local of order) {
        const led = l.def.leds[local]!;
        const p = letterToWorld(l, o?.ledPositions[local] ?? led.position);
        positions.set(p, g * 3);
        letterOf[g] = li;
        localOf[g] = local;
        g++;
      }
    }
    chOut.push({ id: ch.id, gpio: ch.gpio, start, count: g - start, letterIds: ch.letterIds });
  }
  return { total, positions, letterOf, localOf, letterRanges, channels: chOut, letters };
}

/** Logical->physical index order for a sweep along an axis (WLED ledmap "map" array). */
export function spatialOrder(map: PixelMap, axis: 'x' | 'y' | 'radial' | 'diag', reverse: boolean): number[] {
  const key = (i: number) => {
    const x = map.positions[i * 3]!;
    const y = map.positions[i * 3 + 1]!;
    if (axis === 'x') return x;
    if (axis === 'y') return y;
    if (axis === 'diag') return x - y;
    return Math.hypot(x, y);
  };
  const order = Array.from({ length: map.total }, (_, i) => i).sort((a, b) => key(a) - key(b) || a - b);
  return reverse ? order.reverse() : order;
}

/** Posts for the optional fence/backdrop scale reference, spaced across the sign width. */
export function backdropPosts(bounds: LayoutResult['bounds'], layout: LayoutSettings): { x: number; height: number }[] {
  if (!layout.backdrop.enabled) return [];
  const spacing = Math.max(layout.backdrop.postSpacingFt, 1) * 304.8;
  const height = Math.max(layout.backdrop.postHeightFt, 1) * 304.8;
  const half = Math.max(Math.abs(bounds.min[0]), Math.abs(bounds.max[0])) + spacing / 2;
  const count = Math.ceil(half / spacing);
  return Array.from({ length: count * 2 + 1 }, (_, i) => ({ x: (i - count) * spacing, height }));
}
