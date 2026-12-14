import type { HardwareProfile } from '../types';

export const GLEDOPTO_ELITE_4CH: HardwareProfile = {
  id: 'gledopto-elite-4ch',
  name: 'GLEDOPTO Elite 4-Channel (GL-C-618WL / 4D-EXMU)',
  channelCount: 4,
  gpios: [16, 12, 4, 2],
  relay: { pin: 18, inverted: true },
  buttons: [17, 13],
  mic: { sd: 32, ws: 15 },
  colorOrder: 1,
  ledType: 22,
  ampsPerPixel: 0.022,
  maxSegments: 32,
};

/** Common ESP32 GPIOs usable for LED data, in the order offered for 1..8 outputs. */
const GENERIC_GPIOS = [16, 17, 18, 19, 21, 22, 23, 25];

export function genericProfile(channelCount: number): HardwareProfile {
  const n = Math.min(Math.max(Math.round(channelCount), 1), 8);
  return {
    id: 'generic-esp32',
    name: `Generic ESP32 WLED (${n} output${n > 1 ? 's' : ''})`,
    channelCount: n,
    gpios: GENERIC_GPIOS.slice(0, n),
    buttons: [0],
    colorOrder: 1,
    ledType: 22,
    ampsPerPixel: 0.022,
    maxSegments: 32,
  };
}

export function resolveProfile(id: HardwareProfile['id'], genericCount: number, colorOrder: number): HardwareProfile {
  const base = id === 'generic-esp32' ? genericProfile(genericCount) : GLEDOPTO_ELITE_4CH;
  return { ...base, colorOrder };
}

export const COLOR_ORDERS = ['GRB', 'RGB', 'BRG', 'RBG', 'BGR', 'GBR'] as const;
