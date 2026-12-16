import type { PixelMap } from '../sign/layout';
import { spatialOrder } from '../sign/layout';
import type { Choreography, ChoreoStep, HardwareProfile, SegmentGrouping, SegmentState, SpatialAxis } from '../types';

/** WLED segment as sent in "seg" arrays. Key order matches WLED's own serialisation. */
export interface WledSeg {
  id: number;
  start: number;
  stop: number;
  grp: number;
  spc: number;
  on: boolean;
  bri: number;
  col: [number[], number[], number[]];
  fx: number;
  sx: number;
  ix: number;
  pal: number;
  rev: boolean;
  mi: boolean;
  c1?: number;
  c2?: number;
  c3?: number;
  o1?: boolean;
  o2?: boolean;
  o3?: boolean;
}

export interface CompiledRange {
  start: number;
  stop: number;
  state: SegmentState;
}

export interface CompiledStep {
  ranges: CompiledRange[];
  /** Present when the step runs one whole-sign segment in a spatial order (ledmap 1). */
  spatial?: { axis: SpatialAxis; reverse: boolean };
  warnings: string[];
}

export const LEDMAP_ID = 1;

export function stateFor(step: ChoreoStep, letterId: string): SegmentState {
  return step.letters[letterId] ?? step.fallback;
}

function sameState(a: SegmentState, b: SegmentState): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Turn one step into contiguous pixel ranges, each becoming a WLED segment. */
export function compileStep(step: ChoreoStep, map: PixelMap, grouping: SegmentGrouping): CompiledStep {
  const warnings: string[] = [];
  if (step.spatial) {
    return {
      ranges: [{ start: 0, stop: map.total, state: step.spatial.state }],
      spatial: { axis: step.spatial.axis, reverse: step.spatial.reverse },
      warnings,
    };
  }
  // Letters in physical (global index) order.
  const ordered = Object.entries(map.letterRanges)
    .map(([id, r]) => ({ id, ...r, letter: map.letters.find((l) => l.id === id)! }))
    .sort((a, b) => a.start - b.start);
  const ranges: CompiledRange[] = [];

  if (grouping === 'letter') {
    for (const o of ordered) ranges.push({ start: o.start, stop: o.stop, state: stateFor(step, o.id) });
  } else if (grouping === 'merge') {
    for (const o of ordered) {
      const state = stateFor(step, o.id);
      const last = ranges[ranges.length - 1];
      if (last && last.stop === o.start && sameState(last.state, state)) last.stop = o.stop;
      else ranges.push({ start: o.start, stop: o.stop, state });
    }
  } else {
    // One segment per word; a word split across a non-contiguous chain becomes several.
    const words = new Map<number, typeof ordered>();
    for (const o of ordered) {
      const list = words.get(o.letter.word) ?? [];
      list.push(o);
      words.set(o.letter.word, list);
    }
    for (const [, list] of [...words.entries()].sort((a, b) => a[1][0]!.start - b[1][0]!.start)) {
      const firstByReading = [...list].sort((a, b) => a.letter.readingIndex - b.letter.readingIndex)[0]!;
      const state = stateFor(step, firstByReading.id);
      let parts = 0;
      for (const o of list) {
        const last = ranges[ranges.length - 1];
        if (last && last.stop === o.start && parts > 0) last.stop = o.stop;
        else {
          ranges.push({ start: o.start, stop: o.stop, state });
          parts++;
        }
      }
      if (parts > 1) warnings.push(`Word "${list.map((o) => o.letter.char).join('')}" is not wired contiguously, so it uses ${parts} segments.`);
    }
  }
  return { ranges, warnings };
}

export function toWledSeg(id: number, r: CompiledRange): WledSeg {
  const s = r.state;
  return {
    id,
    start: r.start,
    stop: r.stop,
    grp: 1,
    spc: 0,
    on: s.on,
    bri: s.bri,
    col: [[...s.col[0]], [...s.col[1]], [...s.col[2]]],
    fx: s.fx,
    sx: s.sx,
    ix: s.ix,
    pal: s.pal,
    rev: s.rev,
    mi: s.mi,
    ...(s.opts ?? {}),
  };
}

export function presetName(index: number, step: ChoreoStep): string {
  const clean = step.name.replace(/[^\w -]/g, '').trim();
  return clean || `Step_${String(index + 1).padStart(2, '0')}`;
}

export interface ShowCompileResult {
  presets: { id: number; name: string; body: Record<string, unknown> }[];
  playlist: { id: number; name: string; body: Record<string, unknown> };
  maxSegments: number;
  usesLedmap: boolean;
  warnings: string[];
}

