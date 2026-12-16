#!/usr/bin/env node
// Bridge between Claude (MCP over stdio, or plain HTTP) and the LED Letter Studio web app.
//
//   node bridge.js serve   long-running daemon: HTTP API + WebSocket the web app connects to
//   node bridge.js mcp     MCP server on stdio; forwards tool calls to the daemon (starts it if needed)
//
// Security: listens on 127.0.0.1 only. The browser may connect over WebSocket only from an allowed
// Origin (browsers cannot fake it). The HTTP API needs a secret token from ~/.led-letter-bridge-token,
// whose custom header forces a CORS preflight that this server refuses, so web pages cannot call it.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, chmodSync, mkdirSync, appendFileSync, statSync, renameSync } from 'node:fs';
import http from 'node:http';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.LED_BRIDGE_PORT ?? 8765);
const HOST = '127.0.0.1';
const TOKEN_FILE = join(homedir(), '.led-letter-bridge-token');
const ORIGINS = new Set(
  [
    'https://nturnley.github.io',
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:4173',
    'http://127.0.0.1:4173',
    ...(process.env.LED_BRIDGE_ORIGINS ?? '').split(',').filter(Boolean),
  ].map((o) => o.trim()),
);

function loadToken() {
  if (!existsSync(TOKEN_FILE)) {
    writeFileSync(TOKEN_FILE, randomBytes(24).toString('hex'), { mode: 0o600 });
    chmodSync(TOKEN_FILE, 0o600);
  }
  return readFileSync(TOKEN_FILE, 'utf8').trim();
}

/** http://ip, except in tests where the fake address 10.9.9.9 is redirected to a fake controller on loopback. */
const baseFor = (ip) => `http://${process.env.LED_BRIDGE_TEST_LOOPBACK === '1' && process.env.LED_BRIDGE_TEST_HTTP && ip === '10.9.9.9' ? process.env.LED_BRIDGE_TEST_HTTP : ip}`;
const isPrivate = (ip) =>
  typeof ip === 'string' && (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) || (process.env.LED_BRIDGE_TEST_LOOPBACK === '1' && /^127\.0\.0\.1(:\d+)?$/.test(ip)));

// Talk to the controller over Wi-Fi directly (works when its USB serial side is hung). Private addresses only.
async function controllerHttp(params, call) {
  let ip = params.ip;
  if (!ip) {
    const st = await call('get_state', {}, 8000);
    ip = st?.controller?.ip;
  }
  if (!isPrivate(ip)) throw new Error('need the controller\'s LAN IP (pass ip, or connect the app so it can report it)');
  const action = params.action ?? 'info';
  const base = baseFor(ip);
  if (action === 'info') return (await fetch(`${base}/json/info`, { signal: AbortSignal.timeout(5000) })).json();
  if (action === 'state') return (await fetch(`${base}/json/state`, { signal: AbortSignal.timeout(5000) })).json();
  if (action === 'reboot') {
    const r = await fetch(`${base}/json/state`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"rb":true}', signal: AbortSignal.timeout(5000) });
    return r.json();
  }
  throw new Error('action must be info, state or reboot');
}

// Save things ON the controller (its own flash filesystem survives reboots and LED/Wi-Fi setting changes),
// and keep dated copies of its settings on this computer. Never prints or returns Wi-Fi passwords.
const BUNDLE_FILE = 'led-letter-project.json';
const BACKUP_DIR = join(homedir(), '.led-letter-backups');

