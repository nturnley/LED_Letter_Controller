/** Diagnostic patterns for exercising one letter's string. Pure: no React, no hardware. */

export type PatternId = 'solid' | 'probe' | 'walk' | 'inspect' | 'firstN' | 'markers' | 'rainbow' | 'sweep' | 'checker' | 'fade' | 'ramp' | 'swap' | 'celebrate' | 'drift';

export interface PatternParams {
  color: [number, number, number];
  /** 0..1 brightness scale (ignored by `ramp`, which is the full-power test). */
  master: number;
  speed: number;
  trail: number;
  index: number;
  count: number;
  every: number;
  probe: 0 | 1 | 2 | 3;
  axis: 'x' | 'y';
  neighbors: boolean;
  /** Colours the drift pattern cycles through (default pink, blue, gold, red). */
  palette?: [number, number, number][];
  /** Slowest and fastest pixel, in palette cycles per second, for the drift pattern. */
  rateMin?: number;
  rateMax?: number;
}

export const DEFAULT_PARAMS: PatternParams = {
  color: [255, 255, 255],
  master: 0.5,
  speed: 8,
  trail: 4,
  index: 0,
  count: 10,
  every: 10,
  probe: 0,
  axis: 'x',
  neighbors: true,
};

export interface PatternContext {
  n: number;
  /** Letter-local millimetres of each hole, in physical (chain) order. */
  xs: Float32Array;
  ys: Float32Array;
  /** Which picked letter each LED belongs to (0, 1, 2…). Lets patterns treat letters differently. */
  owner?: Int32Array;
  /** 1 for LEDs on a letter's outer contour, 0 for inner ones (counters). */
  outer?: Uint8Array;
}

export interface PatternInfo {
  id: PatternId;
  label: string;
  /** What a working letter should look like, so the tester knows what "right" is. */
  expect: string;
}

export const PATTERNS: PatternInfo[] = [
  { id: 'solid', label: 'Solid colour', expect: 'Every LED the same colour and brightness. Any LED that is dark, a different colour or flickering is a fault.' },
  { id: 'probe', label: 'Colour probe', expect: 'Pure red, green, blue or white. Use it to learn the controller colour order (see below).' },
  { id: 'walk', label: 'Walk', expect: 'A single bright LED (with a short fading tail) travels along the wire from the first LED to the last, then repeats. A jump or a freeze marks a break or a mis-ordered LED.' },
  { id: 'inspect', label: 'Step through', expect: 'Exactly one LED lit (red = previous, blue = next if enabled). Step it yourself and tick each LED off as OK / Dark / Wrong colour.' },
  { id: 'firstN', label: 'First N lit', expect: 'Only the first N LEDs light (the Nth is white). The first dark LED tells you where the chain breaks or where the pixel count stops.' },
  { id: 'markers', label: 'Every Nth marker', expect: 'Every Nth LED lit in a repeating colour sequence (red, yellow, green, cyan, blue, magenta). Count them against the hole numbers to confirm the order.' },
  { id: 'rainbow', label: 'Rainbow along wire', expect: 'Hue changes smoothly with wire position. A colour jump mid-way means a missing or swapped LED.' },
  { id: 'sweep', label: 'Spatial sweep', expect: 'A bar of light sweeps across the letter on the chosen axis. It should move left to right (or bottom to top) smoothly if the 3D positions match the real letter.' },
  { id: 'checker', label: 'Alternate blocks', expect: 'Blocks of N LEDs alternate red and blue. Shows grouping and finds pairs of LEDs that share data errors.' },
  { id: 'swap', label: 'Christmas swap', expect: 'Neighbouring letters alternate green and red and trade places every beat (speed 8 = once a second). With one letter picked it flips the whole letter between green and red.' },
  { id: 'celebrate', label: 'Silver & gold lap', expect: 'Neighbouring letters glow silver and gold. One pink light races around the outer edge of every letter in turn; when it finishes the lap, everything flashes pink 10 times quickly, then it starts again.' },
  { id: 'drift', label: 'Colour drift (blur)', expect: 'Every LED slowly fades through pink, blue, gold and red, each at its own speed and starting point, so the letter becomes a soft blurry mix of all four colours that never repeats exactly.' },
  { id: 'fade', label: 'Breathing white', expect: 'All LEDs fade up and down together. Flicker, stepping or colour shifts at low brightness show a data or power problem.' },
  { id: 'ramp', label: 'Power ramp (to 100%)', expect: 'White steps up 10% every 2 s to full brightness, ignoring the brightness slider. Dimming, pink/yellow tint at the far end or a controller reset points to power problems.' },
];

