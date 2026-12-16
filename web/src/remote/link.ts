import { useEffect } from 'react';
import { create } from 'zustand';
import { jsonLine, compileShow, showCommandLines } from '../hardware/wledCompiler';
import { serial, useHardware } from '../hardware/useHardware';
import { useStudio, type Panel } from '../state/store';
import type { SignModel } from '../state/useSignModel';
import { testActions, useTestStore } from './testStore';
import { PATTERNS, type PatternParams } from '../sim/letterTest';
import { CUSTOM_PREFIX, definePattern, removePattern, useCustomPatterns } from '../sim/customPatterns';
import type { CustomPatternSpec } from '../sim/expr';
import { clearErrors, useErrors } from '../state/errors';
import { activityText, clearActivity, onActivity, useActivity } from '../state/activity';
import { mapShowColors } from '../studio/recolor';
import { buildWiring, bundleNow, pushShowToController } from '../hardware/pushShow';
import { isPrivateIp } from '../state/deviceMemory';
import { useControllerLink } from '../state/autoConnect';
import { resolveOrder } from '../sign/layout';
import { hopLengths, suggestOrder } from '../sign/remap';
import type { LetterOverride, Vec3 } from '../types';

/**
 * Lets Claude drive this page through a local bridge (tools/mcp-bridge). Off by default; the user
 * switches it on. Deliberately has no command that reads or sends Wi-Fi credentials.
 */
