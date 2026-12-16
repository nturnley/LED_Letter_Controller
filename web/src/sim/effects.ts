import type { SegmentState, Vec3 } from '../types';

/** WLED effect IDs (0.14 / 0.15 effect list) that the preview emulates. */
export const EFFECTS: { id: number; name: string }[] = [
  { id: 0, name: 'Solid' },
  { id: 1, name: 'Blink' },
  { id: 2, name: 'Breathe' },
  { id: 3, name: 'Wipe' },
  { id: 6, name: 'Sweep' },
  { id: 8, name: 'Colorloop' },
  { id: 9, name: 'Rainbow' },
  { id: 12, name: 'Fade' },
  { id: 13, name: 'Theater' },
  { id: 15, name: 'Running' },
  { id: 17, name: 'Twinkle' },
  { id: 20, name: 'Sparkle' },
  { id: 23, name: 'Strobe' },
  { id: 28, name: 'Chase' },
  { id: 45, name: 'Fire Flicker' },
  { id: 65, name: 'Palette' },
];

export const PALETTES: { id: number; name: string }[] = [
  { id: 0, name: 'Default' },
  { id: 2, name: '* Color 1' },
  { id: 3, name: '* Colors 1&2' },
  { id: 4, name: '* Color Gradient' },
  { id: 5, name: '* Colors Only' },
  { id: 6, name: 'Party' },
  { id: 7, name: 'Cloud' },
  { id: 8, name: 'Lava' },
  { id: 9, name: 'Ocean' },
  { id: 10, name: 'Forest' },
  { id: 11, name: 'Rainbow' },
  { id: 13, name: 'Sunset' },
  { id: 255, name: 'Candy cane (custom red/white)' },
];

const GRADIENTS: Record<number, Vec3[]> = {
  6: [[85, 0, 171], [132, 0, 124], [181, 0, 75], [229, 0, 27], [232, 23, 0], [184, 71, 0], [171, 119, 0], [171, 171, 0], [171, 85, 0], [221, 34, 0], [242, 0, 14], [194, 0, 62], [143, 0, 113], [95, 0, 161], [47, 0, 208], [0, 7, 249]],
  7: [[0, 0, 255], [0, 0, 139], [0, 0, 139], [0, 0, 139], [0, 0, 139], [0, 0, 139], [0, 0, 139], [0, 0, 139], [0, 0, 255], [0, 0, 139], [135, 206, 235], [135, 206, 235], [173, 216, 230], [255, 255, 255], [173, 216, 230], [135, 206, 235]],
  8: [[0, 0, 0], [128, 0, 0], [0, 0, 0], [128, 0, 0], [139, 0, 0], [128, 0, 0], [139, 0, 0], [139, 0, 0], [139, 0, 0], [255, 0, 0], [255, 165, 0], [255, 255, 255], [255, 165, 0], [255, 0, 0], [139, 0, 0], [0, 0, 0]],
  9: [[25, 25, 112], [0, 0, 139], [25, 25, 112], [0, 0, 128], [0, 0, 139], [0, 0, 205], [46, 139, 87], [0, 128, 128], [95, 158, 160], [0, 0, 255], [0, 139, 139], [100, 149, 237], [127, 255, 212], [46, 139, 87], [0, 255, 255], [135, 206, 250]],
  10: [[0, 100, 0], [0, 100, 0], [85, 107, 47], [0, 100, 0], [0, 128, 0], [34, 139, 34], [107, 142, 35], [0, 128, 0], [46, 139, 87], [102, 205, 170], [50, 205, 50], [154, 205, 50], [144, 238, 144], [124, 252, 0], [102, 205, 170], [34, 139, 34]],
  13: [[120, 0, 0], [179, 22, 0], [255, 104, 0], [167, 22, 18], [100, 0, 103], [16, 0, 130], [0, 0, 160], [0, 0, 160]],
};

export function wheel(pos: number): Vec3 {
  const p = ((pos % 256) + 256) % 256;
  if (p < 85) return [255 - p * 3, p * 3, 0];
  if (p < 170) return [0, 255 - (p - 85) * 3, (p - 85) * 3];
  return [(p - 170) * 3, 0, 255 - (p - 170) * 3];
}

