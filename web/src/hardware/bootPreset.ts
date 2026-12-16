import { isPrivateIp } from '../state/deviceMemory';

export interface BootResult {
  ok: boolean;
  via: 'direct' | 'bridge' | 'none';
  message: string;
}

export function bridgePort(): number {
  const p = Number(typeof localStorage !== 'undefined' ? localStorage.getItem('led-letter-studio:bridge-port') : 0);
  return Number.isInteger(p) && p >= 1024 && p <= 65535 ? p : 8765;
}

/** Tell the controller to start a preset/playlist at every power-on (WLED cfg def.ps). */
export async function setBootPreset(ip: string, ps: number, fetchFn: typeof fetch = fetch): Promise<BootResult> {
  if (!isPrivateIp(ip)) return { ok: false, via: 'none', message: 'The controller has no Wi-Fi address yet. Set up Wi-Fi first.' };
  if (!Number.isInteger(ps) || ps < 1 || ps > 250) return { ok: false, via: 'none', message: 'Bad preset id.' };
  const secure = typeof location !== 'undefined' && location.protocol === 'https:';
  // 1. Straight to the controller (only possible when this page is served over plain http).
  if (!secure) {
    try {
      const r = await fetchFn(`http://${ip}/json/cfg`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ def: { ps, on: true } }), signal: AbortSignal.timeout(6000) });
      if (r.ok) {
        const back = (await (await fetchFn(`http://${ip}/json/cfg`, { signal: AbortSignal.timeout(6000) })).json()) as { def?: { ps?: number } };
        if (back.def?.ps === ps) return { ok: true, via: 'direct', message: `Boot preset ${ps} saved on the controller and read back.` };
      }
    } catch {
      /* fall through to the bridge */
    }
  }
  // 2. Through the local bridge (https pages cannot reach a plain-http LAN address themselves).
  try {
    const r = await fetchFn(`http://127.0.0.1:${bridgePort()}/app/boot-preset`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ip, ps }), signal: AbortSignal.timeout(15000) });
    const j = (await r.json()) as { result?: { verified: boolean; bootPreset: number }; error?: string };
    if (j.result?.verified) return { ok: true, via: 'bridge', message: `Boot preset ${j.result.bootPreset} saved on the controller and read back.` };
    return { ok: false, via: 'bridge', message: j.error ?? 'The bridge could not set the boot preset.' };
  } catch {
    return {
      ok: false,
      via: 'none',
      message: `The show is saved, but this page cannot reach ${ip} to switch on "start at power-up" (browser rule for https pages). Start the local bridge, or in the controller's own page open Config → LED Preferences → "Apply preset at boot" and enter ${ps}.`,
    };
  }
}

export interface PresetUpload {
  ok: boolean;
  /** false when the local bridge could not be reached at all (so the caller can fall back to USB). */
  reachedBridge: boolean;
  message: string;
  boot?: BootResult;
  /** What changed on the controller's outputs / ledmap / project file. */
  wiring?: string;
}

/** Upload presets.json as one verified file write through the local bridge, then set the boot preset. */
export interface WiringPayload {
  outputs: { pin: number; start: number; len: number }[];
  ledmap?: { map: number[] };
  /** Extra files for the controller's flash (custom palettes), e.g. { name: '/palette0.json', json: ... }. */
  files?: { name: string; json: unknown }[];
  bundle?: unknown;
}

export async function uploadPresets(ip: string, presets: Record<string, unknown>, boot: number, fetchFn: typeof fetch = fetch, wiring?: WiringPayload): Promise<PresetUpload> {
  if (!isPrivateIp(ip)) return { ok: false, reachedBridge: false, message: 'No Wi-Fi address known yet.' };
  let j: { result?: { stored: number; verified: boolean; boot?: { bootPreset: number; verified: boolean }; wiring?: { outputs: string; ledmap: string | null; project: string | null; files?: string | null } }; error?: string };
  try {
    const r = await fetchFn(`http://127.0.0.1:${bridgePort()}/app/push-presets`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ip, presets, boot, wiring }), signal: AbortSignal.timeout(40000) });
    j = await r.json();
  } catch {
    return { ok: false, reachedBridge: false, message: 'The local bridge is not running.' };
  }
  if (j.result?.verified) {
    const b = j.result.boot;
    return {
      ok: !!b?.verified,
      reachedBridge: true,
      message: `${j.result.stored} presets stored and read back from the controller.`,
      wiring: j.result.wiring ? [`outputs ${j.result.wiring.outputs}`, j.result.wiring.ledmap && `ledmap ${j.result.wiring.ledmap}`, j.result.wiring.files && `files ${j.result.wiring.files}`, j.result.wiring.project && `project saved (${j.result.wiring.project})`].filter(Boolean).join('; ') : undefined,
      boot: b?.verified ? { ok: true, via: 'bridge', message: `Boot preset ${b.bootPreset} saved on the controller and read back.` } : { ok: false, via: 'bridge', message: 'Presets stored, but the boot preset could not be confirmed.' },
    };
  }
  return { ok: false, reachedBridge: true, message: j.error ?? 'The bridge could not store the presets.' };
}
