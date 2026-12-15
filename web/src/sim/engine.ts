import type { PixelMap } from '../sign/layout';
import { spatialOrder } from '../sign/layout';
import { compileStep } from '../hardware/wledCompiler';
import type { Choreography, SegmentState } from '../types';
import { renderSegment, wheel } from './effects';

interface PlaybackRange {
  indices: Int32Array;
  state: SegmentState;
}

interface PlaybackStep {
  ranges: PlaybackRange[];
  bri: number;
  durationMs: number;
  transitionMs: number;
}

export type EngineMode = 'show' | 'step' | 'wiring' | 'test' | 'off';

/**
 * Software WLED: renders the choreography into one shared RGB frame buffer. The 3D view
 * and the tpm2 streamer read `frame` directly; nothing here touches React state.
 */
export class PreviewEngine {
  frame = new Uint8Array(0);
  private scratch = new Uint8Array(0);
  private map: PixelMap | null = null;
  private steps: PlaybackStep[] = [];
  private repeat = 0;
  mode: EngineMode = 'show';
  playing = true;
  /** Step shown when mode is 'step' (or the first step when paused at start). */
  stepIndex = 0;
  private showStart = 0;
  private pausedAt = 0;
  /** Letter whose pixels the wiring test highlights. */
  highlightLetter: string | null = null;
  /** Fills the (pre-cleared) frame while mode is 'test'. */
  testFill: ((frame: Uint8Array, now: number) => void) | null = null;
  /** Called (outside React's render) when the playing step changes. */
  onStepChange: ((index: number) => void) | null = null;
  private lastReportedStep = -1;

  setShow(map: PixelMap, choreo: Choreography): void {
    this.map = map;
    if (this.frame.length !== map.total * 3) {
      this.frame = new Uint8Array(map.total * 3);
      this.scratch = new Uint8Array(map.total * 3);
    }
    const orders = new Map<string, number[]>();
    this.repeat = choreo.repeat;
    this.steps = choreo.steps.map((step) => {
      const c = compileStep(step, map, choreo.grouping);
      let order: number[] | null = null;
      if (c.spatial) {
        const key = `${c.spatial.axis}:${c.spatial.reverse}`;
        order = orders.get(key) ?? spatialOrder(map, c.spatial.axis, c.spatial.reverse);
        orders.set(key, order);
      }
      return {
        bri: step.bri,
        durationMs: Math.max(100, step.durationS * 1000),
        transitionMs: step.transitionMs,
        ranges: c.ranges.map((r) => {
          const idx = new Int32Array(Math.max(0, r.stop - r.start));
          for (let k = 0; k < idx.length; k++) idx[k] = order ? order[r.start + k]! : r.start + k;
          return { indices: idx, state: r.state };
        }),
      };
    });
    if (this.stepIndex >= this.steps.length) this.stepIndex = 0;
  }

  get stepCount(): number {
    return this.steps.length;
  }

  get totalMs(): number {
    return this.steps.reduce((a, s) => a + s.durationMs, 0);
  }

  play(now: number, fromStep = this.stepIndex): void {
    this.mode = 'show';
    this.playing = true;
    const offset = this.steps.slice(0, fromStep).reduce((a, s) => a + s.durationMs, 0);
    this.showStart = now - offset;
  }

  pause(now: number): void {
    this.playing = false;
    this.pausedAt = now;
  }

  showStep(index: number): void {
    this.mode = 'step';
    this.stepIndex = Math.max(0, Math.min(index, this.steps.length - 1));
  }

  private renderStep(out: Uint8Array, step: PlaybackStep, t: number): void {
    out.fill(0);
    for (const r of step.ranges) renderSegment(out, r.indices, r.state, t, step.bri);
  }

  private renderWiring(t: number): void {
    const map = this.map!;
    const f = this.frame;
    f.fill(0);
    const head = Math.floor(t / 40) % Math.max(map.total, 1);
    for (let g = 0; g < map.total; g++) {
      const letter = map.letters[map.letterOf[g]!]!;
      const range = map.letterRanges[letter.id]!;
      const n = range.stop - range.start;
      const k = g - range.start;
      // Each letter fades green (first pixel) to blue (last); a white dot runs the chain.
      let c: [number, number, number] = k === 0 ? [0, 255, 0] : k === n - 1 ? [0, 80, 255] : wheel(85 + (k / n) * 85);
      let scale = 0.35;
      if (this.highlightLetter && this.highlightLetter !== letter.id) scale = 0.05;
      if (this.highlightLetter === letter.id || k === 0 || k === n - 1) scale = 1;
      if (g === head) {
        c = [255, 255, 255];
        scale = 1;
      }
      f[g * 3] = c[0] * scale;
      f[g * 3 + 1] = c[1] * scale;
      f[g * 3 + 2] = c[2] * scale;
    }
  }

  /** Advance to `now` (ms) and fill `frame`. Called once per animation frame. */
  tick(now: number): Uint8Array {
    if (!this.map) return this.frame;
    if (this.mode === 'off') {
      this.frame.fill(0);
      return this.frame;
    }
    if (this.mode === 'test') {
      this.frame.fill(0);
      this.testFill?.(this.frame, now);
      return this.frame;
    }
    if (this.mode === 'wiring') {
      this.renderWiring(now);
      return this.frame;
    }
    if (!this.steps.length) {
      // No choreography yet: warm white so the letters read clearly.
      for (let i = 0; i < this.frame.length; i += 3) {
        this.frame[i] = 255;
        this.frame[i + 1] = 170;
        this.frame[i + 2] = 80;
      }
      return this.frame;
    }
    if (this.mode === 'step') {
      this.renderStep(this.frame, this.steps[this.stepIndex]!, now);
      this.report(this.stepIndex);
      return this.frame;
    }
    const clock = this.playing ? now : this.pausedAt;
    const total = this.totalMs;
    let elapsed = clock - this.showStart;
    const loops = Math.floor(elapsed / total);
    if (this.repeat > 0 && loops >= this.repeat) elapsed = total - 1;
    else elapsed = ((elapsed % total) + total) % total;
    let idx = 0;
    let stepStart = 0;
    while (idx < this.steps.length - 1 && elapsed >= stepStart + this.steps[idx]!.durationMs) {
      stepStart += this.steps[idx]!.durationMs;
      idx++;
    }
    const step = this.steps[idx]!;
    const t = elapsed - stepStart;
    this.renderStep(this.frame, step, clock);
    if (t < step.transitionMs && this.steps.length > 1) {
      const prev = this.steps[(idx - 1 + this.steps.length) % this.steps.length]!;
      this.renderStep(this.scratch, prev, clock);
      const a = t / step.transitionMs;
      for (let i = 0; i < this.frame.length; i++) {
        this.frame[i] = this.scratch[i]! + (this.frame[i]! - this.scratch[i]!) * a;
      }
    }
    this.stepIndex = idx;
    this.report(idx);
    return this.frame;
  }

  private report(idx: number): void {
    if (idx !== this.lastReportedStep) {
      this.lastReportedStep = idx;
      this.onStepChange?.(idx);
    }
  }
}

/** The single engine instance shared by the 3D view, the studio and the hardware streamer. */
export const engine = new PreviewEngine();
