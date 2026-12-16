import { create } from 'zustand';
import { engine } from '../sim/engine';
import { runQueue, type QueueItem } from './commandQueue';
import { HealthTracker, type HealthSample, type HealthStatus } from './health';
import { tpm2Packet } from './tpm2';
import { isPrivateIp, rememberController } from '../state/deviceMemory';
import { net } from './netLink';
import { preferredBaud, serialSupported, Tpm2Streamer, WebSerialManager, type WledInfo, type WledReply } from './webSerial';

export const serial = new WebSerialManager();

type Link = 'usb' | 'net';
let linkMode: Link = 'usb';
/** The active way to reach the controller: the USB port or the Wi-Fi link through the bridge. */
function tx() {
  return linkMode === 'net' ? net : serial;
}
/** Bytes per second the active link can carry (USB is limited by its baud; Wi-Fi is not the bottleneck). */
export function linkBytesPerSec(): number {
  return linkMode === 'net' ? 400_000 : serial.baud / 10;
}

let streamer: Tpm2Streamer | null = null;
let pushAbort: AbortController | null = null;
let streamFps = 30;
const tracker = new HealthTracker();
let healthTimer: ReturnType<typeof setInterval> | null = null;
let lastProbeAt = 0;
let probing = false;
let recovering = false;
let lastStream: { leds: number; fps: number; getFrame?: () => Uint8Array; opts?: { escalate?: boolean } } | null = null;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let streamGetFrame: (() => Uint8Array) | null = null;

interface HardwareState {
  connected: boolean;
  /** How the app reaches the controller: Wi-Fi (through the bridge) or USB. */
  mode: Link | null;
  busy: boolean;
  baud: number;
  info: WledInfo | null;
  state: Record<string, unknown> | null;
  error: string | null;
  log: string[];
  progress: { done: number; total: number; label: string } | null;
  streaming: boolean;
  streamStats: { sent: number; dropped: number; bytes: number; avgMs: number; maxMs: number; fps: number };
  readbacks: { at: number; info: WledInfo | null; state: Record<string, unknown> | null }[];
  flashSettleMs: number;
  health: { status: HealthStatus; reason: string; restarts: number; okProbes: number; failedProbes: number; recoveries: number; lastOkAt: number; recovering: boolean };
  autoRecover: boolean;
  setAutoRecover(v: boolean): void;
  /** Probe the controller now (pauses the stream for a moment). */
  probeNow(): Promise<void>;
  /** Reopen the USB port (resets most ESP32 boards) and resume streaming if it was running. */
  recover(): Promise<void>;

  connect(): Promise<void>;
  /** Reach the controller over Wi-Fi through the local bridge (no USB). */
  connectNet(ip: string): Promise<void>;
  /** Reopen the already-granted port without a click (used by the remote link). */
  reconnect(): Promise<void>;
  disconnect(): Promise<void>;
  refreshInfo(): Promise<void>;
  push(items: QueueItem[]): Promise<boolean>;
  cancelPush(): void;
  sendLine(line: string): Promise<void>;
  /**
   * `escalate: false` keeps the current baud. Switching baud means reopening the port, and on boards
   * whose USB chip drives EN/IO0 that resets the ESP32 back to 115200, which kills the stream.
   */
  startStream(leds: number, fps: number, getFrame?: () => Uint8Array, opts?: { escalate?: boolean }): Promise<void>;
  /** Send one JSON line and return the reply, pausing the tpm2 stream around it if needed. */
  request(line: string, opts?: { quiet?: boolean }): Promise<WledReply>;
  readback(): Promise<void>;
  /** Write a one-off tpm2 frame (e.g. all black over the whole strip). */
  sendFrame(rgb: Uint8Array): Promise<void>;
  stopStream(): Promise<void>;
  setFlashSettle(ms: number): void;
}

