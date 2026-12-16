import { useEffect } from 'react';
import { create } from 'zustand';
import { jsonLine, compileShow, showCommandLines } from '../hardware/wledCompiler';
import { serial, useHardware } from '../hardware/useHardware';
import { useStudio, type Panel } from '../state/store';
import type { SignModel } from '../state/useSignModel';
import { testActions, useTestStore } from './testStore';
import type { PatternParams } from '../sim/letterTest';

/**
 * Lets Claude drive this page through a local bridge (tools/mcp-bridge). Off by default; the user
 * switches it on. Deliberately has no command that reads or sends Wi-Fi credentials.
 */
const URL = 'ws://127.0.0.1:8765';
const KEY = 'led-letter-studio:remote';

interface RemoteState {
  enabled: boolean;
  status: 'off' | 'connecting' | 'connected';
  detail: string;
  calls: number;
  setEnabled(v: boolean): void;
}

export const useRemote = create<RemoteState>()((set) => ({
  enabled: typeof localStorage !== 'undefined' && localStorage.getItem(KEY) === '1',
  status: 'off',
  detail: '',
  calls: 0,
  setEnabled: (enabled) => {
    localStorage.setItem(KEY, enabled ? '1' : '0');
    set({ enabled });
  },
}));

let modelRef: SignModel | null = null;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function pick<T extends object>(o: T | null | undefined, keys: string[]): Record<string, unknown> | null {
  if (!o) return null;
  const out: Record<string, unknown> = {};
  for (const k of keys) if ((o as Record<string, unknown>)[k] !== undefined) out[k] = (o as Record<string, unknown>)[k];
  return out;
}

function stateSnapshot() {
  const hw = useHardware.getState();
  const studio = useStudio.getState();
  const t = useTestStore.getState();
  const info = hw.info;
  return {
    app: { tab: studio.panel, signLetters: modelRef?.layout.letters.length, signLeds: modelRef?.map.total, steps: studio.project.choreo.steps.map((x) => x.name) },
    serial: { supported: 'serial' in navigator, connected: hw.connected, open: serial.isOpen, baud: hw.baud, streaming: hw.streaming, busy: hw.busy, error: hw.error },
    controller: info
      ? {
          ...pick(info, ['ver', 'name', 'ip', 'uptime', 'freeheap', 'live', 'lm', 'arch']),
          leds: pick(info.leds, ['count', 'fps', 'pwr', 'maxpwr']),
          wifi: pick(info.wifi, ['signal', 'rssi']),
          state: pick(hw.state, ['on', 'bri', 'lor']),
        }
      : null,
    health: hw.health,
    stream: hw.streamStats,
    readings: hw.readbacks.length,
    test: {
      panelMounted: t.snapshot.mounted,
      letters: t.snapshot.label,
      leds: t.snapshot.n,
      pattern: t.pattern,
      step: t.stepSel || '(default)',
      fps: t.fps,
      params: t.params,
      estimatedAmps: { now: Number(t.snapshot.ampsNow.toFixed(2)), peak: Number(t.snapshot.ampsPeak.toFixed(2)) },
      checked: Object.keys(t.verdicts).length,
    },
    log: hw.log.slice(-40),
  };
}

function resolveLetters(tokens: string[]): string[] {
  const letters = modelRef?.layout.letters ?? [];
  const ids: string[] = [];
  for (const tok of tokens) {
    const exact = letters.find((l) => l.id === tok);
    const byChar = letters.find((l) => l.char.toUpperCase() === tok.toUpperCase() && !ids.includes(l.id));
    const hit = exact ?? byChar;
    if (!hit) throw new Error(`No letter "${tok}" in the sign (have: ${letters.map((l) => `${l.char}=${l.id}`).join(' ')})`);
    ids.push(hit.id);
  }
  return ids;
}

type Params = Record<string, unknown>;