export function hsv(h: number, s: number, v: number): [number, number, number] {
  const hh = ((h % 1) + 1) % 1 * 6;
  const i = Math.floor(hh);
  const f = hh - i;
  const p = v * (1 - s);
  const q = v * (1 - s * f);
  const t = v * (1 - s * (1 - f));
  const [r, g, b] = [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][i % 6]!;
  return [Math.round(r! * 255), Math.round(g! * 255), Math.round(b! * 255)];
}

const PINK: [number, number, number] = [255, 20, 147];

/** LED indices on the outer contour, in wiring order (the racer's path). */
export function outerList(ctx: PatternContext): number[] {
  const list: number[] = [];
  for (let i = 0; i < ctx.n; i++) if (!ctx.outer || ctx.outer[i]) list.push(i);
  return list;
}

export const FLASHES = 10;
const FLASH_ON_S = 0.07;
const FLASH_OFF_S = 0.07;

/** Where the "silver & gold lap" is at time t: racing along the outline, or in the pink flash burst. */
export function celebrateTimeline(ctx: PatternContext, speed: number, t: number) {
  const ring = outerList(ctx).length;
  const perSecond = Math.max(speed, 1) * 3; // LEDs per second
  const lap = ring / perSecond;
  const burst = FLASHES * (FLASH_ON_S + FLASH_OFF_S);
  const cycle = lap + burst;
  const c = ((t % cycle) + cycle) % cycle;
  if (c < lap) return { cycle, lap, flashing: false, racerAt: Math.floor(c * perSecond), flashOn: false };
  const f = (c - lap) % (FLASH_ON_S + FLASH_OFF_S);
  return { cycle, lap, flashing: true, racerAt: 0, flashOn: f < FLASH_ON_S };
}

export const DRIFT_PALETTE: [number, number, number][] = [
  [255, 20, 147], // pink
  [0, 60, 255], // blue
  [255, 170, 0], // gold
  [255, 0, 0], // red
];

/** Stable pseudo-random number in [0,1) for an index and a salt. */
export function hash01(i: number, salt: number): number {
  let x = (Math.imul(i + 1, 0x9e3779b1) ^ Math.imul(salt + 7, 0x85ebca6b)) >>> 0;
  x = Math.imul(x ^ (x >>> 15), 0x2c1b3c6d) >>> 0;
  x = Math.imul(x ^ (x >>> 12), 0x297a2d39) >>> 0;
  return ((x ^ (x >>> 15)) >>> 0) / 4294967296;
}

/** One LED's colour in the drift pattern: its own rate and starting point around the palette ring. */
export function driftColor(i: number, t: number, palette: [number, number, number][], rateMin: number, rateMax: number): [number, number, number] {
  const rate = rateMin + (rateMax - rateMin) * hash01(i, 1);
  const pos = (hash01(i, 2) + t * rate) % 1;
  const f = pos * palette.length;
  const a = Math.floor(f) % palette.length;
  const b = (a + 1) % palette.length;
  const m = (1 - Math.cos((f - Math.floor(f)) * Math.PI)) / 2; // eased fade between neighbours
  const A = palette[a]!;
  const B = palette[b]!;
  return [A[0] + (B[0] - A[0]) * m, A[1] + (B[1] - A[1]) * m, A[2] + (B[2] - A[2]) * m];
}

const MARKER_COLORS: [number, number, number][] = [
  [255, 0, 0],
  [255, 200, 0],
  [0, 255, 0],
  [0, 220, 220],
  [0, 0, 255],
  [255, 0, 255],
];
const PROBES: [number, number, number][] = [
  [255, 0, 0],
  [0, 255, 0],
  [0, 0, 255],
  [255, 255, 255],
];

function put(out: Uint8Array, i: number, c: readonly [number, number, number], scale = 1): void {
  out[i * 3] = Math.round(c[0] * scale);
  out[i * 3 + 1] = Math.round(c[1] * scale);
  out[i * 3 + 2] = Math.round(c[2] * scale);
}

