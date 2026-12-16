// Shared harness for the e2e suites. Each suite gets its own bridge, fake controller, browser and temp HOME,
// so suites can run at the same time. The built app is served by one shared `vite preview` (E2E_WEB) or a private one.
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), dgram = require('dgram'), net = require('net');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const CHROME = process.env.E2E_CHROME || os.homedir() + '/.cache/ms-playwright/chromium_headless_shell-1259/chrome-headless-shell-linux64/chrome-headless-shell';

/** A fake WLED: HTTP (/json/*, /upload, files) and UDP (DDP). Everything it receives is kept for the tests to inspect. */
function startFakeController() {
  const fake = {
    files: new Map([['/presets.json', '{"0":{}}']]),
    ledIns: [{ start: 0, len: 208, pin: [16], order: 1, type: 22, maxpwr: 2500 }, { start: 208, len: 208, pin: [12], order: 1, type: 22, maxpwr: 850 }],
    def: { ps: 0, on: true },
    ddp: [],
    posted: [],
  };
  const httpServer = http.createServer((rq, rs) => {
    const chunks = [];
    rq.on('data', (c) => chunks.push(c));
    rq.on('end', () => {
      const raw = Buffer.concat(chunks).toString();
      if (rq.method === 'POST' && rq.url !== '/upload') fake.posted.push(raw);
      rs.setHeader('content-type', 'application/json');
      if (rq.method === 'POST' && rq.url === '/upload') {
        const name = /filename="([^"]+)"/.exec(raw)?.[1];
        const start = raw.indexOf('\r\n\r\n') + 4, end = raw.lastIndexOf('\r\n--');
        fake.files.set(name, raw.slice(start, end));
        return rs.end('OK');
      }
      if (rq.url === '/json/cfg') {
        if (rq.method === 'POST') {
          const j = JSON.parse(raw);
          if (j.def) fake.def = { ...fake.def, ...j.def };
          if (j.hw?.led?.ins) fake.ledIns = j.hw.led.ins;
          return rs.end('{"success":true}');
        }
        return rs.end(JSON.stringify({ def: fake.def, hw: { led: { ins: fake.ledIns } }, nw: { ins: [] } }));
      }
      if (rq.url === '/json/info') return rs.end(JSON.stringify({ ver: '0.15.4', name: 'FakeWLED', ip: '10.9.9.9', uptime: 100, freeheap: 100000, live: fake.ddp.length > 0, leds: { count: 540, maxseg: 32, pwr: 100, maxpwr: 850 }, wifi: { signal: 80 } }));
      if (rq.url === '/json/state') return rs.end(rq.method === 'POST' ? '{"success":true}' : JSON.stringify({ on: true, bri: 128 }));
      if (rq.method === 'GET' && fake.files.has(rq.url)) return rs.end(fake.files.get(rq.url));
      rs.statusCode = 404;
      rs.end('{}');
    });
  });
  const udp = dgram.createSocket('udp4');
  udp.on('message', (m) => fake.ddp.push(Buffer.from(m)));
  return Promise.all([new Promise((r) => httpServer.listen(0, '127.0.0.1', r)), new Promise((r) => udp.bind(0, '127.0.0.1', r))]).then(() => ({
    fake,
    httpPort: httpServer.address().port,
    udpPort: udp.address().port,
    close: () => { httpServer.close(); udp.close(); },
  }));
}

/** Serve web/dist: reuse E2E_WEB if the runner already started one, otherwise start a private preview. */
async function webServer() {
  if (process.env.E2E_WEB) return { port: Number(process.env.E2E_WEB), stop: () => {} };
  const port = await freePort();
  const p = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort'], { cwd: path.join(__dirname, '../../web'), stdio: 'ignore', detached: true });
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`http://localhost:${port}/`)).ok) break; } catch { /* starting */ } await sleep(250); }
  return { port, stop: () => { try { process.kill(-p.pid); } catch { /* already gone */ } } };
}

async function suite(name, body) {
  const t0 = Date.now();
  let fails = 0;
  const check = (n, ok, extra = '') => { console.log(`[${name}] ${ok ? 'PASS' : 'FAIL'}  ${n}${extra ? '  ' + extra : ''}`); if (!ok) fails++; };
  const home = fs.mkdtempSync(path.join(os.tmpdir(), `e2e-${name}-`));
  const web = await webServer();
  const WPORT = web.port;
  const BPORT = await freePort();
  const ctl = await startFakeController();
  const bridge = spawn('node', ['bridge.js', 'serve'], {
    cwd: path.join(__dirname, '../mcp-bridge'),
    env: { ...process.env, HOME: home, LED_BRIDGE_PORT: String(BPORT), LED_BRIDGE_ORIGINS: `http://localhost:${WPORT}`, LED_BRIDGE_TEST_LOOPBACK: '1', LED_BRIDGE_TEST_HTTP: `127.0.0.1:${ctl.httpPort}`, LED_BRIDGE_TEST_UDP: String(ctl.udpPort) },
    stdio: 'ignore',
    detached: true,
  });
  let token = '';
  for (let i = 0; i < 80; i++) {
    try { token = fs.readFileSync(path.join(home, '.led-letter-bridge-token'), 'utf8').trim(); if (token && (await fetch(`http://127.0.0.1:${BPORT}/status`, { headers: { 'x-bridge-token': token } })).ok) break; } catch { /* starting */ }
    await sleep(100);
  }
  const call = async (method, params = {}) => (await fetch(`http://127.0.0.1:${BPORT}/call`, { method: 'POST', headers: { 'x-bridge-token': token, 'content-type': 'application/json' }, body: JSON.stringify({ method, params }) })).json();
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  const init = ([bp]) => { localStorage.setItem('led-letter-studio:remote', '1'); localStorage.setItem('led-letter-studio:bridge-port', String(bp)); localStorage.setItem('led-letter-studio:replace-wait', '3000'); };
  await ctx.addInitScript(init, [BPORT]);
  const open = async () => {
    await page.goto(`http://localhost:${WPORT}/`, { waitUntil: 'networkidle' });
    for (let i = 0; i < 60; i++) { const r = await call('get_state'); if (!r.error && r.result.app.signLetters) return r; await sleep(200); }
    throw new Error('app never connected');
  };
  try {
    await body({ page, ctx, call, check, sleep, open, WPORT, BPORT, home, fake: ctl.fake, fs, path, errs });
    check('no uncaught page errors during the run', errs.length === 0, errs.join(' | ').slice(0, 300));
  } catch (e) {
    check('suite ran to the end', false, (e && e.message) || String(e));
  } finally {
    await page.screenshot({ path: path.join(os.tmpdir(), `led-e2e-${name}.png`) }).catch(() => {});
    await browser.close().catch(() => {});
    try { process.kill(-bridge.pid); } catch { /* already gone */ }
    ctl.close();
    web.stop();
  }
  console.log(`[${name}] ${fails ? fails + ' FAILED' : 'all passed'} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  process.exit(fails ? 1 : 0);
}

module.exports = { suite };
