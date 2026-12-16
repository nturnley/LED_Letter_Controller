import { create } from 'zustand';
import { useHardware } from '../hardware/useHardware';
import { useStudio } from './store';
import { useTestStore } from '../remote/testStore';

/**
 * A running diary of what the user did and what the app and controller did in response, so a crash can be explained
 * afterwards. Kept in memory, saved to localStorage (survives a crash or reload), and mirrored to the local bridge
 * (which writes a file, so even a frozen page leaves a trail). Never records typed text fields, passwords or Wi-Fi details.
 */
export interface ActivityEntry {
  /** ISO time */
  at: string;
  /** ms since this page loaded */
  ms: number;
  kind: 'session' | 'click' | 'change' | 'tab' | 'test' | 'hardware' | 'serial' | 'push' | 'beat' | 'error' | 'note';
  text: string;
}

const KEY = 'led-letter-studio:activity';
const ALIVE = 'led-letter-studio:alive';
const MAX_MEM = 1500;
const MAX_SAVED = 500;

export const useActivity = create<{ list: ActivityEntry[] }>()(() => ({ list: [] }));
const listeners = new Set<(e: ActivityEntry) => void>();
/** The bridge link subscribes here to mirror every entry to a file. */
export function onActivity(cb: (e: ActivityEntry) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function clean(s: string, n = 140): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f-\u009f�]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
}

function save(): void {
  saveTimer = null;
  try {
    localStorage.setItem(KEY, JSON.stringify(useActivity.getState().list.filter((e) => e.kind !== 'beat').slice(-MAX_SAVED)));
  } catch {
    /* storage full or blocked: memory and the bridge file still have it */
  }
}

export function logActivity(kind: ActivityEntry['kind'], text: string): void {
  const e: ActivityEntry = { at: new Date().toISOString(), ms: Math.round(performance.now() - t0), kind, text: clean(text, 300) };
  useActivity.setState((s) => ({ list: [...s.list.slice(-(MAX_MEM - 1)), e] }));
  for (const l of listeners) {
    try {
      l(e);
    } catch {
      /* a broken listener must never break the app */
    }
  }
  if (!saveTimer) saveTimer = setTimeout(save, 400);
}

export function clearActivity(): void {
  useActivity.setState({ list: [] });
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}

/** Plain text, one line per entry, for copying or for Claude. */
export function activityText(list: ActivityEntry[] = useActivity.getState().list, limit = 200): string {
  return list
    .slice(-limit)
    .map((e) => `${e.at.slice(11, 23)} +${(e.ms / 1000).toFixed(1)}s ${e.kind.padEnd(8)} ${e.text}`)
    .join('\n');
}

// ------------------------------------------------------------------------------ describing what was touched

const SECRET = /pass|psk|secret|token|ssid|key|wifi/i;

function nameOf(el: Element): string {
  const h = el as HTMLElement;
  const label =
    h.getAttribute('aria-label') ||
    h.getAttribute('title') ||
    (h.id && document.querySelector(`label[for="${CSS.escape(h.id)}"]`)?.textContent) ||
    h.closest('label')?.textContent ||
    h.textContent ||
    h.getAttribute('name') ||
    '';
  const id = h.getAttribute('data-testid');
  return `${clean(label, 60) || '(unlabelled)'}${id ? ` [${id}]` : ''}`;
}

function where(el: Element): string {
  const sect = el.closest('[data-testid]')?.getAttribute('data-testid');
  const tab = useStudio.getState().panel;
  return sect ? `${tab}/${sect}` : tab;
}

function onClick(ev: MouseEvent): void {
  const t = ev.target as Element | null;
  if (!t || !(t instanceof Element)) return;
  const hole = t.closest('[data-testid^="hole-"]');
  const el = hole ?? t.closest('button, a, [role="button"], [role="tab"], summary, label, svg, canvas');
  if (!el) return;
  if (el.tagName === 'CANVAS') return logActivity('click', `3D view clicked (${where(el)})`);
  if (el.tagName === 'LABEL' && el.querySelector('input')) return; // the input's own change event says it better
  if (el.closest('[data-testid="wifi"]')) return logActivity('click', 'Wi-Fi panel button clicked (details hidden)');
  logActivity('click', `${nameOf(el)} (${where(el)})`);
}

function onChange(ev: Event): void {
  const t = ev.target as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null;
  if (!t || !('value' in t)) return;
  const name = nameOf(t);
  const type = (t as HTMLInputElement).type;
  if (type === 'password' || SECRET.test(name) || SECRET.test(t.getAttribute('name') ?? '') || t.closest('[data-testid="wifi"]')) return logActivity('change', `${name}: (value hidden)`);
  if (t.tagName === 'TEXTAREA' || type === 'text' || type === 'search' || type === 'url' || type === 'email') return logActivity('change', `${name}: edited text (${t.value.length} chars)`);
  if (type === 'checkbox' || type === 'radio') return logActivity('change', `${name}: ${(t as HTMLInputElement).checked ? 'on' : 'off'}`);
  if (t.tagName === 'SELECT') return logActivity('change', `${name}: ${clean((t as HTMLSelectElement).selectedOptions[0]?.text ?? t.value, 60)}`);
  logActivity('change', `${name}: ${clean(t.value, 40)}`);
}

// ------------------------------------------------------------------------------ what the app and controller did