async function deviceOp(params, call) {
  const st = params.ip ? { controller: { ip: params.ip } } : await call('get_state', {}, 8000);
  // Prefer what the controller reports over USB; fall back to the address the browser remembered in its cookie.
  const ip = isPrivate(st?.controller?.ip) ? st.controller.ip : st?.savedController?.ip;
  if (!isPrivate(ip)) throw new Error("need the controller's LAN IP (pass ip, or connect the app so it can report it)");
  const base = baseFor(ip);
  const get = async (file) => {
    const r = await fetch(`${base}/${file}`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`${file}: HTTP ${r.status}`);
    return r.text();
  };
  const action = params.action;
  if (action === 'backup') {
    const dir = join(BACKUP_DIR, new Date().toISOString().replace(/[:.]/g, '-'));
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const saved = {};
    for (const f of ['cfg.json', 'presets.json']) {
      try {
        const text = await get(f);
        JSON.parse(text);
        writeFileSync(join(dir, f), text, { mode: 0o600 });
        saved[f] = text.length;
      } catch (e) {
        saved[f] = `failed: ${e.message}`;
      }
    }
    return { dir, saved };
  }
  if (action === 'save_project') {
    const project = await call('project_get', {}, 8000);
    const patterns = await call('pattern_list', {}, 8000);
    const bundle = JSON.stringify({ format: 'led-letter-bundle', version: 1, savedAt: new Date().toISOString(), project, patterns });
    const form = new FormData();
    form.append('data', new Blob([bundle], { type: 'application/json' }), `/${BUNDLE_FILE}`);
    const r = await fetch(`${base}/upload`, { method: 'POST', body: form, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`upload failed: HTTP ${r.status}`);
    const back = await get(BUNDLE_FILE); // read it back to prove it landed intact
    if (back !== bundle) throw new Error('the controller stored a different file than was sent (read-back mismatch)');
    return { saved: BUNDLE_FILE, bytes: bundle.length, patterns: patterns.length, letters: project?.lines, verified: true };
  }
  if (action === 'load_project') {
    const bundle = JSON.parse(await get(BUNDLE_FILE));
    if (bundle.format !== 'led-letter-bundle' || bundle.version !== 1) throw new Error('the file on the controller is not a led-letter bundle');
    await call('project_set', { project: bundle.project }, 15000);
    for (const spec of bundle.patterns ?? []) await call('pattern_define', { spec, select: false }, 8000);
    return { loaded: true, savedAt: bundle.savedAt, patterns: (bundle.patterns ?? []).length };
  }
  if (action === 'set_baud') {
    // The controller's own USB serial speed (WLED hw.baud, stored /100). Takes effect after a reboot.
    const baud = Number(params.baud);
    if (![115200, 230400, 460800, 921600].includes(baud)) throw new Error('baud must be 115200, 230400, 460800 or 921600');
    await deviceOp({ action: 'backup', ip }, call);
    const r = await fetch(`${base}/json/cfg`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ hw: { baud: baud / 100 } }), signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`cfg write failed: HTTP ${r.status}`);
    const back = JSON.parse(await get('json/cfg'));
    if (back.hw?.baud !== baud / 100) throw new Error(`controller reports hw.baud ${back.hw?.baud}, expected ${baud / 100}`);
    await fetch(`${base}/json/state`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"rb":true}', signal: AbortSignal.timeout(5000) }).catch(() => {});
    return { baud, rebooting: true };
  }
  if (action === 'verify_wifi') {
    // Proves Wi-Fi is stored on the board: note the network, reboot, and wait for it to rejoin on its own.
    const cfg = JSON.parse(await get('json/cfg'));
    const ssids = (cfg.nw?.ins ?? []).map((n) => n.ssid).filter(Boolean);
    if (!ssids.length) throw new Error('no Wi-Fi network is stored on the controller');
    let before;
    try {
      const r = await fetch(`${base}/json/info`, { signal: AbortSignal.timeout(5000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      before = await r.json();
    } catch (e) {
      throw new Error(`the controller is not answering at ${ip} right now (${e.message}); cannot run the check`);
    }
    await fetch(`${base}/json/state`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"rb":true}', signal: AbortSignal.timeout(5000) }).catch(() => {});
    const t0 = Date.now();
    await new Promise((r) => setTimeout(r, 6000));
    for (;;) {
      try {
        const info = await (await fetch(`${base}/json/info`, { signal: AbortSignal.timeout(2500) })).json();
        if (info.uptime < before.uptime) {
          const same = info.wifi?.bssid === undefined || info.wifi.bssid === before.wifi?.bssid;
          return { stored: ssids, rejoined: true, ip, seconds: Math.round((Date.now() - t0) / 1000), uptimeAfter: info.uptime, sameAccessPoint: same };
        }
      } catch { /* still booting */ }
      if (Date.now() - t0 > (params.timeoutS ?? 60) * 1000) throw new Error(`the controller did not come back on Wi-Fi at ${ip} within ${params.timeoutS ?? 60}s: the network may not have been stored`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  if (action === 'set_boot') return setBootPreset(ip, Number(params.ps));
  if (action === 'push_presets') return pushPresets(ip, params.presets, params.boot, fetch, params.wiring);
  if (action === 'files') {
    return (await fetch(`${base}/edit?list=/`, { signal: AbortSignal.timeout(5000) })).json();
  }
  throw new Error('action must be backup, save_project, load_project, set_baud, verify_wifi, set_boot or files');
}

/**
 * Make the controller start a preset (or playlist) by itself at power-on: sets WLED's boot preset (cfg def.ps),
 * reads it back, and checks that preset really is stored in the controller's flash. A backup is taken first.
 */
export async function setBootPreset(ip, ps, fetchFn = fetch) {
  if (!isPrivate(ip)) throw new Error("need the controller's LAN IP");
  if (!Number.isInteger(ps) || ps < 1 || ps > 250) throw new Error('preset id must be a whole number from 1 to 250');
  const base = baseFor(ip);
  const getJson = async (file) => {
    const r = await fetchFn(`${base}/${file}`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`${file}: HTTP ${r.status}`);
    return r.json();
  };
  const presets = await getJson('presets.json');
  if (!presets[String(ps)]) throw new Error(`preset ${ps} is not stored on the controller yet (push the show first)`);
  const before = await getJson('json/cfg');
  mkdirSync(join(BACKUP_DIR, 'boot'), { recursive: true, mode: 0o700 });
  writeFileSync(join(BACKUP_DIR, 'boot', `cfg-${Date.now()}.json`), JSON.stringify(before), { mode: 0o600 });
  const r = await fetchFn(`${base}/json/cfg`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ def: { ps, on: true } }), signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`cfg write failed: HTTP ${r.status}`);
  // WLED applies a config write a moment after replying, so poll for it.
  let after = await getJson('json/cfg');
  for (let i = 0; i < 12 && after.def?.ps !== ps; i++) {
    await new Promise((r) => setTimeout(r, 500));
    after = await getJson('json/cfg');
  }
  if (after.def?.ps !== ps) throw new Error(`controller reports boot preset ${after.def?.ps}, expected ${ps}`);
  return { bootPreset: ps, was: before.def?.ps ?? 0, presetName: presets[String(ps)].n ?? null, verified: true };
}

/**
 * Make the controller's own LED outputs match the sign model (which pin drives how many LEDs, and where each output starts),
 * and store the spatial ledmap and the project on its flash. Each output keeps its other settings (colour order, LED type,
 * current limit). Backs up cfg.json first, then reads every change back.
 */
export async function applyWiring(ip, w, fetchFn = fetch) {
  if (!isPrivate(ip)) throw new Error("need the controller's LAN IP");
  if (!w || typeof w !== 'object') throw new Error('wiring must be an object');
  const base = baseFor(ip);
  const out = { outputs: 'unchanged', ledmap: null, project: null, files: null };
  const getJson = async (file) => {
    const r = await fetchFn(`${base}/${file}`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`${file}: HTTP ${r.status}`);
    return r.json();
  };
  const putFile = async (name, text) => {
    const form = new FormData();
    form.append('data', new Blob([text], { type: 'application/json' }), name);
    const up = await fetchFn(`${base}/upload`, { method: 'POST', body: form, signal: AbortSignal.timeout(20000) });
    if (!up.ok) throw new Error(`${name}: upload failed, HTTP ${up.status}`);
    const back = await (await fetchFn(`${base}${name}`, { signal: AbortSignal.timeout(8000) })).text();
    if (back !== text) throw new Error(`${name}: the controller stored a different file than was sent`);
  };
  if (w.outputs !== undefined) {
    const want = w.outputs;
    if (!Array.isArray(want) || !want.length || want.length > 8) throw new Error('outputs must list 1 to 8 outputs');
    let at = 0;
    for (const o of want) {
      if (!Number.isInteger(o?.pin) || o.pin < 0 || o.pin > 48 || !Number.isInteger(o.len) || o.len < 1 || o.len > 2000 || o.start !== at) throw new Error('each output needs a pin, a length of 1 to 2000 and a start that follows the previous output');
      at += o.len;
    }
    if (at > 4000) throw new Error('more than 4000 LEDs in total');
    const cfg = await getJson('json/cfg');
    const have = cfg.hw?.led?.ins ?? [];
    const same = have.length === want.length && want.every((o, i) => have[i].pin?.[0] === o.pin && have[i].start === o.start && have[i].len === o.len);
    if (!same) {
      mkdirSync(join(BACKUP_DIR, 'wiring'), { recursive: true, mode: 0o700 });
      writeFileSync(join(BACKUP_DIR, 'wiring', `cfg-${Date.now()}.json`), JSON.stringify(cfg), { mode: 0o600 });
      const lowest = Math.min(...have.map((h) => (Number.isFinite(h.maxpwr) ? h.maxpwr : Infinity)), Infinity);
      // An output that did not exist before copies the first one's type and colour order but gets the most cautious current limit.
      const ins = want.map((o) => {
        const known = have.find((h) => h.pin?.[0] === o.pin);
        const t = known ?? { ...(have[0] ?? { order: 1, rev: false, skip: 0, type: 22, ref: false, rgbwm: 0, freq: 0 }), ...(Number.isFinite(lowest) ? { maxpwr: lowest } : {}) };
        return { ...t, start: o.start, len: o.len, pin: [o.pin] };
      });
      const r = await fetchFn(`${base}/json/cfg`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ hw: { led: { total: at, ins } } }), signal: AbortSignal.timeout(10000) });
      if (!r.ok) throw new Error(`output settings write failed: HTTP ${r.status}`);
      let ok = false;
      for (let i = 0; i < 24 && !ok; i++) {
        await new Promise((r2) => setTimeout(r2, 500));
        try {
          const now = (await getJson('json/cfg')).hw?.led?.ins ?? [];
          ok = now.length === want.length && want.every((o, k) => now[k].pin?.[0] === o.pin && now[k].start === o.start && now[k].len === o.len);
        } catch { /* controller is applying the change */ }
      }
      if (!ok) throw new Error('the controller did not report the new output layout after the write');
      out.outputs = `changed: ${have.map((h) => h.len).join('/')} -> ${want.map((o) => o.len).join('/')} LEDs`;
    }
  }
  if (w.ledmap) {
    const m = w.ledmap.map;
    if (!Array.isArray(m) || !m.length || m.length > 4000 || m.some((v) => !Number.isInteger(v) || v < 0)) throw new Error('ledmap must be a list of pixel numbers');
    await putFile('/ledmap1.json', JSON.stringify({ map: m }));
    out.ledmap = `${m.length} pixels`;
  }
  if (w.files !== undefined) {
    if (!Array.isArray(w.files) || w.files.length > 6) throw new Error('files must be a short list');
    const done = [];
    for (const f of w.files) {
      // Only palettes and ledmaps: never config or Wi-Fi files.
      if (!/^\/(palette|ledmap)[0-9]\.json$/.test(String(f?.name))) throw new Error(`file name not allowed: ${String(f?.name).slice(0, 40)}`);
      const text = JSON.stringify(f.json);
      if (!text || text.length > 20000) throw new Error(`${f.name}: too large`);
      await putFile(f.name, text);
      done.push(f.name);
    }
    out.files = done.join(', ');
  }
  if (w.bundle) {
    const text = JSON.stringify(w.bundle);
    if (text.length > 200000) throw new Error('the project is too large to store on the controller');
    await putFile('/led-letter-project.json', text);
    out.project = `${text.length} bytes`;
  }
  return { ...out, verified: true };
}

