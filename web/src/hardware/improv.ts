/**
 * Improv Wi-Fi over serial (https://www.improv-wifi.com/serial/). WLED speaks this on its USB
 * serial port, which is how a browser can give a controller its Wi-Fi credentials: WLED's JSON
 * serial API cannot change network settings.
 */

const HEADER = Uint8Array.from([0x49, 0x4d, 0x50, 0x52, 0x4f, 0x56]); // "IMPROV"
const VERSION = 1;

export const PacketType = { CurrentState: 0x01, ErrorState: 0x02, Rpc: 0x03, RpcResult: 0x04 } as const;
export const Command = { WifiSettings: 0x01, Identify: 0x02, GetState: 0x03, GetDeviceInfo: 0x04, GetWifiNetworks: 0x05 } as const;
export const DeviceState = { Ready: 0x01, Authorized: 0x02, Provisioning: 0x03, Provisioned: 0x04 } as const;

const ERROR_TEXT: Record<number, string> = {
  0x01: 'The controller rejected the request (invalid packet).',
  0x02: 'The controller does not support that command.',
  0x03: 'The controller could not join that network. Check the name and password, and that it is a 2.4 GHz network.',
  0x04: 'The controller says it is not authorized (press its button if it asks for one).',
  0xff: 'The controller reported an unknown error.',
};

export interface ImprovPacket {
  type: number;
  data: Uint8Array;
}

function checksum(bytes: Uint8Array): number {
  let sum = 0;
  for (const b of bytes) sum = (sum + b) & 0xff;
  return sum;
}

export function buildPacket(type: number, data: Uint8Array): Uint8Array {
  if (data.length > 255) throw new Error('Improv payload too long');
  const out = new Uint8Array(HEADER.length + 3 + data.length + 1);
  out.set(HEADER, 0);
  out[6] = VERSION;
  out[7] = type;
  out[8] = data.length;
  out.set(data, 9);
  out[out.length - 1] = checksum(out.subarray(0, out.length - 1));
  return out;
}

export function buildRpc(command: number, strings: string[] = []): Uint8Array {
  const enc = new TextEncoder();
  const parts = strings.map((s) => enc.encode(s));
  const body: number[] = [];
  for (const p of parts) {
    if (p.length > 255) throw new Error('Improv string too long');
    body.push(p.length, ...p);
  }
  if (body.length > 253) throw new Error('That network name and password are too long to send');
  return buildPacket(PacketType.Rpc, Uint8Array.from([command, body.length, ...body]));
}

/** Pulls Improv packets out of a byte stream that also carries ordinary WLED text. */
export class ImprovParser {
  private buf: number[] = [];

  push(chunk: Uint8Array): ImprovPacket[] {
    for (const b of chunk) this.buf.push(b);
    const out: ImprovPacket[] = [];
    for (;;) {
      const at = this.findHeader();
      if (at < 0) {
        // keep a possible partial header at the end
        this.buf = this.buf.slice(Math.max(0, this.buf.length - (HEADER.length - 1)));
        return out;
      }
      if (at > 0) this.buf = this.buf.slice(at);
      if (this.buf.length < 9) return out;
      const len = this.buf[8]!;
      const total = 9 + len + 1;
      if (this.buf.length < total) return out;
      const frame = Uint8Array.from(this.buf.slice(0, total));
      if (checksum(frame.subarray(0, total - 1)) === frame[total - 1] && frame[6] === VERSION) {
        out.push({ type: frame[7]!, data: frame.slice(9, 9 + len) });
        this.buf = this.buf.slice(total);
      } else {
        this.buf = this.buf.slice(1); // false header: resync
      }
    }
  }

  private findHeader(): number {
    outer: for (let i = 0; i + HEADER.length <= this.buf.length; i++) {
      for (let j = 0; j < HEADER.length; j++) if (this.buf[i + j] !== HEADER[j]) continue outer;
      return i;
    }
    return -1;
  }
}

/** RPC result data → [command, strings…]. */
export function parseResult(data: Uint8Array): { command: number; strings: string[] } {
  const dec = new TextDecoder();
  const command = data[0] ?? 0;
  const end = Math.min(data.length, 2 + (data[1] ?? 0));
  const strings: string[] = [];
  let i = 2;
  while (i < end) {
    const n = data[i]!;
    strings.push(dec.decode(data.subarray(i + 1, i + 1 + n)));
    i += 1 + n;
  }
  return { command, strings };
}