function watchStores(): void {
  let panel = useStudio.getState().panel;
  useStudio.subscribe((s) => {
    if (s.panel !== panel) {
      panel = s.panel;
      logActivity('tab', `Switched to the ${panel} tab`);
    }
  });

  let prevTest = JSON.stringify(pickTest());
  useTestStore.subscribe(() => {
    const now = JSON.stringify(pickTest());
    if (now === prevTest) return;
    const a = JSON.parse(prevTest) as Record<string, unknown>;
    const b = JSON.parse(now) as Record<string, unknown>;
    prevTest = now;
    const diffs = Object.keys(b)
      .filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]))
      .map((k) => `${k}=${k === 'params' ? paramDiff(a[k] as Record<string, unknown>, b[k] as Record<string, unknown>) : JSON.stringify(b[k])}`);
    if (diffs.length) logActivity('test', `Test settings: ${diffs.join(', ')}`);
  });

  let hw = hwView();
  let logLen = useHardware.getState().log.length;
  let lastLog = useHardware.getState().log[logLen - 1];
  useHardware.subscribe((s) => {
    const now = hwView();
    for (const k of Object.keys(now) as (keyof typeof now)[]) {
      if (now[k] !== hw[k]) {
        if (k === 'uptime') {
          if (typeof now.uptime === 'number' && typeof hw.uptime === 'number' && now.uptime < hw.uptime) logActivity('hardware', `CONTROLLER RESTARTED (uptime went ${hw.uptime}s → ${now.uptime}s)`);
        } else logActivity('hardware', `${k}: ${String(hw[k])} → ${String(now[k])}`);
      }
    }
    hw = now;
    // New serial/app log lines
    const lines = s.log;
    if (lines.length && (lines.length !== logLen || lines[lines.length - 1] !== lastLog)) {
      const from = lastLog === undefined ? 0 : Math.max(0, lines.lastIndexOf(lastLog) + 1);
      for (const l of lines.slice(from, from + 12)) if (clean(l).length > 2 && !l.startsWith('<')) logActivity('serial', l);
      logLen = lines.length;
      lastLog = lines[lines.length - 1];
    }
  });
}

function pickTest() {
  const s = useTestStore.getState();
  return { picked: s.picked.length > 6 ? `${s.picked.length} letters: ${s.picked.join(',')}` : s.picked.join(','), pattern: s.pattern, stepSel: s.stepSel, fps: s.fps, blankRest: s.blankRest, params: s.params };
}
function paramDiff(a: Record<string, unknown>, b: Record<string, unknown>): string {
  return Object.keys(b).filter((k) => JSON.stringify(a?.[k]) !== JSON.stringify(b[k])).map((k) => `${k}:${JSON.stringify(b[k])}`).join('|');
}
function hwView() {
  const s = useHardware.getState();
  return {
    connected: s.connected,
    mode: s.mode,
    streaming: s.streaming,
    busy: s.busy,
    baud: s.baud,
    health: s.health.status,
    error: s.error ? clean(s.error, 120) : '',
    uptime: s.info?.uptime,
  };
}

let started = false;
/** Start recording. Call once, as early as possible. */
export function installActivityLog(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  try {
    const old = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    if (Array.isArray(old)) useActivity.setState({ list: old.slice(-MAX_SAVED) });
  } catch {
    /* start empty */
  }
  const unclean = (() => {
    try {
      return localStorage.getItem(ALIVE) === '1';
    } catch {
      return false;
    }
  })();
  logActivity('session', `Page loaded${unclean ? ' — THE PREVIOUS SESSION DID NOT END CLEANLY (crash, freeze, or the tab was killed). Read the entries above this line.' : ''}`);
  try {
    localStorage.setItem(ALIVE, '1');
  } catch {
    /* ignore */
  }
  const bye = (why: string) => {
    logActivity('session', why);
    try {
      localStorage.removeItem(ALIVE);
    } catch {
      /* ignore */
    }
    save();
  };
  window.addEventListener('pagehide', () => bye('Page closed or reloaded normally'));
  document.addEventListener('visibilitychange', () => logActivity('session', `Tab ${document.hidden ? 'hidden' : 'visible'}`));
  document.addEventListener('click', onClick, true);
  document.addEventListener('change', onChange, true);
  window.addEventListener('error', (ev) => logActivity('error', `window error: ${ev.message}`));
  window.addEventListener('unhandledrejection', (ev) => logActivity('error', `unhandled promise: ${ev.reason instanceof Error ? ev.reason.message : String(ev.reason)}`));
  window.addEventListener('online', () => logActivity('session', 'Browser went online'));
  window.addEventListener('offline', () => logActivity('session', 'Browser went offline'));
  watchStores();
  // A heartbeat: the last one before a silence shows what state things were in when it died.
  setInterval(() => {
    const h = useHardware.getState();
    const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    logActivity(
      'beat',
      `tab=${useStudio.getState().panel} stream=${h.streaming ? `${h.streamStats.fps.toFixed(0)}fps sent=${h.streamStats.sent} dropped=${h.streamStats.dropped}` : 'off'} ctrl=${h.info ? `up${h.info.uptime}s heap${h.info.freeheap} pwr${h.info.leds?.pwr}mA` : 'n/a'}${mem ? ` jsheap=${Math.round(mem.usedJSHeapSize / 1e6)}MB` : ''}`,
    );
  }, 10000);
}
