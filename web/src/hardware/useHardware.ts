import { create } from 'zustand';
import { engine } from '../sim/engine';
import { runQueue, type QueueItem } from './commandQueue';
import { streamBaud } from './tpm2';
import { DEFAULT_BAUD, serialSupported, Tpm2Streamer, WebSerialManager, type WledInfo } from './webSerial';

export const serial = new WebSerialManager();

let streamer: Tpm2Streamer | null = null;
let pushAbort: AbortController | null = null;

interface HardwareState {
  connected: boolean;
  busy: boolean;
  baud: number;
  info: WledInfo | null;
  state: Record<string, unknown> | null;
  error: string | null;
  log: string[];
  progress: { done: number; total: number; label: string } | null;
  streaming: boolean;
  streamStats: { sent: number; dropped: number };
  flashSettleMs: number;

  connect(): Promise<void>;
  disconnect(): Promise<void>;
  refreshInfo(): Promise<void>;
  push(items: QueueItem[]): Promise<boolean>;
  cancelPush(): void;
  sendLine(line: string): Promise<void>;
  startStream(leds: number, fps: number): Promise<void>;
  stopStream(): Promise<void>;
  setFlashSettle(ms: number): void;
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export const useHardware = create<HardwareState>()((set, get) => {
  const log = (line: string) => set((s) => ({ log: [...s.log.slice(-199), line] }));
  serial.onLine((l) => {
    if (!l.startsWith('{') && !l.includes('IMPROV')) log(`< ${l.slice(0, 200)}`);
  });
  if (serialSupported()) {
    navigator.serial.addEventListener('disconnect', (e) => {
      if ((e.target as SerialPort | null) !== serial.port || !get().connected) return;
      streamer?.stop();
      streamer = null;
      void serial.forget();
      set({ connected: false, streaming: false, info: null, busy: false });
      log('Device unplugged');
    });
  }

  return {
    connected: false,
    busy: false,
    baud: DEFAULT_BAUD,
    info: null,
    state: null,
    error: null,
    log: [],
    progress: null,
    streaming: false,
    streamStats: { sent: 0, dropped: 0 },
    flashSettleMs: 110,

    async connect() {
      set({ busy: true, error: null });
      try {
        await serial.requestAndOpen();
        set({ connected: true, baud: serial.baud });
        log(`Port open at ${serial.baud} baud`);
        await get().refreshInfo();
      } catch (e) {
        if ((e as DOMException)?.name !== 'NotFoundError') set({ error: errText(e) });
      } finally {
        set({ busy: false });
      }
    },

    async disconnect() {
      if (get().streaming) await get().stopStream();
      await serial.forget();
      set({ connected: false, info: null, state: null });
      log('Disconnected');
    },

    async refreshInfo() {
      try {
        const reply = await serial.fetchStateInfo();
        set({ info: reply.info ?? null, state: reply.state ?? null, error: null });
        log(`WLED ${reply.info?.ver ?? '?'} · ${reply.info?.leds?.count ?? '?'} LEDs · max ${reply.info?.leds?.maxseg ?? '?'} segments`);
      } catch (e) {
        set({ error: errText(e) });
        log(`! ${errText(e)}`);
      }
    },

    async push(items) {
      if (get().streaming) await get().stopStream();
      pushAbort = new AbortController();
      set({ busy: true, error: null, progress: { done: 0, total: items.length, label: 'Starting' } });
      try {
        await runQueue(serial, items, {
          flashSettleMs: get().flashSettleMs,
          lineGapMs: 25,
          signal: pushAbort.signal,
          onProgress: (done, total, label) => {
            set({ progress: { done, total, label } });
            if (done < total) log(`> ${label}`);
          },
        });
        log(`Pushed ${items.length} command(s)`);
        return true;
      } catch (e) {
        set({ error: errText(e) });
        log(`! ${errText(e)}`);
        return false;
      } finally {
        pushAbort = null;
        set({ busy: false });
      }
    },

    cancelPush() {
      pushAbort?.abort();
    },

    async sendLine(line) {
      await serial.writeLine(line);
      log(`> ${line.trim().slice(0, 160)}`);
    },

    async startStream(leds, fps) {
      if (get().streaming) return;
      set({ busy: true, error: null });
      try {
        const baud = streamBaud(leds);
        if (baud !== serial.baud) {
          log(`Switching WLED to ${baud} baud`);
          await serial.switchBaud(baud);
        }
        set({ baud: serial.baud });
        streamer = new Tpm2Streamer(
          serial,
          () => engine.frame,
          (e) => {
            set({ streaming: false, error: errText(e) });
            log(`! stream stopped: ${errText(e)}`);
          },
        );
        streamer.start(fps);
        set({ streaming: true });
        log(`Streaming tpm2 at ${fps} fps, ${leds} LEDs`);
        const tick = setInterval(() => {
          if (!streamer?.running) return clearInterval(tick);
          set({ streamStats: { sent: streamer.framesSent, dropped: streamer.framesDropped } });
        }, 500);
      } catch (e) {
        set({ error: errText(e) });
        log(`! ${errText(e)}`);
      } finally {
        set({ busy: false });
      }
    },

    async stopStream() {
      if (!streamer) return;
      set({ busy: true });
      streamer.stop();
      await streamer.drain();
      streamer = null;
      try {
        if (serial.baud !== DEFAULT_BAUD) {
          await serial.switchBaud(DEFAULT_BAUD);
          log(`Back to ${DEFAULT_BAUD} baud`);
        }
      } catch (e) {
        set({ error: errText(e) });
      } finally {
        set({ streaming: false, busy: false, baud: serial.baud });
      }
    },

    setFlashSettle(ms) {
      set({ flashSettleMs: Math.min(Math.max(ms, 75), 500) });
    },
  };
});