export interface WifiNetwork {
  ssid: string;
  rssi: number;
  secured: boolean;
}

export interface ImprovTransport {
  onBytes(fn: (bytes: Uint8Array) => void): () => void;
  writeBytes(bytes: Uint8Array): Promise<void>;
}

export interface DeviceInfo {
  firmware: string;
  version: string;
  chip: string;
  name: string;
}

export class ImprovClient {
  constructor(private transport: ImprovTransport) {}

  /** Send one RPC and collect packets until `done` says to stop. */
  private async exchange<T>(
    packet: Uint8Array,
    timeoutMs: number,
    timeoutMessage: string,
    handle: (p: ImprovPacket, finish: (v: T) => void) => void,
  ): Promise<T> {
    const parser = new ImprovParser();
    let off = () => {};
    const result = new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error(timeoutMessage));
      }, timeoutMs);
      const finish = (v: T) => {
        clearTimeout(timer);
        off();
        resolve(v);
      };
      off = this.transport.onBytes((bytes) => {
        for (const p of parser.push(bytes)) {
          if (p.type === PacketType.ErrorState && (p.data[0] ?? 0) !== 0) {
            clearTimeout(timer);
            off();
            reject(new Error(ERROR_TEXT[p.data[0]!] ?? `Controller error ${p.data[0]}`));
            return;
          }
          handle(p, finish);
        }
      });
    });
    try {
      await this.transport.writeBytes(packet);
    } catch (e) {
      off();
      throw e;
    }
    return result;
  }

  async getDeviceInfo(timeoutMs = 3000): Promise<DeviceInfo> {
    return this.exchange<DeviceInfo>(
      buildRpc(Command.GetDeviceInfo),
      timeoutMs,
      'No Improv answer. The controller needs WLED 0.13 or newer, at 115200 baud, not streaming.',
      (p, finish) => {
        if (p.type !== PacketType.RpcResult) return;
        const r = parseResult(p.data);
        if (r.command !== Command.GetDeviceInfo) return;
        finish({ firmware: r.strings[0] ?? '', version: r.strings[1] ?? '', chip: r.strings[2] ?? '', name: r.strings[3] ?? '' });
      },
    );
  }

  /** Networks the controller can hear, strongest first. WLED sends one packet per network. */
  async scan(timeoutMs = 12000): Promise<WifiNetwork[]> {
    const found = new Map<string, WifiNetwork>();
    return this.exchange<WifiNetwork[]>(buildRpc(Command.GetWifiNetworks), timeoutMs, 'The scan timed out.', (p, finish) => {
      if (p.type !== PacketType.RpcResult) return;
      const r = parseResult(p.data);
      if (r.command !== Command.GetWifiNetworks) return;
      if (!r.strings.length) {
        finish([...found.values()].sort((a, b) => b.rssi - a.rssi));
        return;
      }
      const ssid = r.strings[0] ?? '';
      if (!ssid) return;
      const rssi = Number(r.strings[1]);
      const prev = found.get(ssid);
      if (!prev || rssi > prev.rssi) found.set(ssid, { ssid, rssi: Number.isFinite(rssi) ? rssi : -100, secured: (r.strings[2] ?? '').toUpperCase() !== 'NO' });
    });
  }

  /** Give the controller Wi-Fi credentials. Resolves with the address(es) it reports once joined. */
  async provision(ssid: string, password: string, onState?: (s: 'connecting' | 'connected') => void, timeoutMs = 45000): Promise<string[]> {
    if (!ssid) throw new Error('Enter the network name');
    return this.exchange<string[]>(
      buildRpc(Command.WifiSettings, [ssid, password]),
      timeoutMs,
      'The controller did not report back. It may still have joined: check your router, or reconnect and refresh.',
      (p, finish) => {
        if (p.type === PacketType.CurrentState && p.data[0] === DeviceState.Provisioning) onState?.('connecting');
        if (p.type === PacketType.CurrentState && p.data[0] === DeviceState.Provisioned) onState?.('connected');
        if (p.type === PacketType.RpcResult) {
          const r = parseResult(p.data);
          if (r.command === Command.WifiSettings) finish(r.strings);
        }
      },
    );
  }

  async identify(): Promise<void> {
    await this.transport.writeBytes(buildRpc(Command.Identify));
  }
}
