import { isPrivateIp } from '../state/deviceMemory';

export interface BootResult {
  ok: boolean;
  via: 'direct' | 'bridge' | 'none';
  message: string;
}

function bridgePort(): number {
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
