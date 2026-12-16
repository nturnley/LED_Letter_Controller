import { isPrivateIp } from '../state/deviceMemory';
import { bridgePort } from './bootPreset';
import type { WledInfo, WledReply } from './webSerial';

/**
 * Talks to the controller over Wi-Fi, through the local bridge (tools/mcp-bridge):
 *  - JSON commands and readbacks go through the bridge's narrow /app/wled proxy (an https page cannot call a plain-http LAN address),
 *  - live pixels go over a WebSocket to the bridge, which forwards them to the controller as DDP/UDP.
 * It looks like the USB port to the rest of the app (same method names), so every tab works unchanged.
 */
export class NetTransport {
  readonly kind = 'net' as const;
  /** Pixel frames are sent as plain RGB; the bridge wraps them. (USB wraps them as tpm2.) */
  readonly framed = false;
  ip: string | null = null;
  private ws: WebSocket | null = null;
  private wsReady: Promise<WebSocket> | null = null;
  /** Frames the bridge reported forwarding. */
  forwarded = 0;

  get isOpen(): boolean {
    return this.ip !== null;
  }

  private url(path: string): string {
    return `http://127.0.0.1:${bridgePort()}${path}`;
  }

  /** Check the bridge and the controller, then adopt this address. */
  async open(ip: string): Promise<WledInfo> {
    if (!isPrivateIp(ip)) throw new Error('That is not a local network address.');
    this.ip = null;
    const info = (await this.proxy(ip, '/json/info')) as WledInfo;
    this.ip = ip;
    return info;
  }

  close(): void {
    this.ip = null;
    this.closeStream();
  }

  closeStream(): void {
    try {
      this.ws?.close();
    } catch {
      /* already closed */
    }
    this.ws = null;
    this.wsReady = null;
  }

  async proxy(ip: string, path: string, method: 'GET' | 'POST' = 'GET', body?: unknown): Promise<unknown> {
    let r: Response;
    try {
      r = await fetch(this.url('/app/wled'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ip, path, method, body }), signal: AbortSignal.timeout(8000) });
    } catch {
      throw new Error('The local bridge is not running. Start it with: node tools/mcp-bridge/bridge.js serve');
    }
    const j = (await r.json()) as { result?: unknown; error?: string };
    if (j.error) throw new Error(j.error.includes('fetch failed') || j.error.includes('timeout') ? `The controller at ${ip} did not answer.` : j.error);
    return j.result;
  }

  private need(): string {
    if (!this.ip) throw new Error('Not connected to the controller over Wi-Fi.');
    return this.ip;
  }

  async fetchStateInfo(): Promise<WledReply> {
    const ip = this.need();
    const [state, info] = await Promise.all([this.proxy(ip, '/json/state'), this.proxy(ip, '/json/info')]);
    return { state, info } as WledReply;
  }

  async requestJson(line: string): Promise<WledReply> {
    const ip = this.need();
    const obj = JSON.parse(line) as Record<string, unknown>;
    const reply = await this.proxy(ip, '/json/state', 'POST', obj);
    if (obj.v === true) {
      const info = await this.proxy(ip, '/json/info');
      return { state: reply, info } as WledReply;
    }
    return reply as WledReply;
  }

  async writeLine(line: string): Promise<void> {
    await this.requestJson(line.trim());
  }

  private stream(): Promise<WebSocket> {
    const ip = this.need();
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return Promise.resolve(this.ws);
    if (this.wsReady) return this.wsReady;
    this.wsReady = new Promise<WebSocket>((resolve, reject) => {
      let ws: WebSocket;
      try {
        ws = new WebSocket(`ws://127.0.0.1:${bridgePort()}/stream`);
      } catch (e) {
        this.wsReady = null;
        return reject(e);
      }
      ws.binaryType = 'arraybuffer';
      const fail = () => {
        this.wsReady = null;
        if (this.ws === ws) this.ws = null;
        reject(new Error('The local bridge is not running, so live frames cannot be sent.'));
      };
      ws.onopen = () => ws.send(JSON.stringify({ ip }));
      ws.onmessage = (ev) => {
        if (typeof ev.data !== 'string') return;
        const m = JSON.parse(ev.data) as { ready?: boolean; frames?: number; error?: string };
        if (m.ready) {
          this.ws = ws;
          resolve(ws);
        }
        if (typeof m.frames === 'number') this.forwarded = m.frames;
      };
      ws.onerror = fail;
      ws.onclose = () => {
        if (this.ws === ws) this.ws = null;
        this.wsReady = null;
      };
      setTimeout(() => ws.readyState !== WebSocket.OPEN && !this.ws && fail(), 4000);
    });
    return this.wsReady;
  }

  /** One RGB frame (pixel 0 first). A frame is skipped, not queued, if the bridge is behind. */
  async writeBytes(frame: Uint8Array): Promise<void> {
    const ws = await this.stream();
    if (ws.bufferedAmount > 64 * 1024) return;
    ws.send(frame as Uint8Array<ArrayBuffer>);
  }
}

export const net = new NetTransport();
