/**
 * Remembers the controller's Wi-Fi address between visits, in a cookie (plus localStorage as a backup
 * for browsers that block cookies). Only private LAN addresses are ever stored.
 */
export interface RememberedController {
  ip: string;
  name?: string;
  mac?: string;
  at: string;
}

const NAME = 'led_controller';
const LS = 'led-letter-studio:controller';
const YEAR = 60 * 60 * 24 * 365;

export function isPrivateIp(ip: unknown): ip is string {
  if (typeof ip !== 'string') return false;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number) as [number, number, number, number];
  if ([a, b, c, d].some((x) => x > 255)) return false;
  if (a === 0 && b === 0) return false; // 0.0.0.0 = not on Wi-Fi
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

function readCookie(): string | null {
  if (typeof document === 'undefined') return null;
  const hit = document.cookie.split('; ').find((c) => c.startsWith(`${NAME}=`));
  return hit ? decodeURIComponent(hit.slice(NAME.length + 1)) : null;
}

function parse(raw: string | null): RememberedController | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<RememberedController>;
    if (!isPrivateIp(v.ip)) return null;
    return { ip: v.ip, name: typeof v.name === 'string' ? v.name.slice(0, 40) : undefined, mac: typeof v.mac === 'string' ? v.mac.slice(0, 20) : undefined, at: typeof v.at === 'string' ? v.at : '' };
  } catch {
    return null;
  }
}

export function loadController(): RememberedController | null {
  let ls: string | null = null;
  try {
    ls = localStorage.getItem(LS);
  } catch {
    /* storage blocked */
  }
  return parse(readCookie()) ?? parse(ls);
}

/** Save the address. Returns false (and stores nothing) for anything that is not a private LAN IP. */
export function rememberController(c: { ip: string; name?: string; mac?: string }): boolean {
  if (!isPrivateIp(c.ip)) return false;
  const value = JSON.stringify({ ip: c.ip, name: c.name, mac: c.mac, at: new Date().toISOString() });
  try {
    document.cookie = `${NAME}=${encodeURIComponent(value)}; Max-Age=${YEAR}; Path=/; SameSite=Strict${location.protocol === 'https:' ? '; Secure' : ''}`;
  } catch {
    /* cookies blocked */
  }
  try {
    localStorage.setItem(LS, value);
  } catch {
    /* storage blocked */
  }
  for (const f of listeners) f();
  return true;
}

const listeners = new Set<() => void>();
/** Called whenever a controller address is saved. */
export function onRemembered(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function forgetController(): void {
  try {
    document.cookie = `${NAME}=; Max-Age=0; Path=/; SameSite=Strict`;
    localStorage.removeItem(LS);
  } catch {
    /* ignore */
  }
}

export type Reach = 'unknown' | 'reachable' | 'blocked' | 'unreachable';

/**
 * Try the remembered address over HTTP. An https page cannot call a plain-http LAN address (the browser blocks
 * it as mixed content), so "blocked" is a normal answer there; USB and the bridge still work.
 */
export async function probeController(ip: string, timeoutMs = 2500): Promise<Reach> {
  if (!isPrivateIp(ip)) return 'unreachable';
  if (typeof location !== 'undefined' && location.protocol === 'https:') return 'blocked';
  try {
    const r = await fetch(`http://${ip}/json/info`, { signal: AbortSignal.timeout(timeoutMs) });
    return r.ok ? 'reachable' : 'unreachable';
  } catch {
    return 'unreachable';
  }
}