/** Upload the whole presets.json to the controller in one verified file write (far more reliable than line-by-line over USB). */
export async function pushPresets(ip, presets, boot, fetchFn = fetch, wiring) {
  if (!isPrivate(ip)) throw new Error("need the controller's LAN IP");
  if (!presets || typeof presets !== 'object' || Array.isArray(presets)) throw new Error('presets must be an object keyed by preset id');
  const ids = Object.keys(presets).filter((k) => k !== '0');
  if (!ids.length || ids.length > 250 || ids.some((k) => !/^\d{1,3}$/.test(k) || Number(k) < 1 || Number(k) > 250)) throw new Error('presets must have ids 1 to 250');
  const base = baseFor(ip);
  const wired = wiring ? await applyWiring(ip, wiring, fetchFn) : undefined;
  const body = JSON.stringify(presets);
  if (body.length > 250000) throw new Error('presets.json is too large for the controller');
  // Keep the previous one next to the other backups.
  try {
    const old = await (await fetchFn(`${base}/presets.json`, { signal: AbortSignal.timeout(8000) })).text();
    mkdirSync(join(BACKUP_DIR, 'presets'), { recursive: true, mode: 0o700 });
    writeFileSync(join(BACKUP_DIR, 'presets', `presets-${Date.now()}.json`), old, { mode: 0o600 });
  } catch { /* nothing to back up */ }
  const form = new FormData();
  form.append('data', new Blob([body], { type: 'application/json' }), '/presets.json');
  const up = await fetchFn(`${base}/upload`, { method: 'POST', body: form, signal: AbortSignal.timeout(20000) });
  if (!up.ok) throw new Error(`upload failed: HTTP ${up.status}`);
  const back = await (await fetchFn(`${base}/presets.json`, { signal: AbortSignal.timeout(8000) })).json();
  const missing = ids.filter((k) => !back[k]);
  if (missing.length) throw new Error(`stored, but these presets are missing on read-back: ${missing.join(', ')}`);
  const out = { stored: ids.length, missing: [], verified: true, ...(wired ? { wiring: wired } : {}) };
  if (boot) {
    await fetchFn(`${base}/json/state`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ps: Number(boot) }), signal: AbortSignal.timeout(8000) });
    out.boot = await setBootPreset(ip, Number(boot), fetchFn);
  }
  return out;
}

