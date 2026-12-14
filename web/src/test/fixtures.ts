import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { autoAssignChannels, buildPixelMap, layoutSign, type PixelMap } from '../sign/layout';
import { defaultLayout } from '../state/store';
import type { ChannelConfig, LayoutSettings, LettersManifest, ManifestLetter } from '../types';

export const realManifest = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../public/assets/letters/letters-manifest.json', import.meta.url)), 'utf8'),
) as LettersManifest;

/** A synthetic letter with `n` LEDs in a row, 10 mm apart. */
export function fakeLetter(id: string, n: number): ManifestLetter {
  return {
    id,
    label: `Letter ${id}`,
    glbPath: `assets/letters/${id}.glb`,
    previewPngPath: `assets/letters/previews/${id}.png`,
    dimensionsMm: { width: n * 10, height: 406.4, depth: 25 },
    boundingBox: { min: [-n * 5, -203.2, 0], max: [n * 5, 203.2, 25] },
    holeDiameterMm: 11.9,
    defaultEntryIndex: 0,
    defaultWiringDirection: 'CW',
    leds: Array.from({ length: n }, (_, i) => ({ localIndex: i, position: [i * 10 - n * 5, 0, 1.8], normal: [0, 0, 1], contourGroup: 'outer' })),
  };
}

export function fakeManifest(counts: Record<string, number>): LettersManifest {
  return { version: '1.0.0', units: 'mm', letters: Object.fromEntries(Object.entries(counts).map(([k, n]) => [k, fakeLetter(k, n)])) };
}

export function buildSign(
  lines: string[],
  manifest: LettersManifest,
  opts: { gpios?: number[]; channels?: ChannelConfig[]; layout?: Partial<LayoutSettings> } = {},
): { map: PixelMap; channels: ChannelConfig[] } {
  const layout = layoutSign(lines, { ...defaultLayout(), ...opts.layout }, manifest, {}, {});
  const channels = opts.channels ?? autoAssignChannels(layout.letters, opts.gpios ?? [16, 12, 4, 2]);
  return { map: buildPixelMap(layout.letters, channels, {}), channels };
}