/** Compile the whole choreography to preset bodies (without "psave") plus the playlist. */
export function compileShow(choreo: Choreography, map: PixelMap, profile: HardwareProfile, maxSeg?: number): ShowCompileResult {
  const limit = maxSeg ?? profile.maxSegments;
  const compiled = choreo.steps.map((s) => compileStep(s, map, choreo.grouping));
  const maxSegments = Math.max(0, ...compiled.map((c) => c.ranges.length));
  const usesLedmap = compiled.some((c) => c.spatial);
  const warnings = [...new Set(compiled.flatMap((c) => c.warnings))];
  if (maxSegments > limit) {
    warnings.push(
      `A step needs ${maxSegments} segments but the controller allows ${limit}. Switch segment grouping to "word" or "merge identical".`,
    );
  }
  const presets = choreo.steps.map((step, i) => {
    const c = compiled[i]!;
    const seg: Record<string, unknown>[] = c.ranges.map((r, k) => ({ ...toWledSeg(k, r) }));
    // Delete segments left over from steps that used more of them.
    for (let k = c.ranges.length; k < maxSegments; k++) seg.push({ id: k, stop: 0 });
    const body: Record<string, unknown> = {
      on: true,
      bri: step.bri,
      tt: Math.round(step.transitionMs / 100),
      seg,
    };
    if (usesLedmap) body.ledmap = c.spatial ? LEDMAP_ID : 0;
    return { id: choreo.firstPresetId + i, name: presetName(i, step), body };
  });
  const playlist = {
    id: choreo.playlistId,
    name: choreo.playlistName.replace(/[^\w -]/g, '').trim() || 'Main_Show',
    body: {
      playlist: {
        ps: presets.map((p) => p.id),
        dur: choreo.steps.map((s) => Math.max(1, Math.round(s.durationS * 10))),
        transition: choreo.steps.map((s) => Math.round(s.transitionMs / 100)),
        repeat: choreo.repeat,
        end: 0,
      },
    },
  };
  return { presets, playlist, maxSegments, usesLedmap, warnings };
}

/** One minified JSON line for WLED's serial JSON API. */
export function jsonLine(obj: unknown): string {
  const text = JSON.stringify(obj);
  if (text.includes('\n')) throw new Error('payload contains a newline');
  return `${text}\n`;
}

export function presetSaveLine(id: number, name: string, body: Record<string, unknown>): string {
  return jsonLine({ psave: id, n: name, ...body });
}

export function showCommandLines(show: ShowCompileResult): { line: string; label: string; flash: boolean }[] {
  const total = show.presets.length + 1;
  const lines = show.presets.map((p, i) => ({
    line: presetSaveLine(p.id, p.name, p.body),
    label: `Saving preset ${i + 1} of ${total} (${p.name})`,
    flash: true,
  }));
  lines.push({
    line: presetSaveLine(show.playlist.id, show.playlist.name, show.playlist.body),
    label: `Saving preset ${total} of ${total} (playlist ${show.playlist.name})`,
    flash: true,
  });
  return lines;
}

// ---------------------------------------------------------------------------- files

/** presets.json in WLED's on-flash format (restore via the /edit page). */
export function presetsFile(show: ShowCompileResult): Record<string, unknown> {
  const out: Record<string, unknown> = { '0': {} };
  for (const p of show.presets) out[String(p.id)] = { n: p.name, ...p.body };
  out[String(show.playlist.id)] = { n: show.playlist.name, on: true, ...show.playlist.body };
  return out;
}

/** WLED's first custom palette (palette0.json) is palette id 255. */
export const CUSTOM_PALETTE_ID = 255;

/**
 * palette0.json: four hard-edged red stripes alternating with four white ones across the palette's 0-255 range.
 * (WLED allows only about 18 gradient points, so the rest of the repeats come from the Palette effect's Size.)
 */
export function candyPaletteFile(): { palette: number[] } {
  const pts: number[] = [];
  for (let k = 0; k < 8; k++) {
    const rgb = k % 2 === 0 ? [255, 0, 0] : [255, 255, 255];
    pts.push(k * 32, ...rgb, k * 32 + 31, ...rgb);
  }
  pts[pts.length - 4] = 255;
  return { palette: pts };
}

/** True when any step uses the custom palette (so the palette file must be on the controller). */
export function usesCustomPalette(choreo: Choreography): boolean {
  return choreo.steps.some((st) => [st.fallback, ...Object.values(st.letters), ...(st.spatial ? [st.spatial.state] : [])].some((s) => s.pal === CUSTOM_PALETTE_ID));
}

/** ledmap file: map[logical] = physical index. */
export function ledmapFile(map: PixelMap, axis: 'x' | 'y' | 'radial' | 'diag', reverse: boolean): { map: number[] } {
  return { map: spatialOrder(map, axis, reverse) };
}

/**
 * Partial cfg.json with the LED outputs, buttons and relay. WLED merges a partial config
 * POSTed to /json/cfg; uploading it as cfg.json via /edit would replace the whole file.
 */
export function cfgFragment(profile: HardwareProfile, map: PixelMap): Record<string, unknown> {
  const maxAmps = map.total * profile.ampsPerPixel;
  return {
    hw: {
      led: {
        total: map.total,
        maxpwr: 0,
        ins: map.channels
          .filter((c) => c.count > 0)
          .map((c) => ({
            start: c.start,
            len: c.count,
            pin: [c.gpio],
            order: profile.colorOrder,
            rev: false,
            skip: 0,
            type: profile.ledType,
            ref: false,
            rgbwm: 0,
            freq: 0,
          })),
      },
      btn: { ins: profile.buttons.map((pin) => ({ type: 2, pin: [pin] })) },
      ...(profile.relay ? { relay: { pin: profile.relay.pin, rev: profile.relay.inverted } } : {}),
    },
    _comment: `Generated by LED Letter Studio for ${profile.name}. ${map.total} pixels, about ${maxAmps.toFixed(1)} A at full white (12 V).`,
  };
}
