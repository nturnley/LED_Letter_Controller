// Shared data contract with tools/extract_letters (letters-manifest.json).
export type Vec3 = [number, number, number];

export interface ManifestLed {
  localIndex: number;
  position: Vec3;
  normal: Vec3;
  contourGroup: 'outer' | 'inner' | string;
}

export interface ManifestLetter {
  id: string;
  label: string;
  glbPath: string;
  previewPngPath: string;
  dimensionsMm: { width: number; height: number; depth: number };
  boundingBox: { min: Vec3; max: Vec3 };
  holeDiameterMm: number;
  defaultEntryIndex: number;
  defaultWiringDirection: 'CW' | 'CCW';
  leds: ManifestLed[];
}

export interface LettersManifest {
  version: string;
  units: 'mm';
  letters: Record<string, ManifestLetter>;
}

// ---------------------------------------------------------------------------- project model

export type LayoutMode = 'straight' | 'multirow' | 'arc';
export type ArcShape = 'catenary' | 'circle';

export interface LayoutSettings {
  mode: LayoutMode;
  letterSpacingMm: number;
  wordSpacingMm: number;
  lineSpacingMm: number;
  arcShape: ArcShape;
  /** Catenary: how far the middle hangs below the ends. */
  sagMm: number;
  /** Circle: radius of the arc; positive arches up, negative smiles down. */
  radiusMm: number;
  /** Tilt letters to follow the curve tangent. */
  followCurve: boolean;
  backdrop: {
    enabled: boolean;
    postSpacingFt: number;
    postHeightFt: number;
    /** Distance behind the letters' rear face. */
    depthMm: number;
  };
}

/** Manual adjustments and calibration for one placed letter, keyed by instance id. */
export interface LetterOverride {
  dx: number;
  dy: number;
  dz: number;
  rotZDeg: number;
  /** Physical wiring starts at this manifest localIndex. */
  entryIndex: number;
  /** True when wired the opposite way round from the manifest order. */
  reversed: boolean;
  /** Edited LED positions in letter-local mm, keyed by localIndex. */
  ledPositions: Record<number, Vec3>;
  /**
   * Remapped wiring: the hole (localIndex) each pixel sits in, in physical order. When set it replaces
   * entryIndex/reversed. Must be a permutation of 0..count-1 (count includes extras) or it is ignored.
   */
  order?: number[];
  /** LEDs on the real letter that the design lacks (letter-local mm). They become holes count..count+k-1. */
  extras?: Vec3[];
}

export interface ChannelConfig {
  id: number; // 1-based output number
  gpio: number;
  /** Letter instance ids in physical daisy-chain order. */
  letterIds: string[];
}

export interface HardwareProfile {
  id: 'gledopto-elite-4ch' | 'generic-esp32';
  name: string;
  channelCount: number;
  gpios: number[];
  relay?: { pin: number; inverted: boolean };
  buttons: number[];
  mic?: { sd: number; ws: number };
  /** WLED bus colour order code: 0 GRB, 1 RGB, 2 BRG, 3 RBG, 4 BGR, 5 GBR. */
  colorOrder: number;
  /** WLED LED type code (22 = WS281x). */
  ledType: number;
  /** Max current per pixel at full white, in amps (12 V WS2811 bullet pixels). */
  ampsPerPixel: number;
  maxSegments: number;
}

export interface SegmentState {
  on: boolean;
  bri: number;
  col: [Vec3, Vec3, Vec3];
  fx: number;
  sx: number;
  ix: number;
  pal: number;
  rev: boolean;
  mi: boolean;
  /** Extra WLED effect sliders/options (c1-c3, o1-o3) for effects that use them, e.g. Palette. */
  opts?: { c1?: number; c2?: number; c3?: number; o1?: boolean; o2?: boolean; o3?: boolean };
}

/** 'diag' sorts along x - y, so a sweep makes slanted bars (like a candy cane). */
export type SpatialAxis = 'x' | 'y' | 'radial' | 'diag';

export interface ChoreoStep {
  id: string;
  name: string;
  durationS: number;
  /** Crossfade into this step, in ms (WLED transition, sent in 100 ms units). */
  transitionMs: number;
  bri: number;
  /** Per letter instance id; letters missing here use `fallback`. */
  letters: Record<string, SegmentState>;
  fallback: SegmentState;
  /** When set, the whole sign is one segment walked in this spatial order (ledmap1.json). */
  spatial?: { axis: SpatialAxis; reverse: boolean; state: SegmentState };
}

export type SegmentGrouping = 'letter' | 'word' | 'merge';

export interface Choreography {
  steps: ChoreoStep[];
  grouping: SegmentGrouping;
  firstPresetId: number;
  playlistId: number;
  playlistName: string;
  repeat: number;
}

export interface CustomLetter {
  /** Single character used in sign text to place this letter. */
  char: string;
  label: string;
  /** Mesh bytes are kept in IndexedDB under this key (and embedded in saved project files). */
  meshKey: string;
  meshType: 'stl' | 'glb';
  dimensionsMm: { width: number; height: number; depth: number };
  /** Mesh transform applied so the letter is centred on XY with Z = 0 at the rear. */
  offset: Vec3;
  scale: number;
  leds: ManifestLed[];
}

export interface SignProject {
  format: 'wledsign';
  version: 1;
  name: string;
  lines: string[];
  layout: LayoutSettings;
  overrides: Record<string, LetterOverride>;
  hardwareProfileId: HardwareProfile['id'];
  genericChannelCount: number;
  colorOrder: number;
  channels: ChannelConfig[];
  choreo: Choreography;
  customLetters: Record<string, CustomLetter>;
}
