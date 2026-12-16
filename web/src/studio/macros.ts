import type { PlacedLetter } from '../sign/layout';
import type { ChoreoStep, SegmentState, SpatialAxis, Vec3 } from '../types';

export function segState(p: Partial<SegmentState> = {}): SegmentState {
  return {
    on: true,
    bri: 255,
    col: [
      [255, 160, 60],
      [0, 0, 0],
      [0, 0, 0],
    ],
    fx: 0,
    sx: 128,
    ix: 128,
    pal: 0,
    rev: false,
    mi: false,
    ...p,
  };
}

export const OFF: SegmentState = segState({ on: false });

let counter = 0;
export function stepId(): string {
  counter = (counter + 1) % 1e6;
  return `s${Date.now().toString(36)}${counter.toString(36)}`;
}

export function blankStep(name: string, p: Partial<ChoreoStep> = {}): ChoreoStep {
  return { id: stepId(), name, durationS: 3, transitionMs: 0, bri: 200, letters: {}, fallback: segState(), ...p };
}

function solid(color: Vec3, p: Partial<SegmentState> = {}): SegmentState {
  return segState({ col: [color, [0, 0, 0], [0, 0, 0]], ...p });
}

/** Small seeded PRNG so "random order" is reproducible from the seed. */
function shuffled<T>(items: T[], seed: number): T[] {
  const out = [...items];
  let s = seed >>> 0 || 1;
  for (let i = out.length - 1; i > 0; i--) {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    const j = (s >>> 0) % (i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

export interface TypewriterOptions {
  order: 'reading' | 'reverse' | 'random';
  color: Vec3;
  stepS: number;
  transitionMs: number;
  holdS: number;
  ending: 'hold' | 'flash';
  flashes: number;
  seed: number;
}

/** Light letters one at a time (cumulatively), then hold or flash the full sign. */
export function typewriter(letters: PlacedLetter[], o: TypewriterOptions): ChoreoStep[] {
  const reading = [...letters].sort((a, b) => a.readingIndex - b.readingIndex);
  const order = o.order === 'reading' ? reading : o.order === 'reverse' ? reading.reverse() : shuffled(reading, o.seed);
  const steps: ChoreoStep[] = [blankStep('Type_Start', { durationS: o.stepS, fallback: OFF })];
  const lit: Record<string, SegmentState> = {};
  order.forEach((l, k) => {
    lit[l.id] = solid(o.color);
    steps.push(blankStep(`Type_${String(k + 1).padStart(2, '0')}`, {
      durationS: o.stepS,
      transitionMs: o.transitionMs,
      letters: { ...lit },
      fallback: OFF,
    }));
  });
  const last = steps[steps.length - 1]!;
  last.durationS = o.holdS;
  if (o.ending === 'flash') {
    for (let f = 0; f < o.flashes; f++) {
      steps.push(blankStep(`Flash_Off_${f + 1}`, { durationS: 0.4, fallback: OFF }));
      steps.push(blankStep(`Flash_On_${f + 1}`, { durationS: 0.4, fallback: solid(o.color) }));
    }
    steps[steps.length - 1]!.durationS = o.holdS;
  }
  return steps;
}

export interface MarqueeOptions {
  colorA: Vec3;
  colorB: Vec3;
  /** When true the "B" letters are off instead of colour B. */
  bOff: boolean;
  stepS: number;
  cycles: number;
  transitionMs: number;
}

/** Alternate odd/even letters (in reading order) between two colours. */
export function marquee(letters: PlacedLetter[], o: MarqueeOptions): ChoreoStep[] {
  const reading = [...letters].sort((a, b) => a.readingIndex - b.readingIndex);
  const phase = (swap: boolean) => {
    const map: Record<string, SegmentState> = {};
    reading.forEach((l, i) => {
      const isA = (i % 2 === 0) !== swap;
      map[l.id] = isA ? solid(o.colorA) : o.bOff ? OFF : solid(o.colorB);
    });
    return map;
  };
  const steps: ChoreoStep[] = [];
  for (let c = 0; c < Math.max(1, o.cycles); c++) {
    steps.push(blankStep(`Marquee_${c + 1}A`, { durationS: o.stepS, transitionMs: o.transitionMs, letters: phase(false), fallback: OFF }));
    steps.push(blankStep(`Marquee_${c + 1}B`, { durationS: o.stepS, transitionMs: o.transitionMs, letters: phase(true), fallback: OFF }));
  }
  return steps;
}

export interface WordPulseOptions {
  style: 'strobe' | 'pulse';
  color: Vec3;
  stepS: number;
  speed: number;
  finale: boolean;
}

/** Each word in turn strobes or breathes while the others are dark; optional all-words finale. */
export function wordPulse(letters: PlacedLetter[], o: WordPulseOptions): ChoreoStep[] {
  const words = [...new Set([...letters].sort((a, b) => a.readingIndex - b.readingIndex).map((l) => l.word))];
  const fx = o.style === 'strobe' ? 23 : 2;
  const state = solid(o.color, { fx, sx: o.speed, ix: 128 });
  const steps = words.map((w, k) => {
    const map: Record<string, SegmentState> = {};
    for (const l of letters) if (l.word === w) map[l.id] = state;
    return blankStep(`Word_${k + 1}`, { durationS: o.stepS, letters: map, fallback: OFF });
  });
  if (o.finale) steps.push(blankStep('Words_All', { durationS: o.stepS * 1.5, fallback: state }));
  return steps;
}

/**
 * A swirling candy cane: slanted red and white bars that slide across the whole sign.
 * One whole-sign segment in diagonal order (ledmap1.json) running WLED's Palette effect on the custom red/white palette.
 */
export function candyCane(o: { durationS: number; speed?: number; reverse?: boolean; barSize?: number }): ChoreoStep[] {
  return [
    blankStep('Candy_Cane', {
      durationS: o.durationS,
      fallback: OFF,
      spatial: {
        axis: 'diag',
        reverse: !!o.reverse,
        state: segState({
          col: [[255, 0, 0], [255, 255, 255], [0, 0, 0]],
          fx: 65, // Palette
          pal: 255, // custom red/white palette (palette0.json)
          sx: o.speed ?? 110,
          ix: o.barSize ?? 150, // bars about 20 LEDs wide
          opts: { c1: 0, c2: 128, c3: 16, o1: true, o2: false, o3: true },
        }),
      },
    }),
  ];
}

export interface SpatialWaveOptions {
  axis: SpatialAxis;
  reverse: boolean;
  color: Vec3;
  background: Vec3;
  fx: number;
  speed: number;
  durationS: number;
}

/**
 * One whole-sign segment walked in real-space order (left to right, bottom to top, or from
 * the centre out), so a single WLED wipe sweeps smoothly however the letters are wired.
 * Needs ledmap1.json on the controller.
 */
export function spatialWave(o: SpatialWaveOptions): ChoreoStep[] {
  const label = o.axis === 'x' ? 'Sweep_LR' : o.axis === 'y' ? 'Sweep_Up' : o.axis === 'diag' ? 'Sweep_Diag' : 'Burst';
  return [
    blankStep(o.reverse ? `${label}_Rev` : label, {
      durationS: o.durationS,
      fallback: OFF,
      spatial: {
        axis: o.axis,
        reverse: o.reverse,
        state: segState({ col: [o.color, o.background, [0, 0, 0]], fx: o.fx, sx: o.speed, ix: 128 }),
      },
    }),
  ];
}