/** Remember the controller's Wi-Fi address whenever it reports one. */
function noteInfo(info: WledInfo | null | undefined): void {
  if (info && isPrivateIp(info.ip)) rememberController({ ip: info.ip, name: info.name, mac: info.mac });
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export const useHardware = create<HardwareState>()((set, get) => {
  const log = (line: string) => set((s) => ({ log: [...s.log.slice(-199), line] }));
  const publishHealth = () =>
    set({
      health: {
        status: tracker.status,
        reason: tracker.reason,
        restarts: tracker.restarts,
        okProbes: tracker.okProbes,
        failedProbes: tracker.failedProbes,
        recoveries: tracker.recoveries,
        lastOkAt: tracker.lastOkAt,
        recovering,
      },
    });

  const runProbe = async () => {
    const s = get();
    if (!s.connected || s.busy || recovering || probing) return;
    probing = true;
    lastProbeAt = Date.now();
    const streaming = !!streamer?.running;
    let sample: HealthSample;
    try {
      const r = await get().request('{"v":true}', { quiet: true });
      sample = { ok: true, live: r.info?.live, uptime: r.info?.uptime };
      // A good reply clears the earlier "not answering" banner.
      set((st) => ({ info: r.info ?? st.info, state: r.state ?? st.state, error: st.error && /not answering/.test(st.error) ? null : st.error }));
      noteInfo(r.info);
    } catch {
      sample = { ok: false };
    } finally {
      probing = false;
    }
    for (const ev of tracker.record(sample, streaming, Date.now())) {
      if (ev.kind === 'restarted') log(`! Controller restarted on its own (uptime ${ev.from}s → ${ev.to}s). Suspect power.`);
      if (ev.kind === 'lost') log('! Controller stopped answering');
      if (ev.kind === 'recovered') log('Controller is responding again');
    }
    publishHealth();
    if (linkMode === 'net') {
      if (tracker.needsRecovery()) set({ error: 'The controller is not answering over Wi-Fi. Check its power and that the bridge is running.' });
    } else if (tracker.needsRecovery() && get().autoRecover && tracker.canAttemptRecovery(Date.now())) await get().recover();
    else if (linkMode === 'usb' && tracker.needsRecovery() && !tracker.canAttemptRecovery(Date.now())) {
      set({ error: 'The controller keeps hanging and automatic recovery gave up. Power-cycle it (unplug USB and power for 10 s), check the supply, then Connect again.' });
    }
  };
  const startHealth = () => {
    tracker.forget();
    publishHealth();
    if (healthTimer) clearInterval(healthTimer);
    healthTimer = setInterval(() => {
      const every = streamer?.running ? 6000 : 8000;
      if (Date.now() - lastProbeAt >= every) void runProbe();
    }, 1000);
    lastProbeAt = Date.now();
  };
  const stopHealth = () => {
    if (healthTimer) clearInterval(healthTimer);
    healthTimer = null;
    tracker.disconnected();
    publishHealth();
  };
  serial.onLine((l) => {
    if (!l.startsWith('{') && !l.includes('IMPROV')) log(`< ${l.slice(0, 200)}`);
  });
  serial.onEnd = (why) => log(`! serial read ended: ${why}`);
  if (serialSupported()) {
    navigator.serial.addEventListener('disconnect', (e) => {
      if ((e.target as SerialPort | null) !== serial.port || !get().connected || linkMode !== 'usb') return;
      streamer?.stop();
      streamer = null;
      lastStream = null;
      stopHealth();
      void serial.forget();
      set({ connected: false, streaming: false, info: null, busy: false });
      log('Device unplugged');
    });
  }

  return {
    connected: false,
    mode: null,
    busy: false,
    baud: preferredBaud(),
    info: null,
    state: null,
    error: null,
    log: [],
    progress: null,
    streaming: false,
    streamStats: { sent: 0, dropped: 0, bytes: 0, avgMs: 0, maxMs: 0, fps: 0 },
    readbacks: [],
    flashSettleMs: 110,
    health: { status: 'disconnected', reason: 'USB port closed', restarts: 0, okProbes: 0, failedProbes: 0, recoveries: 0, lastOkAt: 0, recovering: false },
    autoRecover: true,
    setAutoRecover: (v) => set({ autoRecover: v }),
    probeNow: () => runProbe(),
    async recover() {
      if (recovering || !get().connected || linkMode !== 'usb') return;
      recovering = true;
      tracker.noteRecoveryAttempt(Date.now());
      const resume = streamer?.running ? lastStream : null;
      log('Recovering: reopening the USB port (this resets most ESP32 boards)');
      publishHealth();
      set({ busy: true });
      try {
        if (streamer) {
          streamer.stop();
          await streamer.drain();
          streamer = null;
          set({ streaming: false });
        }
        await serial.close();
        await sleep(400);
        await serial.open(preferredBaud());
        set({ baud: serial.baud });
        await sleep(2500);
        await get().refreshInfo();
        tracker.forget();
        set({ busy: false });
        recovering = false;
        if (resume) await get().startStream(resume.leds, resume.fps, resume.getFrame, resume.opts);
        log('Recovery finished');
      } catch (e) {
        set({ error: `Recovery failed: ${errText(e)}` });
        log(`! recovery failed: ${errText(e)}`);
      } finally {
        recovering = false;
        set({ busy: false });
        lastProbeAt = Date.now();
        publishHealth();
      }
    },

    async connect() {
      set({ busy: true, error: null });
      try {
        await serial.requestAndOpen();
        linkMode = 'usb';
        set({ connected: true, mode: 'usb', baud: serial.baud });
        log(`Port open at ${serial.baud} baud`);
        await get().refreshInfo();
        startHealth();
      } catch (e) {
        if ((e as DOMException)?.name !== 'NotFoundError') set({ error: errText(e) });
      } finally {
        set({ busy: false });
      }
    },

    async connectNet(ip) {
      if (get().connected && linkMode === 'net' && net.ip === ip) return;
      set({ busy: true, error: null });
      try {
        if (get().connected && linkMode === 'usb') await get().disconnect();
        const info = await net.open(ip);
        linkMode = 'net';
        set({ connected: true, mode: 'net', baud: 0, info });
        log(`Connected over Wi-Fi to ${ip} (through the local bridge)`);
        await get().refreshInfo();
        startHealth();
      } catch (e) {
        set({ error: errText(e) });
        log(`! ${errText(e)}`);
        throw e;
      } finally {
        set({ busy: false });
      }
    },

    async reconnect() {
      if (get().connected && tx().isOpen) return;
      set({ busy: true, error: null });
      try {
        await serial.openGranted();
        linkMode = 'usb';
        set({ connected: true, mode: 'usb', baud: serial.baud });
        log(`Port reopened at ${serial.baud} baud`);
        await get().refreshInfo();
        startHealth();
      } catch (e) {
        set({ error: errText(e) });
        throw e;
      } finally {
        set({ busy: false });
      }
    },

    async disconnect() {
      if (get().streaming) await get().stopStream();
      if (linkMode === 'net') net.close();
      else await serial.forget();
      lastStream = null;
      stopHealth();
      set({ connected: false, mode: null, info: null, state: null });
      log('Disconnected');
    },

    async refreshInfo() {
      try {
        const reply = await tx().fetchStateInfo();
        set({ info: reply.info ?? null, state: reply.state ?? null, error: null });
        noteInfo(reply.info);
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
        await runQueue(tx(), items, {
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
      await tx().writeLine(line);
      log(`> ${line.trim().slice(0, 160)}`);
    },

    async request(line, opts) {
      const resume = !!streamer?.running;
      if (resume) {
        streamer!.stop();
        await streamer!.drain();
      }
      try {
        if (!opts?.quiet) log(`> ${line.trim().slice(0, 160)}`);
        return await tx().requestJson(line.endsWith('\n') ? line : `${line}\n`, 3000);
      } finally {
        if (resume && streamer) streamer.start(streamFps);
      }
    },

    async readback() {
      set({ error: null });
      try {
        const reply = await get().request('{"v":true}');
        set((s) => ({
          info: reply.info ?? s.info,
          state: reply.state ?? s.state,
          readbacks: [...s.readbacks.slice(-19), { at: Date.now(), info: reply.info ?? null, state: reply.state ?? null }],
        }));
      } catch (e) {
        set({ error: errText(e) });
        log(`! ${errText(e)}`);
      }
    },

    async sendFrame(rgb) {
      if (linkMode === 'net') await net.writeBytes(rgb);
      else await serial.writeBytes(tpm2Packet(rgb));
    },

    async startStream(leds, fps, getFrame, opts) {
      if (get().streaming) return;
      set({ busy: true, error: null });
      try {
        // Never switch baud while streaming: reopening the port resets most ESP32 boards and kills the stream.
        // Fast signs use a faster controller serial speed (hw.baud) chosen up front instead.
        set({ baud: linkMode === 'usb' ? serial.baud : 0 });
        streamFps = fps;
        streamGetFrame = getFrame ?? null;
        lastStream = { leds, fps, getFrame, opts };
        streamer = new Tpm2Streamer(
          tx(),
          () => (streamGetFrame ? streamGetFrame() : engine.frame),
          (e) => {
            set({ streaming: false, error: errText(e) });
            log(`! stream stopped: ${errText(e)}`);
          },
        );
        streamer.start(fps);
        set({ streaming: true });
        log(`Streaming ${linkMode === 'net' ? 'over Wi-Fi (DDP)' : 'tpm2 over USB'} at ${fps} fps, ${leds} LEDs`);
        let lastSent = 0;
        let lastAt = performance.now();
        const tick = setInterval(() => {
          if (!streamer?.running) return clearInterval(tick);
          const now = performance.now();
          const rate = ((streamer.framesSent - lastSent) * 1000) / Math.max(now - lastAt, 1);
          lastSent = streamer.framesSent;
          lastAt = now;
          set({
            streamStats: {
              sent: streamer.framesSent,
              dropped: streamer.framesDropped,
              bytes: streamer.bytesSent,
              avgMs: streamer.avgWriteMs,
              maxMs: streamer.maxWriteMs,
              fps: rate,
            },
          });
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
      lastStream = null;
      set({ busy: true });
      streamer.stop();
      await streamer.drain();
      streamer = null;
      try {
        /* baud is left alone, see startStream */
      } catch (e) {
        set({ error: errText(e) });
      } finally {
        set({ streaming: false, busy: false, baud: linkMode === 'usb' ? serial.baud : 0 });
      }
    },

    setFlashSettle(ms) {
      set({ flashSettleMs: Math.min(Math.max(ms, 75), 500) });
    },
  };
});
