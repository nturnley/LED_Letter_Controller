import { candyPaletteFile, ledmapFile, presetsFile, usesCustomPalette, showCommandLines, jsonLine, type ShowCompileResult } from './wledCompiler';
import { setBootPreset, uploadPresets, type BootResult, type WiringPayload } from './bootPreset';
import { useHardware } from './useHardware';
import { logActivity } from '../state/activity';
import { useStudio } from '../state/store';
import type { SignModel } from '../state/useSignModel';
import { useCustomPatterns } from '../sim/customPatterns';

/** The project and custom patterns, as stored on the controller's flash next to the show. */
export function bundleNow(): unknown {
  return { format: 'led-letter-bundle', version: 1, savedAt: new Date().toISOString(), project: useStudio.getState().project, patterns: useCustomPatterns.getState().specs };
}

export interface PushOutcome {
  ok: boolean;
  /** The presets are in the controller's memory (verified for wifi-file, sent for usb). */
  saved: boolean;
  method: 'wifi-file' | 'usb';
  stored: string;
  boot: BootResult;
  /** What was written to the controller's outputs, ledmap and project file (only possible through the bridge). */
  wiring: string;
}

/**
 * Save the show into the controller's memory and make it the power-up show.
 * 1. Preferred: one verified file write over Wi-Fi through the local bridge.
 * 2. Otherwise: send every preset over USB (small pieces, with pauses), then try to set the boot preset.
 * `progress` is called with a human sentence for each stage.
 */
/** What the controller needs to match the sign model: output pins/lengths, the spatial ledmap, and the project itself. */
export function buildWiring(model: SignModel, show: ShowCompileResult, bundle: unknown): WiringPayload {
  const choreo = useStudio.getState().project.choreo;
  const outputs = model.map.channels.filter((c) => c.count > 0).map((c) => ({ pin: c.gpio, start: c.start, len: c.count }));
  const first = useStudio.getState().project.choreo.steps.find((s) => s.spatial)?.spatial;
  const files = usesCustomPalette(choreo) ? [{ name: '/palette0.json', json: candyPaletteFile() }] : [];
  return { outputs, ...(show.usesLedmap && first ? { ledmap: ledmapFile(model.map, first.axis, first.reverse) } : {}), ...(files.length ? { files } : {}), bundle };
}

export async function pushShowToController(show: ShowCompileResult, ip: string | undefined, progress: (s: string) => void = () => {}, wiring?: WiringPayload): Promise<PushOutcome> {
  const hw = useHardware.getState();
  const say = progress;
  progress = (s) => {
    logActivity('push', s);
    say(s);
  };
  logActivity('push', `Push started: ${show.presets.length} presets, ip ${ip ?? 'none'}, ${wiring ? `outputs ${wiring.outputs.map((o) => o.len).join('/')}` : 'no wiring'}`);
  const noBoot: BootResult = { ok: false, via: 'none', message: 'Not attempted.' };
  if (ip) {
    progress('Writing every preset to the controller over Wi-Fi…');
    const up = await uploadPresets(ip, presetsFile(show) as Record<string, unknown>, show.playlist.id, fetch, wiring);
    logActivity('push', `Bridge upload: ${up.reachedBridge ? (up.ok ? 'ok' : 'failed') : 'bridge not reachable'} — ${up.message}`);
    if (up.reachedBridge) {
      return { ok: up.ok, saved: !!up.boot, method: 'wifi-file', stored: up.message, boot: up.boot ?? noBoot, wiring: up.wiring ?? (up.ok ? 'Not changed.' : 'Not applied.') };
    }
  }
  progress(`Sending ${show.presets.length + 1} presets over USB…`);
  const items = showCommandLines(show);
  items.push({ line: jsonLine({ ps: show.playlist.id }), label: 'Starting the show', flash: false });
  const ok = await hw.push(items);
  if (!ok) throw new Error(useHardware.getState().error ?? 'The USB push did not finish');
  progress('Setting the show to start at power-up…');
  const boot = ip ? await setBootPreset(ip, show.playlist.id) : { ok: false, via: 'none' as const, message: 'No Wi-Fi address known yet. Set up Wi-Fi first.' };
  return { ok: boot.ok, saved: true, method: 'usb', stored: 'Sent over USB. Not verified (verification needs the bridge or a Wi-Fi connection).', boot, wiring: 'NOT applied: the output layout and wiring can only be sent through the local bridge. Start it and push again.' };
}