// --------------------------------------------------------------------------------------- Wi-Fi link (no USB)
// The browser cannot send UDP or call a plain-http LAN address from an https page, so this bridge does both on its behalf:
//  - /stream (WebSocket): the page sends raw RGB frames, the bridge forwards them as DDP packets (UDP 4048) which WLED plays live.
//  - /app/wled (POST): a narrow proxy for the controller's /json/state and /json/info.
import dgram from 'node:dgram';
export const DDP_PORT = 4048;
const DDP_CHUNK = 1440; // bytes of pixel data per packet (480 pixels)
/** Split one RGB frame into DDP packets. The last carries the PUSH flag so the controller shows the frame all at once. */
export function ddpPackets(frame, seq = 1) {
  const out = [];
  for (let off = 0; off < frame.length || (off === 0 && frame.length === 0); off += DDP_CHUNK) {
    const len = Math.min(DDP_CHUNK, frame.length - off);
    const last = off + len >= frame.length;
    const h = Buffer.alloc(10 + len);
    h[0] = 0x40 | (last ? 0x01 : 0); // version 1, push on the last packet
    h[1] = seq & 0x0f || 1;
    h[2] = 0x00; // data type: undefined (RGB)
    h[3] = 0x01; // destination id
    h.writeUInt32BE(off, 4);
    h.writeUInt16BE(len, 8);
    Buffer.from(frame.buffer, frame.byteOffset + off, len).copy(h, 10);
    out.push(h);
    if (last) break;
  }
  return out;
}
/** Tests only: pretend 10.9.9.9 is a fake controller on loopback (HTTP host:port and UDP port come from the environment). */
const TEST_IP = '10.9.9.9';
const testMode = () => process.env.LED_BRIDGE_TEST_LOOPBACK === '1' && !!process.env.LED_BRIDGE_TEST_HTTP;
const WLED_PATHS = new Set(['/json/state', '/json/info']);
/** Forward a small request to the controller. Only /json/state (GET, POST) and /json/info (GET) on a LAN address. */
export async function wledProxy({ ip, method = 'GET', path, body }, fetchFn = fetch) {
  if (!isPrivate(ip)) throw new Error("need the controller's LAN IP");
  if (!WLED_PATHS.has(path)) throw new Error('path not allowed');
  if (method !== 'GET' && !(method === 'POST' && path === '/json/state')) throw new Error('method not allowed');
  const text = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
  if (text && text.length > 20000) throw new Error('request too large');
  const host = testMode() && ip === TEST_IP ? process.env.LED_BRIDGE_TEST_HTTP : ip;
  const r = await fetchFn(`http://${host}${path}`, { method, headers: text ? { 'content-type': 'application/json' } : undefined, body: text, signal: AbortSignal.timeout(6000) });
  if (!r.ok) throw new Error(`controller answered HTTP ${r.status}`);
  return r.json();
}
/** One streaming session: frames in, DDP out. Rate-limited, size-limited, LAN-only. */
export function makeStreamSession(send, opts = {}) {
  const sock = dgram.createSocket('udp4');
  sock.on('error', () => {});
  let ip = null;
  let port = DDP_PORT;
  let seq = 0;
  let frames = 0;
  let last = 0;
  const minGap = 1000 / (opts.maxFps ?? 60);
  return {
    hello(m) {
      if (!isPrivate(m?.ip)) throw new Error("need the controller's LAN IP");
      ip = m.ip;
      if (process.env.LED_BRIDGE_TEST_LOOPBACK === '1' && Number.isInteger(m.port)) port = m.port;
      if (testMode() && ip === TEST_IP) {
        ip = '127.0.0.1';
        port = Number(process.env.LED_BRIDGE_TEST_UDP) || port;
      }
    },
    frame(buf) {
      if (!ip) return false;
      if (buf.length === 0 || buf.length > 4000 * 3 || buf.length % 3) return false;
      const now = Date.now();
      if (now - last < minGap * 0.8) return false;
      last = now;
      seq = (seq % 15) + 1;
      for (const p of ddpPackets(new Uint8Array(buf.buffer, buf.byteOffset, buf.length), seq)) sock.send(p, port, ip);
      frames++;
      return true;
    },
    get frames() { return frames; },
    close() { try { sock.close(); } catch { /* already closed */ } },
  };
}