/** Fill `out` (at least n*3 bytes) with the pattern at time `t` seconds. */
export function renderPattern(out: Uint8Array, ctx: PatternContext, id: PatternId, p: PatternParams, t: number): void {
  const n = ctx.n;
  out.fill(0, 0, n * 3);
  if (n === 0) return;
  let master = p.master;
  switch (id) {
    case 'solid':
      for (let i = 0; i < n; i++) put(out, i, p.color);
      break;
    case 'probe':
      for (let i = 0; i < n; i++) put(out, i, PROBES[p.probe]!);
      break;
    case 'walk': {
      const head = Math.floor(t * Math.max(p.speed, 0.1)) % n;
      for (let j = 0; j <= p.trail; j++) put(out, (head - j + n) % n, p.color, 1 - j / (p.trail + 1));
      break;
    }
    case 'inspect': {
      const k = Math.min(Math.max(p.index, 0), n - 1);
      put(out, k, [255, 255, 255]);
      if (p.neighbors) {
        if (k > 0) put(out, k - 1, [255, 0, 0], 0.3);
        if (k < n - 1) put(out, k + 1, [0, 0, 255], 0.3);
      }
      break;
    }
    case 'firstN': {
      const c = Math.min(Math.max(p.count, 0), n);
      for (let i = 0; i < c; i++) put(out, i, p.color);
      if (c > 0) put(out, c - 1, [255, 255, 255]);
      break;
    }
    case 'markers': {
      const e = Math.max(p.every, 1);
      for (let i = 0; i < n; i += e) put(out, i, MARKER_COLORS[(i / e) % MARKER_COLORS.length]!);
      break;
    }
    case 'rainbow':
      for (let i = 0; i < n; i++) put(out, i, hsv(i / n + t * p.speed * 0.02, 1, 1));
      break;
    case 'sweep': {
      const c = p.axis === 'x' ? ctx.xs : ctx.ys;
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = 0; i < n; i++) {
        lo = Math.min(lo, c[i]!);
        hi = Math.max(hi, c[i]!);
      }
      const span = Math.max(hi - lo, 1e-6);
      const head = ((t * p.speed * 0.02) % 1.3) - 0.15;
      for (let i = 0; i < n; i++) {
        const v = Math.max(0, 1 - Math.abs((c[i]! - lo) / span - head) / 0.12);
        if (v > 0) put(out, i, p.color, v);
      }
      break;
    }
    case 'checker': {
      const e = Math.max(p.every, 1);
      for (let i = 0; i < n; i++) put(out, i, Math.floor(i / e) % 2 === 0 ? [255, 0, 0] : [0, 0, 255]);
      break;
    }
    case 'swap': {
      const beat = Math.floor((t * Math.max(p.speed, 1)) / 8);
      for (let i = 0; i < n; i++) {
        const own = ctx.owner ? ctx.owner[i]! : 0;
        const green = (own + beat) % 2 === 0;
        put(out, i, green ? [0, 255, 0] : [255, 0, 0]);
      }
      break;
    }
    case 'celebrate': {
      const { cycle, lap, flashing, racerAt, flashOn } = celebrateTimeline(ctx, p.speed, t);
      void cycle;
      const base: [number, number, number][] = [
        [205, 205, 215],
        [255, 170, 0],
      ];
      for (let i = 0; i < n; i++) put(out, i, base[(ctx.owner ? ctx.owner[i]! : 0) % 2]!, flashing ? 0 : 1);
      if (flashing) {
        if (flashOn) for (let i = 0; i < n; i++) put(out, i, PINK);
      } else {
        const ring = outerList(ctx);
        for (let j = 0; j <= 3; j++) {
          const at = racerAt - j;
          if (at >= 0 && at < ring.length) put(out, ring[at]!, PINK, 1 - j / 4);
        }
      }
      void lap;
      break;
    }
    case 'drift': {
      const pal = p.palette?.length ? p.palette : DRIFT_PALETTE;
      for (let i = 0; i < n; i++) put(out, i, driftColor(i, t, pal, p.rateMin ?? 0.04, p.rateMax ?? 0.22));
      break;
    }
    case 'fade': {
      const v = 0.5 + 0.5 * Math.sin(2 * Math.PI * t * 0.25 * Math.max(p.speed / 8, 0.1));
      for (let i = 0; i < n; i++) put(out, i, [255, 255, 255], v);
      break;
    }
    case 'ramp': {
      master = 1;
      const level = ((Math.floor(t / 2) % 10) + 1) / 10;
      for (let i = 0; i < n; i++) put(out, i, [255, 255, 255], level);
      break;
    }
  }
  if (master < 1) for (let i = 0; i < n * 3; i++) out[i] = Math.round(out[i]! * master);
}