/** Port can be overridden (tests use their own bridge so they never steal the real tab). Loopback only. */
function bridgeUrl(): string {
  const port = typeof localStorage !== 'undefined' ? Number(localStorage.getItem('led-letter-studio:bridge-port')) : 0;
  return `ws://127.0.0.1:${Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : 8765}`;
}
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
    serial: { supported: 'serial' in navigator, connected: hw.connected, mode: hw.mode, open: serial.isOpen, baud: hw.baud, streaming: hw.streaming, busy: hw.busy, error: hw.error },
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
    savedController: useControllerLink.getState().remembered,
    autoConnect: { auto: useControllerLink.getState().auto, reach: useControllerLink.getState().reach, detail: useControllerLink.getState().detail },
    customPatterns: useCustomPatterns.getState().specs.map((x) => x.id),
    errors: useErrors.getState().list.slice(-5).map((e) => `${e.at.slice(11, 19)} ${e.where}: ${e.message}`),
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
  async net_connect(p) {
    const ip = typeof p.ip === 'string' && p.ip ? p.ip : useControllerLink.getState().remembered?.ip;
    if (!ip) throw new Error('no controller address known: pass ip');
    await useHardware.getState().connectNet(ip);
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
    if (typeof p.pattern === 'string') {
      const id = p.pattern;
      const ok = id === 'step' || PATTERNS.some((x) => x.id === id) || (id.startsWith(CUSTOM_PREFIX) && useCustomPatterns.getState().specs.some((x) => CUSTOM_PREFIX + x.id === id));
      if (!ok) {
        const have = [...PATTERNS.map((x) => x.id), 'step', ...useCustomPatterns.getState().specs.map((x) => CUSTOM_PREFIX + x.id)];
        throw new Error(`Unknown pattern "${id}". Have: ${have.join(', ')}`);
      }
      patch.pattern = id as never;
    }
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
  async show_map_colors(p) {
    const pairs = (p.pairs as [number[], number[]][]).map(([a, b]) => [a, b] as [Vec3, Vec3]);
    if (!pairs.length || pairs.some(([a, b]) => a.length !== 3 || b.length !== 3 || [...a, ...b].some((v) => !Number.isInteger(v) || v < 0 || v > 255))) throw new Error('pairs must be [[r,g,b],[r,g,b]] with whole numbers 0-255');
    const { choreo, changed } = mapShowColors(useStudio.getState().project.choreo, pairs);
    useStudio.getState().update((pr) => ({ ...pr, choreo }));
    return { changed };
  },
  async push_and_boot() {
    if (!modelRef) throw new Error('sign not loaded');
    const hw = useHardware.getState();
    const show = compileShow(useStudio.getState().project.choreo, modelRef.map, modelRef.profile, hw.info?.leds?.maxseg);
    const info = hw.info;
    const ip = isPrivateIp(info?.ip) ? info!.ip : useControllerLink.getState().remembered?.ip;
    const out = await pushShowToController(show, ip, () => {}, buildWiring(modelRef, show, bundleNow()));
    return { presets: show.presets.length, playlist: show.playlist.id, ...out };
  },
  async set_serial_baud(p) {
    const { BAUD_CHOICES, setPreferredBaud } = await import('../hardware/webSerial');
    const v = Number(p.baud);
    if (!(BAUD_CHOICES as readonly number[]).includes(v)) throw new Error(`baud must be one of ${BAUD_CHOICES.join(', ')}`);
    setPreferredBaud(v);
    await useHardware.getState().reconnect();
    return { baud: useHardware.getState().baud };
  },
  async pattern_define(p) {
    const r = definePattern(p.spec as CustomPatternSpec);
    if (!r.ok) throw new Error(r.error);
    if (p.select !== false) useTestStore.setState({ pattern: `${CUSTOM_PREFIX}${r.id}` as never });
    return { ...r, patterns: useCustomPatterns.getState().specs.map((x) => x.id) };
  },
  async pattern_remove(p) {
    const id = String(p.id);
    const removed = removePattern(id);
    if (useTestStore.getState().pattern === `${CUSTOM_PREFIX}${id}`) useTestStore.setState({ pattern: 'walk' });
    return { removed };
  },
  async pattern_list() {
    return useCustomPatterns.getState().specs;
  },
  async get_activity(p) {
    const n = Math.min(Math.max(Number(p.limit) || 150, 1), 1500);
    return activityText(useActivity.getState().list, n);
  },
  async clear_activity() {
    clearActivity();
    return { cleared: true };
  },
  async get_errors() {
    return useErrors.getState().list;
  },
  async clear_errors() {
    clearErrors();
    return { ok: true };
  },
  async remap_set(p) {
    const letters = modelRef?.layout.letters ?? [];
    const id = resolveLetters([String(p.letter)])[0]!;
    const letter = letters.find((l) => l.id === id)!;
    const st = useStudio.getState();
    const cur = st.project.overrides[id];
    const patch: Partial<LetterOverride> = {};
    if (p.reset) {
      st.resetOverride(id);
      return { id, reset: true };
    }
    if (Array.isArray(p.extras)) {
      const extras = (p.extras as number[][]).map((e) => [Number(e[0]), Number(e[1]), Number(e[2] ?? letter.def.leds[0]?.position[2] ?? 0)] as Vec3);
      if (extras.some((e) => e.some((v) => !Number.isFinite(v)))) throw new Error('extras must be [x, y] or [x, y, z] numbers in mm');
      patch.extras = extras.slice(0, 20);
    }
    const baseCount = letter.def.leds.length - (cur?.extras?.length ?? 0);
    const total = baseCount + (patch.extras ?? cur?.extras ?? []).length;
    const posOf = (i: number): [number, number] => {
      const extra = i >= baseCount ? (patch.extras ?? cur?.extras ?? [])[i - baseCount] : undefined;
      const q = cur?.ledPositions?.[i] ?? extra ?? letter.def.leds[i]?.position ?? [0, 0, 0];
      return [q[0], q[1]];
    };
    const pos = Array.from({ length: total }, (_, i) => posOf(i));
    if (Array.isArray(p.order)) {
      const o = (p.order as unknown[]).map(Number);
      patch.order = o;
    } else if (p.first !== undefined && p.last !== undefined) {
      const f = Number(p.first) - 1; // holes are 1-based for people
      const l = Number(p.last) - 1;
      patch.order = suggestOrder({ pos, first: f, last: l });
    } else if (p.reverse) {
      patch.order = [...resolveOrder(total, { ...cur, ...patch })].reverse();
    } else if (patch.extras) {
      patch.order = [...resolveOrder(baseCount, cur?.order?.length === baseCount ? cur : undefined), ...Array.from({ length: patch.extras.length }, (_, k) => baseCount + k)];
    }
    if (patch.order) {
      const seen = new Set(patch.order);
      if (patch.order.length !== total || seen.size !== total || patch.order.some((v) => !Number.isInteger(v) || v < 0 || v >= total)) {
        throw new Error(`order must list every hole 0..${total - 1} exactly once (letter has ${total})`);
      }
      patch.entryIndex = patch.order[0]!;
      patch.reversed = false;
    }
    st.setOverride(id, patch);
    const order = patch.order ?? resolveOrder(total, { ...cur, ...patch });
    const hops = hopLengths(order, pos);
    return { id, letter: letter.char, holes: total, order, longestHopMm: Math.round(Math.max(0, ...hops)) };
  },
  async select_letter(p) {
    const id = p.letter == null ? null : String(p.letter);
    const found = id === null ? null : modelRef?.layout.letters.find((l) => l.id === id || l.char === id);
    if (id !== null && !found) throw new Error(`no letter ${id}`);
    useStudio.getState().selectLetter(found?.id ?? null);
    return { selected: found?.id ?? null };
  },
  async project_get() {
    return useStudio.getState().project;
  },
  async project_set(p) {
    const proj = p.project as { format?: string; version?: number } | undefined;
    if (!proj || proj.format !== 'wledsign' || proj.version !== 1) throw new Error('Not a .wledsign.json project (version 1)');
    useStudio.getState().loadProject(p.project as never);
    return { ok: true };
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
let stopMirror: (() => void) | null = null;

/** How long a replaced tab waits before taking the link back (tests shorten it). */
function replaceWaitMs(): number {
  const v = typeof localStorage !== 'undefined' ? Number(localStorage.getItem('led-letter-studio:replace-wait')) : 0;
  return Number.isFinite(v) && v >= 1000 && v <= 60000 ? v : 15000;
}

/** Set when the bridge gave the link to a newer tab; cleared when this tab is shown again. */
let replaced = false;
let replacedAt = 0;
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && replaced) {
      replaced = false;
      connect();
    }
  });
}