// --------------------------------------------------------------------------------------- activity diary
// Every click, setting change and controller event the page reports lands here, in a file that survives a crashed or frozen tab.
const ACTIVITY_FILE = join(homedir(), '.led-letter-activity.log');
const seenActivity = new Set();
export function appendActivity(e, backlog = false) {
  if (!e || typeof e !== 'object') return;
  const key = `${e.at}|${e.kind}|${e.text}`;
  if (backlog) {
    if (seenActivity.has(key)) return;
  }
  seenActivity.add(key);
  if (seenActivity.size > 4000) seenActivity.clear();
  const line = `${String(e.at).slice(0, 30)} +${((Number(e.ms) || 0) / 1000).toFixed(1)}s ${String(e.kind).slice(0, 10).padEnd(8)} ${String(e.text).replace(/[\r\n]+/g, ' ').slice(0, 300)}\n`;
  try {
    if (existsSync(ACTIVITY_FILE) && statSync(ACTIVITY_FILE).size > 2e6) renameSync(ACTIVITY_FILE, ACTIVITY_FILE + '.1');
    appendFileSync(ACTIVITY_FILE, line, { mode: 0o600 });
  } catch { /* the diary must never take the bridge down */ }
}
export function activityTail(lines = 150, sinceMinutes) {
  let text = '';
  try { text = readFileSync(ACTIVITY_FILE, 'utf8'); } catch { return 'No activity recorded yet.'; }
  let all = text.split('\n').filter(Boolean);
  if (sinceMinutes) {
    const cut = Date.now() - sinceMinutes * 60000;
    all = all.filter((l) => { const t = Date.parse(l.slice(0, 24)); return !Number.isFinite(t) || t >= cut; });
  }
  return all.slice(-Math.min(Math.max(lines, 1), 1500)).join('\n');
}

