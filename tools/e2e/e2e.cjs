// End-to-end: real built app in headless Chromium + real bridge daemon, driven through the bridge like Claude does.
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), dgram = require('dgram');
const BPORT = 8798, WPORT = 4399;
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-'));
let fail = 0;
const check = (n, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${extra ? '  ' + extra : ''}`); if (!ok) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const web = spawn('npx', ['vite', 'preview', '--port', String(WPORT), '--strictPort'], { cwd: path.join(__dirname, '../../web'), stdio: 'ignore' });
  // A fake WLED: HTTP for /json/state and /json/info, UDP for DDP.
  const posted = []; const ddp = [];
  const fakeHttp = http.createServer((rq, rs) => {
    let b = ''; rq.on('data', (c) => (b += c)); rq.on('end', () => {
      if (rq.method === 'POST') posted.push(b);
      rs.setHeader('content-type', 'application/json');
      if (rq.url === '/json/info') return rs.end(JSON.stringify({ ver: '0.15.4', name: 'FakeWLED', ip: '10.9.9.9', uptime: 100, freeheap: 100000, live: ddp.length > 0, leds: { count: 540, maxseg: 32, pwr: 100, maxpwr: 850 }, wifi: { signal: 80 } }));
      if (rq.url === '/json/state') return rs.end(rq.method === 'POST' ? '{"success":true}' : JSON.stringify({ on: true, bri: 128 }));
      rs.statusCode = 404; rs.end('{}');
    });
  });
  await new Promise((r) => fakeHttp.listen(0, '127.0.0.1', r));
  const fakeUdp = dgram.createSocket('udp4');
  fakeUdp.on('message', (m) => ddp.push(Buffer.from(m)));
  await new Promise((r) => fakeUdp.bind(0, '127.0.0.1', r));
  const bridge = spawn('node', ['bridge.js', 'serve'], { cwd: path.join(__dirname, '../mcp-bridge'), env: { ...process.env, HOME: home, LED_BRIDGE_PORT: String(BPORT), LED_BRIDGE_ORIGINS: `http://localhost:${WPORT}`, LED_BRIDGE_TEST_LOOPBACK: '1', LED_BRIDGE_TEST_HTTP: `127.0.0.1:${fakeHttp.address().port}`, LED_BRIDGE_TEST_UDP: String(fakeUdp.address().port) }, stdio: 'ignore' });
  await sleep(2500);
  const token = fs.readFileSync(path.join(home, '.led-letter-bridge-token'), 'utf8').trim();
  const call = async (method, params = {}) => (await fetch(`http://127.0.0.1:${BPORT}/call`, { method: 'POST', headers: { 'x-bridge-token': token, 'content-type': 'application/json' }, body: JSON.stringify({ method, params }) })).json();
  const browser = await chromium.launch({ executablePath: os.homedir() + '/.cache/ms-playwright/chromium_headless_shell-1259/chrome-headless-shell-linux64/chrome-headless-shell', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  await page.addInitScript(([bp]) => { localStorage.setItem('led-letter-studio:remote', '1'); localStorage.setItem('led-letter-studio:bridge-port', String(bp)); }, [BPORT]);
  const open = async () => { await page.goto(`http://localhost:${WPORT}/`, { waitUntil: 'networkidle' }); for (let i = 0; i < 40; i++) { const r = await call('get_state'); if (!r.error && r.result.app.signLetters) return r; await sleep(300); } throw new Error('app never connected'); };
  try {
    let st = (await open()).result;
    check('app connects to the bridge and loads the sign', st.app.signLetters > 0, `${st.app.signLetters} letters, ${st.app.signLeds} LEDs`);
    const baseLeds = st.app.signLeds;

    // ---- live patterns
    let r = await call('pattern_define', { spec: { id: 'blur', label: 'Blur', lets: [['h', 'hash(i, 3)']], hsv: ['frac(h + t * (0.04 + h * 0.2))', '1', '0.8'] } });
    check('define a pattern live', !r.error && r.result.ok, r.error ?? '');
    r = await call('pattern_define', { spec: { id: 'bad', label: 'Bad', rgb: ['nope(', '0', '0'] } });
    check('a broken pattern is rejected with a reason', /rgb\[0\]/.test(r.error ?? ''), r.error ?? '');
    r = await call('test_run', { letters: ['M', 'E'], pattern: 'custom:blur', start: false, params: { master: 0.2 } });
    check('test_run selects the custom pattern, panel mounts, 92 LEDs', r.result?.test.pattern === 'custom:blur' && r.result.test.panelMounted && r.result.test.leds === 92, JSON.stringify(r.result?.test ?? r.error).slice(0, 160));
    r = await call('test_run', { pattern: 'does-not-exist', start: false });
    check('unknown pattern name gives a helpful error, page survives', /Unknown pattern/.test(r.error ?? ''));
    await page.getByTestId('custom-patterns').waitFor({ timeout: 3000 });
    check('custom pattern button shows in the UI', (await page.getByTestId('custom-patterns').innerText()).includes('Blur'));
    // edit live: change definition, UI keeps working, no reload
    r = await call('pattern_define', { spec: { id: 'blur', label: 'Blur v2', rgb: ['255', '0', '0'] } });
    await sleep(300);
    check('edit a pattern with no refresh', (await page.getByTestId('custom-patterns').innerText()).includes('Blur v2'));

    // ---- remap
    r = await call('remap_set', { letter: 'E', extras: [[10, 10]] });
    check('add an extra LED to the E', !r.error && r.result.holes > 0, r.error ?? JSON.stringify(r.result));
    st = (await call('get_state')).result;
    check('sign total grows by one', st.app.signLeds === baseLeds + 1, `${baseLeds} -> ${st.app.signLeds}`);
    const holes = r.result.holes;
    r = await call('remap_set', { letter: 'E', first: 1, last: holes });
    check('build an order first..last', !r.error && r.result.order[0] === 0 && r.result.order[holes - 1] === holes - 1 && new Set(r.result.order).size === holes, r.error ?? `hop ${r.result?.longestHopMm}mm`);
    r = await call('remap_set', { letter: 'E', order: [0, 0, 1] });
    check('a bad order is refused', /exactly once/.test(r.error ?? ''), r.error ?? '');
    r = await call('remap_set', { letter: 'E', reverse: true });
    check('reverse works', !r.error && r.result.order[0] === holes - 1, r.error ?? '');
    r = await call('remap_set', { letter: 'Z' });
    check('unknown letter is refused', !!r.error);

    // ---- remap UI by clicks
    await call('test_run', { letters: ['E'], pattern: 'walk', start: false });
    await page.getByTestId('remap').waitFor({ timeout: 4000 });
    check('remap panel shows on a single letter', true);
    await page.getByText('Click FIRST LED').click();
    await page.getByTestId('hole-3').click();
    await page.getByTestId('hole-' + (holes - 2)).click();
    await page.getByText('Build order', { exact: true }).click();
    const msg = await page.getByTestId('remap-msg').innerText();
    check('click first/last then build via the UI', /Order built/.test(msg), msg);
    await page.getByText('Add extra LED').click();
    const box = await page.getByTestId('remap-svg').boundingBox();
    await page.mouse.click(box.x + box.width * 0.9, box.y + box.height * 0.5);
    st = (await call('get_state')).result;
    check('add an extra LED by clicking on the letter', st.app.signLeds === baseLeds + 2, `${st.app.signLeds}`);
    await page.getByText('Reset to design').click();
    st = (await call('get_state')).result;
    check('reset to design restores the count', st.app.signLeds === baseLeds, `${st.app.signLeds}`);
    await page.getByText('Hand-wire: click in order').click();

    // ---- persistence across reload
    await call('remap_set', { letter: 'E', extras: [[10, 10]] });
    await call('test_run', { letters: ['M', 'E'], pattern: 'custom:blur', start: false, params: { master: 0.33 }, fps: 25 });
    await call('set_tab', { tab: 'test' });
    await sleep(500);
    st = (await open()).result;
    check('settings survive a reload: tab', st.app.tab === 'test', st.app.tab);
    check('settings survive a reload: pattern, fps, brightness', st.test.pattern === 'custom:blur' && st.test.fps === 25 && st.test.params.master === 0.33, `${st.test.pattern} ${st.test.fps} ${st.test.params.master}`);
    check('custom patterns survive a reload', st.customPatterns.includes('blur'));
    check('remap survives a reload', st.app.signLeds === baseLeds + 1, `${st.app.signLeds}`);

    // ---- corrupt storage must not brick the app
    await page.evaluate(() => { localStorage.setItem('led-letter-studio:test', '{"state":{"pattern":"zzz","params":"bad","picked":"x"},"version":1}'); localStorage.setItem('led-letter-studio:patterns', '{"state":{"specs":[{"id":"x","label":"x","rgb":["bad(","0","0"]},5,null]},"version":1}'); });
    st = (await open()).result;
    check('corrupt saved settings fall back instead of crashing', st.app.signLetters > 0 && st.test.pattern !== 'zzz' && st.customPatterns.length === 0, `${st.test.pattern}`);
    await page.evaluate(() => { localStorage.setItem('led-letter-studio:project', 'not json at all'); });
    st = (await open()).result;
    check('corrupt project storage falls back to a new project', st.app.signLetters > 0);

    // ---- big push button
    await call('set_tab', { tab: 'studio' });
    await page.getByTestId('push-show').waitFor({ timeout: 4000 });
    const btn = page.getByRole('button', { name: 'Push show to controller' });
    check('big Push show button is at the bottom of the Studio tab and disabled without a controller', await btn.isDisabled());
    const bb = await btn.boundingBox();
    check('the button is large', bb.height >= 44 && bb.width >= 200, `${bb.width}x${bb.height}`);
    await call('set_tab', { tab: 'wiring' });
    const wb = page.getByRole('button', { name: 'Push wiring to controller' });
    await wb.waitFor({ timeout: 4000 });
    check('the Wiring tab has a Push wiring button, disabled without a controller', await wb.isDisabled());
    await call('set_tab', { tab: 'studio' });
    r = await call('push_and_boot');
    check('push without a connected controller fails clearly instead of hanging', !!r.error, r.error ?? '');

    // ---- remembered controller address (cookie)
    st = (await call('get_state')).result;
    check('no controller remembered at first', st.savedController === null);
    await ctx.addCookies([{ name: 'led_controller', value: encodeURIComponent(JSON.stringify({ ip: '10.9.9.9', name: 'WLED-Gledopto', at: 'x' })), url: `http://localhost:${WPORT}/` }]);
    st = (await open()).result;
    check('the cookie is read on load', st.savedController?.ip === '10.9.9.9', JSON.stringify(st.savedController));
    check('auto-connect ran and reported', ['none', 'usb', 'wifi'].includes(st.autoConnect.auto), JSON.stringify(st.autoConnect));
    await ctx.clearCookies();
    await ctx.addCookies([{ name: 'led_controller', value: encodeURIComponent(JSON.stringify({ ip: '8.8.8.8' })), url: `http://localhost:${WPORT}/` }]);
    await page.evaluate(() => localStorage.removeItem('led-letter-studio:controller'));
    st = (await open()).result;
    check('a public address in the cookie is ignored', st.savedController === null, JSON.stringify(st.savedController));

    // ---- error boundary
    await call('set_tab', { tab: 'test' });
    await page.evaluate(() => { localStorage.setItem('led-letter-studio:test', JSON.stringify({ state: { pattern: 'walk', picked: ['0-0'] }, version: 1 })); });
    await page.evaluate(() => { window.dispatchEvent(new ErrorEvent('error', { error: new Error('synthetic window error'), message: 'synthetic window error' })); });
    r = await call('app_errors' === 'x' ? '' : 'get_errors');
    check('stray errors are recorded and readable through the bridge', (r.result ?? []).some((e) => /synthetic/.test(e.message)));
    r = await call('clear_errors');
    r = await call('get_errors');
    check('errors can be cleared', (r.result ?? []).length === 0);

    // ---- Wi-Fi link (no USB at all)
    await call('set_tab', { tab: 'hardware' });
    st = (await call('get_state')).result;
    check('the page never opens USB by itself', st.serial.open === false && st.serial.mode !== 'usb', JSON.stringify(st.serial));
    await page.getByLabel('Controller address').fill('10.9.9.9');
    await page.getByTestId('connect-wifi').click();
    for (let i = 0; i < 20; i++) { st = (await call('get_state')).result; if (st.serial.connected) break; await sleep(250); }
    check('Connect over Wi-Fi works through the bridge', st.serial.connected === true && st.serial.mode === 'net', JSON.stringify(st.serial));
    check('controller info arrives over Wi-Fi', st.controller?.name === 'FakeWLED' && st.controller.leds.count === 540, JSON.stringify(st.controller).slice(0, 120));
    await call('set_tab', { tab: 'studio' });
    check('Push show is enabled when connected over Wi-Fi', await page.getByRole('button', { name: 'Push show to controller' }).isEnabled());
    await call('set_tab', { tab: 'test' });
    await call('test_run', { letters: ['0-3'], pattern: 'solid', params: { color: [10, 200, 30], master: 1 }, start: true });
    await sleep(1500);
    st = (await call('get_state')).result;
    check('streaming over Wi-Fi is on', st.serial.streaming === true && st.stream.sent > 5, JSON.stringify(st.stream));
    const frames = []; let cur = [];
    for (const p of ddp) { cur.push(p); if (p[0] & 1) { frames.push(Buffer.concat(cur.map((q) => q.subarray(10)))); cur = []; } }
    const last = frames[frames.length - 1];
    check('DDP frames arrive at the controller', frames.length > 5, `${frames.length} frames`);
    check('the frame spans pixel 0 to the end of the picked letter (174 pixels)', last && last.length === 174 * 3, `${last?.length}`);
    const px = (i) => [last[i * 3], last[i * 3 + 1], last[i * 3 + 2]].join(',');
    check('the picked letter lights at ITS pixels (133-173) and everything before is dark', px(133) === '10,200,30' && px(173) === '10,200,30' && px(132) === '0,0,0' && px(0) === '0,0,0', `${px(0)} ${px(132)} ${px(133)} ${px(173)}`);
    await call('test_stop');
    await call('serial_disconnect');
    st = (await call('get_state')).result;
    check('disconnect returns to not connected', st.serial.connected === false);
    await page.reload(); await sleep(1500);
    await page.evaluate(() => localStorage.setItem('x', '1'));

    // ---- two tabs must not fight over the bridge
    const countConn = () => (fs.readFileSync(path.join(home, '.led-letter-activity.log'), 'utf8').match(/app connected to the bridge/g) || []).length;
    const before = countConn();
    const page2 = await ctx.newPage();
    await page2.addInitScript(([bp]) => { localStorage.setItem('led-letter-studio:remote', '1'); localStorage.setItem('led-letter-studio:bridge-port', String(bp)); }, [BPORT]);
    await page2.goto(`http://localhost:${WPORT}/`, { waitUntil: 'networkidle' });
    await sleep(9000);
    check('two tabs do not fight over the bridge (at most 2 new connections in 9 s)', countConn() - before <= 2, `${countConn() - before} new connections`);
    await page2.close();
    await page.bringToFront();
    await sleep(19000);
    st = (await call('get_state')); 
    check('the first tab takes the link back when it is shown again', !st.error, st.error ?? '');

    // ---- activity diary
    r = await call('get_activity', { limit: 1500 });
    const diary = r.result ?? '';
    check('diary: clicks are recorded with what was clicked', /click\s+.*Build order/.test(diary), diary.slice(-300));
    check('diary: tab switches are recorded', /tab\s+Switched to the test tab/.test(diary));
    check('diary: Test-tab setting changes are recorded', /test\s+Test settings: .*pattern/.test(diary));
    check('diary: a window error is recorded', /error\s+window error: synthetic window error/.test(diary));
    // Simulate a crash: the page never gets to mark itself as cleanly closed.
    await page.evaluate(() => { window.addEventListener('pagehide', () => localStorage.setItem('led-letter-studio:alive', '1')); });
    await page.reload();
    await new Promise((r2) => setTimeout(r2, 1500));
    r = await call('get_activity', { limit: 1500 });
    check('diary: survives a reload and flags an unclean previous session', /DID NOT END CLEANLY/.test(r.result ?? ''), (r.result ?? '').slice(-200));
    check('diary: a normal close is marked as normal', /Page closed or reloaded normally/.test(r.result ?? ''));
    await call('set_tab', { tab: 'hardware' });
    const pw = page.locator('[data-testid="wifi"] input[type="password"]');
    if (await pw.count()) {
      await page.locator('[data-testid="wifi"] input').first().evaluate((el) => el.removeAttribute('disabled')).catch(() => {});
      await pw.evaluate((el) => { el.removeAttribute('disabled'); });
      await pw.fill('SuperSecret-Pass-123').catch(() => {});
      await page.locator('[data-testid="wifi"] input').first().fill('MyHomeNetwork').catch(() => {});
      await page.getByRole('heading').first().click().catch(() => {});
    }
    r = await call('get_activity', { limit: 1500 });
    check('diary: Wi-Fi name and password never appear', !/SuperSecret|MyHomeNetwork/.test(r.result ?? ''), '');
    await page.getByTestId('activity-log').waitFor({ timeout: 4000 });
    check('diary: shown on the Hardware tab', /Page loaded/.test(await page.getByTestId('activity-lines').innerText()));

    check('no uncaught page errors during the whole run', errs.length === 0, errs.join(' | ').slice(0, 300));
  } catch (e) {
    check('script ran to the end', false, e.message);
  } finally {
    await page.screenshot({ path: os.tmpdir() + '/led-e2e-final.png' }).catch(() => {});
    await browser.close(); web.kill(); bridge.kill(); fakeHttp.close(); fakeUdp.close();
  }
  console.log(fail ? `\n${fail} FAILED` : '\nall passed');
  process.exit(fail ? 1 : 0);
})();