function connect(): void {
  const { enabled } = useRemote.getState();
  // A tab that was replaced waits, then takes the link back only while it is visible (so a closed or hidden tab never steals it).
  if (replaced && (document.hidden || Date.now() - replacedAt < replaceWaitMs())) return;
  if (!enabled || socket) return;
  replaced = false;
  useRemote.setState({ status: 'connecting', detail: 'Looking for the bridge…' });
  let ws: WebSocket;
  try {
    ws = new WebSocket(bridgeUrl());
  } catch (e) {
    useRemote.setState({ detail: e instanceof Error ? e.message : String(e) });
    return;
  }
  socket = ws;
  ws.onopen = () => {
    useRemote.setState({ status: 'connected', detail: 'Connected to the bridge' });
    ws.send(JSON.stringify({ hello: { page: location.href, ua: navigator.userAgent.slice(0, 80) } }));
    // Mirror the activity diary to the bridge's file: the recent past first, then every new entry as it happens.
    ws.send(JSON.stringify({ activityBacklog: useActivity.getState().list.slice(-120) }));
    stopMirror?.();
    stopMirror = onActivity((e) => {
      if (ws.readyState === 1) ws.send(JSON.stringify({ activity: e }));
    });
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
  ws.onclose = (ev) => {
    if (socket === ws) socket = null;
    if (ev.code === 4000) {
      // Another tab connected and the bridge handed it the link. Do not fight it: two tabs would keep taking it from each other.
      replaced = true;
      replacedAt = Date.now();
      useRemote.setState({ status: 'off', detail: 'Another tab of this app is connected to the bridge. Switch to this tab to take it back.' });
      return;
    }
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