// --------------------------------------------------------------------------------------- daemon
async function serve() {
  const { WebSocketServer } = await import('ws');
  const token = loadToken();
  let app = null; // the connected browser tab
  let appInfo = null;
  let nextId = 1;
  const pending = new Map();

  const call = (method, params, timeoutMs = 20000) =>
    new Promise((resolve, reject) => {
      if (!app || app.readyState !== 1) return reject(new Error('The web app is not connected. Open the app and switch on "Let Claude control this app" (Hardware tab).'));
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`The app did not answer ${method} within ${timeoutMs / 1000}s`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      app.send(JSON.stringify({ id, method, params: params ?? {} }));
    });

  const server = http.createServer(async (req, res) => {
    const send = (code, body) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    // The one thing a page may ask directly: set the boot preset. Only from an allowlisted origin, only on a LAN address.
    if (req.url === '/app/boot-preset' || req.url === '/app/push-presets' || req.url === '/app/wled') {
      const origin = req.headers.origin ?? '';
      if (!ORIGINS.has(origin)) return send(403, { error: 'origin not allowed' });
      const cors = { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type', 'access-control-allow-private-network': 'true', vary: 'origin' };
      if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
      if (req.method !== 'POST') { res.writeHead(405, cors); return res.end(); }
      let raw = '';
      const big = req.url === '/app/push-presets';
      req.on('data', (c) => { raw += c; if (raw.length > (big ? 700000 : req.url === '/app/wled' ? 30000 : 2000)) req.destroy(); });
      req.on('end', async () => {
        let out;
        try {
          const b = JSON.parse(raw);
          out = { code: 200, body: { result: req.url === '/app/wled' ? await wledProxy({ ip: String(b.ip), method: b.method, path: b.path, body: b.body }) : big ? await pushPresets(String(b.ip), b.presets, b.boot, fetch, b.wiring) : await setBootPreset(String(b.ip), Number(b.ps)) } };
        } catch (e) {
          out = { code: 200, body: { error: e instanceof Error ? e.message : String(e) } };
        }
        res.writeHead(out.code, { ...cors, 'content-type': 'application/json' });
        res.end(JSON.stringify(out.body));
      });
      return;
    }
    if (req.headers.origin) return send(403, { error: 'browser requests are not allowed' });
    if (req.headers['x-bridge-token'] !== token) return send(401, { error: 'bad or missing x-bridge-token' });
    if (req.method === 'GET' && req.url === '/status') return send(200, { appConnected: !!app && app.readyState === 1, app: appInfo });
    if (req.method === 'POST' && req.url === '/call') {
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 1e6) return send(413, { error: 'too large' });
      }
      try {
        const { method, params, timeoutMs } = JSON.parse(body);
        if (method === 'device') return send(200, { result: await deviceOp(params ?? {}, call) });
        if (method === 'activity_tail') return send(200, { result: activityTail(Number(params?.lines) || 150, Number(params?.sinceMinutes) || undefined) });
        if (method === 'controller_http') return send(200, { result: await controllerHttp(params ?? {}, call) });
        return send(200, { result: await call(method, params, timeoutMs) });
      } catch (e) {
        return send(200, { error: e instanceof Error ? e.message : String(e) });
      }
    }
    send(404, { error: 'not found' });
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 4e6 });
  const streamWss = new WebSocketServer({ noServer: true, maxPayload: 13000 });
  streamWss.on('connection', (ws) => {
    const sess = makeStreamSession();
    let ready = false;
    const stats = setInterval(() => { if (ws.readyState === 1 && ready) ws.send(JSON.stringify({ frames: sess.frames })); }, 1000);
    ws.on('message', (data, isBinary) => {
      try {
        if (!isBinary) {
          sess.hello(JSON.parse(String(data)));
          ready = true;
          ws.send(JSON.stringify({ ready: true }));
        } else sess.frame(Buffer.isBuffer(data) ? data : Buffer.concat(data));
      } catch (e) {
        ws.send(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }));
      }
    });
    ws.on('close', () => { clearInterval(stats); sess.close(); });
  });
  server.on('upgrade', (req, socket, head) => {
    if (!ORIGINS.has(req.headers.origin ?? '')) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      return socket.destroy();
    }
    if (req.url === '/stream') return streamWss.handleUpgrade(req, socket, head, (ws) => streamWss.emit('connection', ws, req));
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });
  wss.on('connection', (ws, req) => {
    if (app && app !== ws) app.close(4000, 'replaced by a newer tab');
    app = ws;
    appInfo = { origin: req.headers.origin, since: new Date().toISOString() };
    console.log(`app connected from ${req.headers.origin}`);
    ws.on('message', (data) => {
      let msg;
      try {
        msg = JSON.parse(String(data));
      } catch {
        return;
      }
      if (msg.hello) {
        appInfo = { ...appInfo, ...msg.hello };
        appendActivity({ at: new Date().toISOString(), ms: 0, kind: 'session', text: '--- app connected to the bridge ---' });
      }
      if (msg.activityBacklog && Array.isArray(msg.activityBacklog)) for (const e of msg.activityBacklog.slice(-120)) appendActivity(e, true);
      if (msg.activity) appendActivity(msg.activity);
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(msg.error));
      else p.resolve(msg.result);
    });
    ws.on('close', () => {
      if (app === ws) {
        app = null;
        console.log('app disconnected');
      }
    });
  });
  server.listen(PORT, HOST, () => console.log(`led-letter bridge on http://${HOST}:${PORT} (token in ${TOKEN_FILE})`));
}