/** Ramp step (1..10) that `ramp` is on at time t. */
export function rampLevel(t: number): number {
  return (Math.floor(t / 2) % 10) + 1;
}

/** WS2811 current for a frame; the letter notes use 0.022 A per LED at full white (three channels). */
export function estimateAmps(frame: Uint8Array, n: number, ampsPerChannel = 0.022 / 3): number {
  let sum = 0;
  for (let i = 0; i < n * 3; i++) sum += frame[i]!;
  return (sum / 255) * ampsPerChannel;
}

export const WLED_COLOR_ORDERS = ['GRB', 'RGB', 'BRG', 'RBG', 'BGR', 'GBR'] as const;

/**
 * We send (255,0,0), (0,255,0), (0,0,255) as the first, second and third data byte. Whatever colour
 * each shows is the pixel's channel order. Returns null if the answers are not a permutation of RGB.
 */
export function deduceColorOrder(seenForByte0: string, seenForByte1: string, seenForByte2: string): string | null {
  const order = `${seenForByte0}${seenForByte1}${seenForByte2}`.toUpperCase();
  return (WLED_COLOR_ORDERS as readonly string[]).includes(order) ? order : null;
}

export interface HopStats {
  hops: number[];
  max: number;
  min: number;
  mean: number;
}

/** Straight-line distance between consecutive holes along the wire. */
export function hopStats(xs: Float32Array, ys: Float32Array, n: number): HopStats {
  const hops: number[] = [];
  for (let i = 1; i < n; i++) hops.push(Math.hypot(xs[i]! - xs[i - 1]!, ys[i]! - ys[i - 1]!));
  const max = hops.length ? Math.max(...hops) : 0;
  const min = hops.length ? Math.min(...hops) : 0;
  const mean = hops.length ? hops.reduce((a, b) => a + b, 0) / hops.length : 0;
  return { hops, max, min, mean };
}

export type Verdict = 'ok' | 'dark' | 'wrong';

export interface ReportInput {
  letter: string;
  count: number;
  channel: number | null;
  gpio: number | null;
  entryIndex: number;
  reversed: boolean;
  colorOrder: string | null;
  verdicts: Record<number, Verdict>;
  localIndexOf: (k: number) => number;
  /** Optional richer name for an LED (e.g. which letter it is on). */
  labelOf?: (k: number) => string;
  positionOf: (k: number) => [number, number];
  hop: HopStats;
  device: Record<string, string | number | boolean | undefined>;
  stream: Record<string, string | number | undefined>;
  when: string;
}

/** Plain-text report of a test session for pasting into a message or an issue. */
export function buildReport(r: ReportInput): string {
  const lines: string[] = [];
  lines.push(`Letter test report: ${r.letter} (${r.when})`);
  lines.push(`LEDs: ${r.count}${r.channel ? ` · CH${r.channel} GPIO ${r.gpio}` : ''} · entry hole ${r.entryIndex}${r.reversed ? ' (reversed)' : ''}`);
  lines.push(`Colour order seen: ${r.colorOrder ?? 'not probed'}`);
  lines.push(`Wire hops: min ${r.hop.min.toFixed(1)} mm, mean ${r.hop.mean.toFixed(1)} mm, max ${r.hop.max.toFixed(1)} mm`);
  const entries = Object.entries(r.verdicts).map(([k, v]) => [Number(k), v] as const);
  const ok = entries.filter(([, v]) => v === 'ok').length;
  const bad = entries.filter(([, v]) => v !== 'ok').sort((a, b) => a[0] - b[0]);
  lines.push(`Checked ${entries.length} of ${r.count}: ${ok} ok, ${bad.length} with problems; ${r.count - entries.length} not checked`);
  for (const [k, v] of bad) {
    const [x, y] = r.positionOf(k);
    lines.push(`  - LED ${k} (${r.labelOf ? r.labelOf(k) : `hole #${r.localIndexOf(k)}`}, x ${x.toFixed(1)} y ${y.toFixed(1)} mm): ${v === 'dark' ? 'DARK' : 'WRONG COLOUR'}`);
  }
  lines.push('Controller:');
  for (const [k, v] of Object.entries(r.device)) if (v !== undefined) lines.push(`  ${k}: ${String(v)}`);
  lines.push('Stream:');
  for (const [k, v] of Object.entries(r.stream)) if (v !== undefined) lines.push(`  ${k}: ${String(v)}`);
  return lines.join('\n');
}
