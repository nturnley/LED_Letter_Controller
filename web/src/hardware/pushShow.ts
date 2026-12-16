import { presetsFile, showCommandLines, jsonLine, type ShowCompileResult } from './wledCompiler';
import { setBootPreset, uploadPresets, type BootResult } from './bootPreset';
import { useHardware } from './useHardware';

export interface PushOutcome {
  ok: boolean;
  /** The presets are in the controller's memory (verified for wifi-file, sent for usb). */
  saved: boolean;
  method: 'wifi-file' | 'usb';
  stored: string;
  boot: BootResult;
}

/**
 * Save the show into the controller's memory and make it the power-up show.
 * 1. Preferred: one verified file write over Wi-Fi through the local bridge.
 * 2. Otherwise: send every preset over USB (small pieces, with pauses), then try to set the boot preset.
 * `progress` is called with a human sentence for each stage.
 */
export async function pushShowToController(show: ShowCompileResult, ip: string | undefined, progress: (s: string) => void = () => {}): Promise<PushOutcome> {
  const hw = useHardware.getState();
  const noBoot: BootResult = { ok: false, via: 'none', message: 'Not attempted.' };
  if (ip) {
    progress('Writing every preset to the controller over Wi-Fi…');
    const up = await uploadPresets(ip, presetsFile(show) as Record<string, unknown>, show.playlist.id);
    if (up.reachedBridge) {
      return { ok: up.ok, saved: !!up.boot, method: 'wifi-file', stored: up.message, boot: up.boot ?? noBoot };
    }
  }
  progress(`Sending ${show.presets.length + 1} presets over USB…`);
  const items = showCommandLines(show);
  items.push({ line: jsonLine({ ps: show.playlist.id }), label: 'Starting the show', flash: false });
  const ok = await hw.push(items);
  if (!ok) throw new Error(useHardware.getState().error ?? 'The USB push did not finish');
  progress('Setting the show to start at power-up…');
  const boot = ip ? await setBootPreset(ip, show.playlist.id) : { ok: false, via: 'none' as const, message: 'No Wi-Fi address known yet. Set up Wi-Fi first.' };
  return { ok: boot.ok, saved: true, method: 'usb', stored: 'Sent over USB. Not verified (verification needs the bridge or a Wi-Fi connection).', boot };
}