// ------------------------------------------------------------------------------------------ mcp
async function daemon(method, path, body) {
  const token = loadToken();
  const res = await fetch(`http://${HOST}:${PORT}${path}`, {
    method,
    headers: { 'x-bridge-token': token, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return res.json();
}

async function ensureDaemon() {
  try {
    await daemon('GET', '/status');
    return;
  } catch {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'serve'], { detached: true, stdio: 'ignore' });
    child.unref();
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 250));
      try {
        await daemon('GET', '/status');
        return;
      } catch {
        /* still starting */
      }
    }
    throw new Error('could not start the bridge daemon');
  }
}

async function mcp() {
  const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js');
  const { StdioServerTransport } = await import('@modelcontextprotocol/sdk/server/stdio.js');
  const { z } = await import('zod');
  const server = new McpServer({ name: 'led-letter-studio', version: '1.0.0' });

  const run = async (method, params = {}, timeoutMs) => {
    try {
      await ensureDaemon();
      const out = await daemon('POST', '/call', { method, params, timeoutMs });
      if (out.error) return { isError: true, content: [{ type: 'text', text: out.error }] };
      return { content: [{ type: 'text', text: JSON.stringify(out.result, null, 2) }] };
    } catch (e) {
      return { isError: true, content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }] };
    }
  };
  const tool = (name, description, shape, method, map = (a) => a) =>
    server.tool(name, description, shape, async (args) => run(method, map(args)));

  tool('app_state', 'Everything about the app right now: serial connection, controller readings (WLED info), stream statistics, the Test tab settings, estimated current, and the recent serial log (boot/reset messages appear there).', {}, 'get_state');
  tool('app_log', 'Recent serial/app log lines (newest last). Reset reasons such as "rst:0xf (BROWNOUT_RST)" show up here.', { lines: z.number().int().min(1).max(200).optional() }, 'get_log');
  tool('serial_connect', 'Open the controller USB serial port that the browser was already granted (no click needed). The user must have pressed Connect once in the app to grant it.', {}, 'serial_connect');
  tool('serial_disconnect', 'Close the serial port.', {}, 'serial_disconnect');
  tool('controller_readback', 'Ask WLED for fresh state and info over serial (frame rate, current estimate, free memory, uptime, realtime status).', {}, 'readback');
  tool('controller_json', 'Send one WLED JSON state command over USB serial and return the reply. Cannot change Wi-Fi settings.', { json: z.string().describe('A single JSON object, e.g. {"on":true,"bri":60}') }, 'request_json');
  tool(
    'test_run',
    'Configure the Test tab and optionally start streaming to the controller. letters: letter characters in wiring order, e.g. ["M","E"] (first occurrence in the sign) or instance ids like "0-0". pattern: solid, probe, walk, inspect, firstN, markers, rainbow, sweep, checker, fade, ramp or step. params may include color [r,g,b], master 0-1, speed, trail, index, count, every, probe 0-3, axis x|y, neighbors. step: step name or id when pattern is step.',
    {
      letters: z.array(z.string()).optional(),
      pattern: z.string().optional(),
      params: z.record(z.any()).optional(),
      step: z.string().optional(),
      fps: z.number().int().min(1).max(60).optional(),
      start: z.boolean().optional().describe('Start streaming after configuring (default true)'),
    },
    'test_run',
  );
  tool('test_stop', 'Stop streaming the test pattern.', {}, 'test_stop');
  tool('show_push', 'Save the Studio show to the controller (presets + playlist) and optionally start it.', { start: z.boolean().optional() }, 'show_push');
  tool('controller_off', 'Turn the LEDs off through WLED.', {}, 'all_off');
  server.tool(
    'controller_http',
    'Talk to the controller over Wi-Fi (bypasses USB serial, so it works when the serial side is hung). action: info (uptime, realtime status, current estimate), state, or reboot (restarts the controller).',
    { action: z.enum(['info', 'state', 'reboot']), ip: z.string().optional() },
    async (args) => run('controller_http', args),
  );
  tool(
    'device',
    'Save to / restore from the controller itself. action: backup (copies the controller\'s cfg.json and presets.json to ~/.led-letter-backups, run this before changing LED or network settings), save_project (stores the sign project + custom patterns on the controller\'s flash and reads it back to verify), load_project (loads that bundle back into the app), set_baud (backs up, sets the controller\'s own USB serial speed, verifies, reboots), verify_wifi (reboots it and confirms it rejoins Wi-Fi by itself, proving the network is stored on the board), set_boot (ps = preset or playlist id: the controller starts it by itself at every power-on; verified), files (list files on the controller).',
    { action: z.enum(['backup', 'save_project', 'load_project', 'files', 'set_baud', 'verify_wifi', 'set_boot']), ip: z.string().optional(), baud: z.number().int().optional(), ps: z.number().int().optional() },
    async (args) => run('device', args, 40000),
  );
  tool(
    'pattern_define',
    'Create or replace a custom LED pattern live (no page reload, no deploy), and select it. spec: { id (lowercase), label, expect?, params?: {name: number}, lets?: [[name, expr]], rgb: [r,g,b] each 0-255 OR hsv: [h,s,v] each 0-1 }. Expressions are per LED. Variables: i n t x y nx ny u (0..1 along the wire) owner owners outer ring ringN pi speed master index count every trail, plus your params and earlier lets. Functions: sin cos tan abs floor ceil round sqrt exp log sign frac pow min max mod clamp mix step smooth tri hash(i,salt) pulse(x,width) if(c,a,b). Operators: + - * / % ^ < <= > >= == != && || ! ?:. A broken definition is rejected with a message and the old one keeps running. Then use test_run with pattern "custom:<id>".',
    { spec: z.record(z.any()), select: z.boolean().optional() },
    'pattern_define',
  );
  tool('pattern_remove', 'Delete a custom pattern by id.', { id: z.string() }, 'pattern_remove');
  tool('pattern_list', 'List the custom patterns saved in the browser.', {}, 'pattern_list');
  tool(
    'remap_set',
    'Re-map one letter\'s LED wiring. letter: char or id like "0-1". Give first+last (1-based hole numbers) to build an order between them, or order (array of 0-based hole indexes, a permutation), or reverse:true, or extras: [[x,y],...] (mm, letter-local) for LEDs the design lacks, or reset:true. Returns the resulting order and the longest hop in mm (a 4 in pixel string cannot span more than about 104).',
    { letter: z.string(), first: z.number().int().optional(), last: z.number().int().optional(), order: z.array(z.number().int()).optional(), reverse: z.boolean().optional(), extras: z.array(z.array(z.number())).optional(), reset: z.boolean().optional() },
    'remap_set',
  );
  tool('serial_baud', 'Set the speed the web app opens the USB port at (must match the controller) and reconnect.', { baud: z.number().int() }, 'set_serial_baud');
  tool('show_map_colors', 'Replace exact colours everywhere in the Studio show, e.g. pairs [[[255,40,30],[255,0,0]]]. Then call push_show to save it to the controller.', { pairs: z.array(z.array(z.array(z.number()))) }, 'show_map_colors');
  tool('push_show', 'Do what the big Push show button does: save every preset and the playlist to the controller memory over USB, start it, and set it as the boot preset so it plays after a power cycle (verified by read-back).', {}, 'push_and_boot');
  server.tool('app_activity', 'The diary of what the user did in the app (clicks, tab changes, Test-tab settings, pushes) and what the app and controller did in response (stream start/stop, controller restarts, errors), with a heartbeat every 10 s. Read this when something crashed to see exactly what led up to it. Kept in a file, so it works even when the page has frozen or reloaded. Lines marked PREVIOUS SESSION DID NOT END CLEANLY mean the page died there.', { lines: z.number().int().min(1).max(1500).optional(), sinceMinutes: z.number().min(1).max(1440).optional() }, async (a) => run('activity_tail', a));
  tool('app_activity_clear', 'Clear the activity diary in the page (the file on disk keeps its history).', {}, 'clear_activity');
  tool('net_connect', 'Connect the app to the controller over Wi-Fi through the bridge (no USB). Uses the remembered address unless ip is given.', { ip: z.string().optional() }, 'net_connect');
  tool('app_errors', 'Errors and crashes the web app recorded (render errors, uncaught errors, rejected promises).', {}, 'get_errors');
  tool('app_errors_clear', 'Clear the recorded errors.', {}, 'clear_errors');
  tool('reload_app', 'Reload the web page (to pick up a new deploy). Afterwards call serial_connect to reopen the USB port.', {}, 'reload');
  tool('set_tab', 'Switch the app tab.', { tab: z.enum(['sign', 'wiring', 'studio', 'hardware', 'test']) }, 'set_tab');

  await server.connect(new StdioServerTransport());
}

const mode = process.argv[2];
if (mode === 'serve') await serve();
else if (mode === 'mcp') await mcp();
else {
  console.error('usage: node bridge.js serve | mcp');
  process.exit(2);
}
