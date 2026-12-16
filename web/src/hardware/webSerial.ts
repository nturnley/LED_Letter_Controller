import { BAUD_COMMANDS, tpm2Packet } from './tpm2';
import type { LineWriter } from './commandQueue';

export const DEFAULT_BAUD = 115200;
export const BAUD_CHOICES = [115200, 230400, 460800, 921600] as const;
const BAUD_KEY = 'led-letter-studio:baud';

/** Speed this page opens the USB port at. Must match the controller's own serial speed (WLED hw.baud). */
export function preferredBaud(): number {
  try {
    const v = Number(localStorage.getItem(BAUD_KEY));
    return (BAUD_CHOICES as readonly number[]).includes(v) ? v : DEFAULT_BAUD;
  } catch {
    return DEFAULT_BAUD;
  }
}

export function setPreferredBaud(v: number): void {
  if (!(BAUD_CHOICES as readonly number[]).includes(v)) throw new Error(`baud must be one of ${BAUD_CHOICES.join(', ')}`);
  localStorage.setItem(BAUD_KEY, String(v));
}

export function serialSupported(): boolean {
  return typeof navigator !== 'undefined' && 'serial' in navigator;
}

/**
 * Splits decoded text into lines. WLED does not always end its JSON replies with a newline,
 * so a top-level JSON object is also emitted as soon as its closing brace arrives.
 */
export class JsonLineTransformer implements Transformer<string, string> {
  private buf = '';
  private depth = 0;
  private inString = false;
  private escaped = false;

  transform(chunk: string, controller: TransformStreamDefaultController<string>): void {
    for (const ch of chunk) {
      if (ch === '\n' && this.depth === 0) {
        const line = this.buf.replace(/\r$/, '');
        if (line.trim()) controller.enqueue(line);
        this.buf = '';
        continue;
      }
      this.buf += ch;
      if (this.inString) {
        if (this.escaped) this.escaped = false;
        else if (ch === '\\') this.escaped = true;
        else if (ch === '"') this.inString = false;
        continue;
      }
      if (ch === '"' && this.depth > 0) this.inString = true;
      else if (ch === '{') this.depth++;
      else if (ch === '}' && this.depth > 0) {
        this.depth--;
        if (this.depth === 0) {
          const start = this.buf.indexOf('{');
          const pre = this.buf.slice(0, start).trim();
          if (pre) controller.enqueue(pre);
          controller.enqueue(this.buf.slice(start));
          this.buf = '';
        }
      }
    }
  }

  flush(controller: TransformStreamDefaultController<string>): void {
    if (this.buf.trim()) controller.enqueue(this.buf);
  }
}

export interface WledInfo {
  ver?: string;
  name?: string;
  ip?: string;
  mac?: string;
  wifi?: { bssid?: string; rssi?: number; signal?: number; channel?: number };
  leds?: { count?: number; maxseg?: number; seglc?: number[]; lc?: number; pwr?: number; maxpwr?: number; fps?: number; rgbw?: boolean };
  freeheap?: number;
  uptime?: number;
  live?: boolean;
  lm?: string;
  lip?: string;
  brand?: string;
  product?: string;
  cn?: string;
  arch?: string;
  [k: string]: unknown;
}

export interface WledReply {
  state?: Record<string, unknown>;
  info?: WledInfo;
}

type LineListener = (line: string) => void;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Owns one SerialPort: open/close at a baud, line-based reads, line and binary writes. */
export class WebSerialManager implements LineWriter {
  port: SerialPort | null = null;
  baud = preferredBaud();
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private readLoop: Promise<void> | null = null;
  private listeners = new Set<LineListener>();
  private byteListeners = new Set<(bytes: Uint8Array) => void>();
  private closing = false;
  /** Called when the read side ends without close() being asked for (unplugged, reset, error). */
  onEnd: ((why: string) => void) | null = null;
  private encoder = new TextEncoder();
  private writing: Promise<void> = Promise.resolve();