const handlers: Record<string, (p: Params) => Promise<unknown>> = {
  async get_state() {
    return stateSnapshot();
  },
  async get_log(p) {
    return useHardware.getState().log.slice(-Math.min(Number(p.lines ?? 60), 200));
  },
  async reload() {
    // Lets Claude pick up a fresh deploy. The USB port can be reopened afterwards without a click.
    setTimeout(() => location.reload(), 300);
    return { reloading: true };
  },
  async set_tab(p) {
    useStudio.getState().setPanel(String(p.tab) as Panel);
    return { tab: p.tab };
  },
  async serial_connect() {
    await useHardware.getState().reconnect();
    return stateSnapshot().serial;
  },
  async serial_disconnect() {
    await useHardware.getState().disconnect();
    return stateSnapshot().serial;
  },
  async readback() {
    await useHardware.getState().readback();
    return stateSnapshot().controller;
  },
  async request_json(p) {
    const obj = JSON.parse(String(p.json)) as Record<string, unknown>;
    if ('nw' in obj || 'ap' in obj || 'wifi' in obj) throw new Error('Wi-Fi settings are not available through the remote link.');
    obj.v = true;
    const reply = await useHardware.getState().request(JSON.stringify(obj));
    return reply.state ?? reply;
  },
  async test_run(p) {
    const store = useTestStore;
    const patch: Partial<ReturnType<typeof store.getState>> = {};
    if (Array.isArray(p.letters)) patch.picked = resolveLetters(p.letters.map(String));
    if (typeof p.pattern === 'string') patch.pattern = p.pattern as never;
    if (typeof p.fps === 'number') patch.fps = p.fps;
    if (typeof p.step === 'string') {
      const steps = useStudio.getState().project.choreo.steps;
      const hit = steps.find((x) => x.id === p.step || x.name.toLowerCase() === String(p.step).toLowerCase());
      if (!hit) throw new Error(`No step "${p.step}" (have: ${steps.map((x) => x.name).join(', ')})`);
      patch.stepSel = hit.id;
    }
    if (p.params && typeof p.params === 'object') patch.params = { ...store.getState().params, ...(p.params as Partial<PatternParams>) };
    store.setState(patch);
    useStudio.getState().setPanel('test');
    for (let i = 0; i < 20 && !testActions.current; i++) await sleep(100);
    if (!testActions.current) throw new Error('The Test tab did not open');
    if (p.start !== false) {
      const hw = useHardware.getState();
      if (!hw.connected) await hw.reconnect();
      if (!useHardware.getState().streaming) await testActions.current.start();
    }
    await sleep(700);
    return stateSnapshot();
  },
  async test_stop() {
    await useHardware.getState().stopStream();
    return stateSnapshot().serial;
  },
  async all_off() {
    await useHardware.getState().request('{"on":false,"v":true}');
    return { ok: true };
  },
  async show_push(p) {
    if (!modelRef) throw new Error('sign not loaded');
    const hw = useHardware.getState();
    const choreo = useStudio.getState().project.choreo;
    const show = compileShow(choreo, modelRef.map, modelRef.profile, hw.info?.leds?.maxseg);
    const items = showCommandLines(show);
    if (p.start !== false) items.push({ line: jsonLine({ ps: show.playlist.id }), label: 'Starting the show', flash: false });
    const ok = await hw.push(items);
    return { ok, presets: show.presets.length, warnings: show.warnings };
  },
};

let socket: WebSocket | null = null;

function connect(): void {
  const { enabled } = useRemote.getState();
  if (!enabled || socket) return;
  useRemote.setState({ status: 'connecting', detail: 'Looking for the bridge…' });
  let ws: WebSocket;
  try {
    ws = new WebSocket(URL);
  } catch (e) {
    useRemote.setState({ detail: e instanceof Error ? e.message : String(e) });
    return;
  }
  socket = ws;
  ws.onopen = () => {
    useRemote.setState({ status: 'connected', detail: 'Connected to the bridge' });
    ws.send(JSON.stringify({ hello: { page: location.href, ua: navigator.userAgent.slice(0, 80) } }));
  };
  ws.onmessage = async (ev) => {
    let msg: { id: number; method: string; params?: Params };
    try {
      msg = JSON.parse(String(ev.data));
    } catch {
      return;
    }
    useRemote.setState((s) => ({ calls: s.calls + 1 }));
    const fn = handlers[msg.method];
    try {
      if (!fn) throw new Error(`unknown method ${msg.method}`);
      ws.send(JSON.stringify({ id: msg.id, result: await fn(msg.params ?? {}) }));
    } catch (e) {
      ws.send(JSON.stringify({ id: msg.id, error: e instanceof Error ? e.message : String(e) }));
    }
  };
  ws.onclose = () => {
    if (socket === ws) socket = null;
    useRemote.setState({ status: 'off', detail: useRemote.getState().enabled ? 'Bridge not running; retrying…' : '' });
  };
  ws.onerror = () => ws.close();
}

/** Mount once in App: keeps the link up while it is switched on, and hands the sign model to the handlers. */
export function useRemoteLink(model: SignModel): void {
  const enabled = useRemote((s) => s.enabled);
  modelRef = model;
  useEffect(() => {
    if (!enabled) {
      socket?.close();
      socket = null;
      useRemote.setState({ status: 'off', detail: '' });
      return;
    }
    connect();
    const timer = setInterval(connect, 3000);
    return () => clearInterval(timer);
  }, [enabled]);
}