function lerp(a: Vec3, b: Vec3, t: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function sampleGradient(stops: Vec3[], u: number): Vec3 {
  const f = (((u % 1) + 1) % 1) * stops.length;
  const i = Math.floor(f);
  return lerp(stops[i % stops.length]!, stops[(i + 1) % stops.length]!, f - i);
}

/** Colour from the segment's palette at position u in [0, 1). */
export function paletteColor(s: SegmentState, u: number, rainbowDefault: boolean): Vec3 {
  switch (s.pal) {
    case 0:
      return rainbowDefault ? wheel(u * 256) : s.col[0];
    case 2:
      return s.col[0];
    case 3:
      return u % 1 < 0.5 ? s.col[0] : s.col[1];
    case 4:
      return sampleGradient([s.col[0], s.col[1], s.col[2]], u);
    case 5: {
      const k = Math.floor((((u % 1) + 1) % 1) * 3);
      return s.col[k as 0 | 1 | 2];
    }
    case 11:
      return wheel(u * 256);
    case 255: {
      // The custom candy palette: 8 flat stripes alternating red and white (see candyPaletteFile).
      const k = Math.floor((((u % 1) + 1) % 1) * 8);
      return k % 2 === 0 ? [255, 0, 0] : [255, 255, 255];
    }
    default: {
      const g = GRADIENTS[s.pal];
      return g ? sampleGradient(g, u) : wheel(u * 256);
    }
  }
}

/** Deterministic hash noise in [0, 1). */
export function hash01(a: number, b: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be59b, 0xc2b2ae35);
  h ^= h >>> 13;
  h = Math.imul(h, 0x27d4eb2f);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Map WLED speed 0-255 to a cycle length in ms (faster speed, shorter cycle). */
function cycleMs(sx: number, slow: number, fast: number): number {
  return slow + ((fast - slow) * sx) / 255;
}

export type EffectFn = (i: number, len: number, t: number, s: SegmentState) => Vec3;

const BLACK: Vec3 = [0, 0, 0];

export const EFFECT_FNS: Record<number, EffectFn> = {
  0: (_i, _len, _t, s) => s.col[0],
  1: (_i, _len, t, s) => {
    const cycle = cycleMs(s.sx, 2000, 80);
    return (t % cycle) / cycle < Math.max(s.ix, 10) / 255 ? s.col[0] : s.col[1];
  },
  2: (_i, _len, t, s) => {
    const cycle = cycleMs(s.sx, 7000, 900);
    const k = 0.5 - 0.5 * Math.cos((2 * Math.PI * t) / cycle);
    return lerp(s.col[1], s.col[0], 0.05 + 0.95 * k);
  },
  3: (i, len, t, s) => {
    const cycle = cycleMs(s.sx, 8000, 600);
    const p = (t % cycle) / cycle;
    const half = p < 0.5;
    const edge = ((half ? p : p - 0.5) * 2) * len;
    return half ? (i < edge ? s.col[0] : s.col[1]) : i < edge ? s.col[1] : s.col[0];
  },
  6: (i, len, t, s) => {
    const cycle = cycleMs(s.sx, 8000, 600);
    const p = (t % cycle) / cycle;
    const edge = (p < 0.5 ? p * 2 : 2 - p * 2) * len;
    return p < 0.5 ? (i < edge ? s.col[0] : s.col[1]) : i < edge ? s.col[0] : s.col[1];
  },
  8: (_i, _len, t, s) => paletteColor(s, t / cycleMs(s.sx, 20000, 1500), true),
  9: (i, len, t, s) => paletteColor(s, i / Math.max(len, 1) * (0.25 + (s.ix / 255) * 1.75) + t / cycleMs(s.sx, 20000, 1500), true),
  12: (_i, _len, t, s) => {
    const cycle = cycleMs(s.sx, 8000, 800);
    return lerp(s.col[1], s.col[0], 0.5 - 0.5 * Math.cos((2 * Math.PI * t) / cycle));
  },
  13: (i, _len, t, s) => {
    const step = Math.floor(t / cycleMs(s.sx, 400, 40));
    return (i + step) % 3 === 0 ? paletteColor(s, i / 20, false) : s.col[1];
  },
  15: (i, _len, t, s) => {
    const k = 0.5 + 0.5 * Math.sin(((i + t / cycleMs(s.sx, 400, 25)) * 2 * Math.PI) / Math.max(2, 2 + (s.ix / 255) * 14));
    return lerp(s.col[1], paletteColor(s, i / 20, false), k);
  },
  17: (i, _len, t, s) => {
    const bucket = Math.floor(t / cycleMs(s.sx, 900, 60));
    const r = hash01(i, bucket);
    return r < 0.04 + (s.ix / 255) * 0.4 ? paletteColor(s, hash01(i + 77, bucket), false) : s.col[1];
  },
  20: (i, len, t, s) => {
    const bucket = Math.floor(t / cycleMs(s.sx, 300, 15));
    return i === Math.floor(hash01(len, bucket) * len) ? s.col[0] : s.col[1];
  },
  23: (_i, _len, t, s) => {
    const cycle = cycleMs(s.sx, 1600, 60);
    return t % cycle < 25 ? s.col[0] : s.col[1];
  },
  28: (i, len, t, s) => {
    const size = Math.max(1, Math.round(1 + (s.ix / 255) * (len / 2)));
    const head = (t / cycleMs(s.sx, 250, 15)) % len;
    const d = (head - i + len) % len;
    return d < size ? s.col[0] : d < size * 2 ? s.col[2] : s.col[1];
  },
  45: (i, _len, t, s) => {
    const bucket = Math.floor(t / cycleMs(s.sx, 220, 25));
    const depth = 0.25 + (s.ix / 255) * 0.7;
    const k = 1 - depth * hash01(i, bucket);
    return [s.col[0][0] * k, s.col[0][1] * k, s.col[0][2] * k];
  },
};

/**
 * Palette effect (id 65) on a 540-pixel segment, measured on the real controller: how many pixels one run of the palette
 * covers for each Size slider value. Interpolated in log space.
 */
const PALETTE_SPAN: [number, number][] = [[0, 2000], [112, 440], [150, 168], [180, 96], [255, 40]];
function paletteSpanPx(ix: number): number {
  const x = Math.min(Math.max(ix, 0), 255);
  for (let k = 1; k < PALETTE_SPAN.length; k++) {
    const [x1, p1] = PALETTE_SPAN[k]!;
    const [x0, p0] = PALETTE_SPAN[k - 1]!;
    if (x <= x1) return Math.exp(Math.log(p0) + ((Math.log(p1) - Math.log(p0)) * (x - x0)) / (x1 - x0));
  }
  return 40;
}

/** Palette effect: the palette slides toward higher pixel numbers; about 11 px/s at speed 60 and 48 px/s at 110 (540 px). */
EFFECT_FNS[65] = (i, len, t, s) => {
  const scale = len / 540;
  const span = Math.max(2, paletteSpanPx(s.ix) * scale);
  const slide = s.opts?.o1 === false ? 0 : Math.max(0, 0.74 * (s.sx - 45)) * scale * (t / 1000);
  return paletteColor(s, (i - slide) / span, false);
};

export function effectName(fx: number): string {
  return EFFECTS.find((e) => e.id === fx)?.name ?? `FX ${fx} (preview: solid)`;
}

/**
 * Render one segment into the RGB frame. `indices` lists the physical pixel for each
 * logical position in the segment.
 */
export function renderSegment(frame: Uint8Array, indices: ArrayLike<number>, s: SegmentState, t: number, masterBri: number): void {
  const len = indices.length;
  const scale = s.on ? (s.bri / 255) * (masterBri / 255) : 0;
  const fn = EFFECT_FNS[s.fx] ?? EFFECT_FNS[0]!;
  // Mirror: the effect runs on the first half and is reflected onto the second.
  const effLen = s.mi ? Math.ceil(len / 2) : len;
  for (let k = 0; k < len; k++) {
    let logical = s.rev ? len - 1 - k : k;
    if (s.mi && logical >= effLen) logical = len - 1 - logical;
    const c = scale > 0 ? fn(logical, effLen, t, s) : BLACK;
    const p = indices[k]! * 3;
    frame[p] = c[0] * scale;
    frame[p + 1] = c[1] * scale;
    frame[p + 2] = c[2] * scale;
  }
}
