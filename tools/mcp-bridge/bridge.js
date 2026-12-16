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
import { existsSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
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

// Talk to the controller over Wi-Fi directly (works when its USB serial side is hung). Private addresses only.
async function controllerHttp(params, call) {
  let ip = params.ip;
  if (!ip) {
    const st = await call('get_state', {}, 8000);
    ip = st?.controller?.ip;
  }
  if (!ip || !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)) throw new Error('need the controller\'s LAN IP (pass ip, or connect the app so it can report it)');
  const action = params.action ?? 'info';
  const base = `http://${ip}`;
  if (action === 'info') return (await fetch(`${base}/json/info`, { signal: AbortSignal.timeout(5000) })).json();
  if (action === 'state') return (await fetch(`${base}/json/state`, { signal: AbortSignal.timeout(5000) })).json();
  if (action === 'reboot') {
    const r = await fetch(`${base}/json/state`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"rb":true}', signal: AbortSignal.timeout(5000) });
    return r.json();
  }
  throw new Error('action must be info, state or reboot');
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
        if (method === 'controller_http') return send(200, { result: await controllerHttp(params ?? {}, call) });
        return send(200, { result: await call(method, params, timeoutMs) });
      } catch (e) {
        return send(200, { error: e instanceof Error ? e.message : String(e) });
      }
    }
    send(404, { error: 'not found' });
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 4e6 });
  server.on('upgrade', (req, socket, head) => {
    if (!ORIGINS.has(req.headers.origin ?? '')) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      return socket.destroy();
    }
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
      if (msg.hello) appInfo = { ...appInfo, ...msg.hello };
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