  onLine(fn: LineListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Raw bytes as they arrive, for binary protocols such as Improv. */
  onBytes(fn: (bytes: Uint8Array) => void): () => void {
    this.byteListeners.add(fn);
    return () => this.byteListeners.delete(fn);
  }

  get isOpen(): boolean {
    return !!this.port?.readable;
  }

  async requestAndOpen(): Promise<void> {
    if (!serialSupported()) throw new Error('Web Serial is not available in this browser');
    const port = await navigator.serial.requestPort();
    this.port = port;
    await this.open(preferredBaud());
  }

  /** Reopen a port the browser already granted earlier; needs no click. */
  async openGranted(): Promise<void> {
    if (!serialSupported()) throw new Error('Web Serial is not available in this browser');
    if (this.isOpen) return;
    if (!this.port) {
      const ports = await navigator.serial.getPorts();
      if (!ports.length) throw new Error('No serial port has been granted to this page yet. Press Connect once in the app.');
      this.port = ports[0]!;
    }
    await this.open(preferredBaud());
  }

  async open(baud: number): Promise<void> {
    if (!this.port) throw new Error('no port selected');
    this.closing = false;
    await this.port.open({ baudRate: baud, dataBits: 8, stopBits: 1, parity: 'none', bufferSize: 65536 });
    // Keep EN/IO0 released so opening the port does not reset or bootload the ESP32.
    try {
      await this.port.setSignals({ dataTerminalReady: false, requestToSend: false });
    } catch {
      /* some adapters do not support control signals */
    }
    this.baud = baud;
    this.startReading();
  }

  private startReading(): void {
    const reader = this.port!.readable!.getReader();
    this.reader = reader;
    const decoder = new TextDecoder();
    const lines = new JsonLineTransformer();
    const sink = {
      enqueue: (line: string) => {
        for (const fn of this.listeners) fn(line);
      },
    } as TransformStreamDefaultController<string>;
    this.readLoop = (async () => {
      let why = 'the port stream ended';
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (!value) continue;
          for (const fn of this.byteListeners) fn(value);
          lines.transform(decoder.decode(value, { stream: true }), sink);
        }
      } catch (e) {
        why = e instanceof Error ? e.message : String(e);
      } finally {
        try {
          reader.releaseLock();
        } catch {
          /* already released */
        }
        if (!this.closing) this.onEnd?.(why);
      }
    })();
  }

  async close(): Promise<void> {
    if (!this.port) return;
    this.closing = true;
    await this.writing.catch(() => undefined);
    try {
      await this.reader?.cancel();
    } catch {
      /* already closed */
    }
    await this.readLoop;
    this.reader = null;
    this.readLoop = null;
    try {
      await this.port.close();
    } catch {
      /* already closed */
    }
  }

  async forget(): Promise<void> {
    await this.close();
    this.port = null;
  }

  private async write(bytes: Uint8Array): Promise<void> {
    const job = this.writing.then(async () => {
      const writable = this.port?.writable;
      if (!writable) throw new Error('serial port is not open');
      const writer = writable.getWriter();
      try {
        await writer.ready;
        await writer.write(bytes);
        await writer.ready; // drained into the OS buffer
      } finally {
        writer.releaseLock();
      }
    });
    this.writing = job.catch(() => undefined);
    return job;
  }

  /**
   * Long JSON lines are sent in small pieces. WLED's serial buffer is only 256 bytes and it stops reading while it
   * writes flash, so a big line sent in one go loses bytes and the rest is then read as stray commands.
   */
  async writeLine(line: string): Promise<void> {
    const bytes = this.encoder.encode(line);
    const CHUNK = 96;
    if (bytes.length <= 160) return this.write(bytes);
    for (let i = 0; i < bytes.length; i += CHUNK) {
      await this.write(bytes.subarray(i, i + CHUNK));
      await sleep(Math.ceil((CHUNK * 10 * 1000) / this.baud) + 6);
    }
  }

  writeBytes(bytes: Uint8Array): Promise<void> {
    return this.write(bytes);
  }

  /** Send a JSON line and wait for the next JSON object reply. */
  async requestJson(line: string, timeoutMs = 2500): Promise<WledReply> {
    let off = () => {};
    const reply = new Promise<WledReply>((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error('controller did not answer (is WLED running at 115200 baud?)'));
      }, timeoutMs);
      off = this.onLine((l) => {
        if (!l.startsWith('{')) return;
        try {
          const obj = JSON.parse(l) as WledReply;
          if (obj.info || obj.state) {
            clearTimeout(timer);
            off();
            resolve(obj);
          }
        } catch {
          /* partial or non-JSON output */
        }
      });
    });
    await this.writeLine(line);
    return reply;
  }

  /** Ask WLED for state + info, retrying while it boots. */
  async fetchStateInfo(attempts = 3): Promise<WledReply> {
    let last: unknown;
    for (let i = 0; i < attempts; i++) {
      try {
        return await this.requestJson('{"v":true}\n');
      } catch (e) {
        last = e;
        await sleep(400);
      }
    }
    throw last instanceof Error ? last : new Error(String(last));
  }

  /** Switch WLED and this port to another baud using WLED's single-byte command. */
  async switchBaud(target: number): Promise<void> {
    if (target === this.baud) return;
    const cmd = BAUD_COMMANDS[target];
    if (cmd === undefined) throw new Error(`WLED has no runtime command for ${target} baud`);
    await this.writeBytes(Uint8Array.of(cmd));
    await sleep(80);
    await this.close();
    await this.open(target);
    await sleep(50);
  }
}

/** Streams frames as tpm2 packets at a fixed rate, dropping a frame if the port is busy. */
export class Tpm2Streamer {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  private packet: Uint8Array | null = null;
  framesSent = 0;
  framesDropped = 0;
  bytesSent = 0;
  /** Time each write took to reach the OS buffer; a slow link shows up here first. */
  avgWriteMs = 0;
  maxWriteMs = 0;
  startedAt = 0;

  constructor(
    private serial: { writeBytes(b: Uint8Array): Promise<void>; framed?: boolean },
    private getFrame: () => Uint8Array,
    private onError: (e: unknown) => void,
  ) {}

  get running(): boolean {
    return this.timer !== null;
  }

  start(fps: number): void {
    this.stop();
    this.startedAt = performance.now();
    this.timer = setInterval(() => {
      if (this.busy) {
        this.framesDropped++;
        return;
      }
      const frame = this.getFrame();
      // USB wraps the frame as tpm2; the Wi-Fi link sends it plain and the bridge turns it into DDP.
      this.packet = this.serial.framed === false ? frame : tpm2Packet(frame, this.packet ?? undefined);
      this.busy = true;
      const began = performance.now();
      const bytes = this.packet.length;
      this.serial
        .writeBytes(this.packet)
        .then(() => {
          const ms = performance.now() - began;
          this.framesSent++;
          this.bytesSent += bytes;
          this.avgWriteMs = this.framesSent === 1 ? ms : this.avgWriteMs * 0.9 + ms * 0.1;
          this.maxWriteMs = Math.max(this.maxWriteMs, ms);
        })
        .catch((e) => {
          this.stop();
          this.onError(e);
        })
        .finally(() => {
          this.busy = false;
        });
    }, 1000 / fps);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async drain(): Promise<void> {
    while (this.busy) await sleep(5);
  }
}
