// Hermetic end-to-end test of the bridge's device save/backup, using a fake controller and a fake app tab.
// Run: node device.selftest.mjs
import { spawn } from 'node:child_process';
import http from 'node:http';
import { mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import dgram from 'node:dgram';

const home = mkdtempSync(join(tmpdir(), 'bridge-test-'));
const PORT = 8799;
let failures = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); if (!ok) failures++; };

// --- fake WLED
const files = new Map([['/cfg.json', JSON.stringify({ id: { name: 'fake' }, nw: { ins: [{ ssid: 'x' }] } })], ['/presets.json', JSON.stringify({ 0: {}, 5: { n: 'Main_Show', playlist: {} } })]]);
let corrupt = false;
let cfgDef = { ps: 0, on: true };
let rejectCfg = false;
let ledIns = [{ start: 0, len: 208, pin: [16], order: 1, type: 22, maxpwr: 2500 }, { start: 208, len: 208, pin: [12], order: 1, type: 22, maxpwr: 850 }];
let bootAt = Date.now() - 50000;
let noWifi = false;
let comesBack = true;
const wled = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/json/cfg' && req.method === 'POST') {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => { if (!rejectCfg) { const j = JSON.parse(b); if (j.def) cfgDef = { ...cfgDef, ...j.def }; if (j.hw?.led?.ins) ledIns = j.hw.led.ins; } res.statusCode = rejectCfg ? 500 : 200; res.end('{"success":true}'); });
    return;
  }
  if (url.pathname === '/json/cfg') return res.end(JSON.stringify({ def: cfgDef, hw: { led: { ins: ledIns } }, nw: { ins: noWifi ? [] : [{ ssid: 'Resnet' }] } }));
  if (url.pathname === '/json/info') {
    if (!comesBack && Date.now() - bootAt < 1e9 && globalThis.__rebooted) { res.statusCode = 503; return res.end('down'); }
    return res.end(JSON.stringify({ uptime: Math.floor((Date.now() - bootAt) / 1000), wifi: { bssid: 'AA' } }));
  }
  if (url.pathname === '/json/state' && req.method === 'POST') { globalThis.__rebooted = true; bootAt = Date.now(); return res.end('{"success":true}'); }
  if (req.method === 'POST' && url.pathname === '/upload') {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString();
      const name = /filename="([^"]+)"/.exec(body)?.[1];
      const start = body.indexOf('\r\n\r\n') + 4;
      const end = body.lastIndexOf('\r\n--');
      let content = body.slice(start, end);
      if (corrupt) content = content.slice(0, -2);
      files.set(name, content);
      res.end('OK');
    });
    return;
  }
  const f = files.get(url.pathname);
  if (f === undefined) { res.statusCode = 404; return res.end('nope'); }
  res.end(f);
});
await new Promise((r) => wled.listen(0, '127.0.0.1', r));
const wledAddr = `127.0.0.1:${wled.address().port}`;

// --- daemon
const daemon = spawn('node', ['bridge.js', 'serve'], { env: { ...process.env, HOME: home, LED_BRIDGE_PORT: String(PORT), LED_BRIDGE_ORIGINS: 'http://localhost:5173', LED_BRIDGE_TEST_LOOPBACK: '1' }, stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 1200));
const token = readFileSync(join(home, '.led-letter-bridge-token'), 'utf8').trim();
const call = async (method, params) => (await fetch(`http://127.0.0.1:${PORT}/call`, { method: 'POST', headers: { 'x-bridge-token': token, 'content-type': 'application/json' }, body: JSON.stringify({ method, params }) })).json();

// --- fake app tab
const seen = [];
const ws = new WebSocket(`ws://127.0.0.1:${PORT}`, { headers: { origin: 'http://localhost:5173' } });
await new Promise((r) => ws.on('open', r));
const project = { format: 'wledsign', version: 1, lines: ['MERRY'] };
const patterns = [{ id: 'blur', label: 'Blur', rgb: ['255', '0', '0'] }];
ws.on('message', (d) => {
  const m = JSON.parse(String(d));
  seen.push(m.method);
  const reply = (result) => ws.send(JSON.stringify({ id: m.id, result }));
  if (m.method === 'get_state') reply({ controller: { ip: wledAddr } });
  else if (m.method === 'project_get') reply(project);
  else if (m.method === 'pattern_list') reply(patterns);
  else reply({ ok: true });
});

try {
  let r = await call('device', { action: 'backup' });
  check('backup writes cfg.json and presets.json', !r.error && Object.keys(r.result.saved).length === 2 && !String(Object.values(r.result.saved)).includes('failed'), r.error ?? '');
  const dirMode = statSync(r.result.dir).mode & 0o777;
  check('backup folder is private (700)', dirMode === 0o700, dirMode.toString(8));
  check('backup contents match the controller', readFileSync(join(r.result.dir, 'cfg.json'), 'utf8') === files.get('/cfg.json'));

  r = await call('device', { action: 'save_project' });
  check('save_project stores and verifies by reading back', r.result?.verified === true, r.error ?? '');
  check('the controller now holds the bundle', JSON.parse(files.get('/led-letter-project.json')).project.lines[0] === 'MERRY');

  seen.length = 0;
  r = await call('device', { action: 'load_project' });
  check('load_project pushes project and patterns into the app', r.result?.loaded && seen.includes('project_set') && seen.includes('pattern_define'), r.error ?? '');

  corrupt = true;
  r = await call('device', { action: 'save_project' });
  check('a corrupted upload is detected', /mismatch/.test(r.error ?? ''), r.error ?? '');
  corrupt = false;

  files.set('/led-letter-project.json', '{"format":"other"}');
  r = await call('device', { action: 'load_project' });
  check('a foreign file is refused', /not a led-letter bundle/.test(r.error ?? ''), r.error ?? '');
  files.delete('/led-letter-project.json');
  r = await call('device', { action: 'load_project' });
  check('a missing file gives a clear error', !!r.error && /404|HTTP/.test(r.error), r.error ?? '');

  r = await call('device', { action: 'verify_wifi', timeoutS: 30 });
  check('verify_wifi: reboots and sees the controller rejoin by itself', r.result?.rejoined === true && r.result.stored[0] === 'Resnet', r.error ?? JSON.stringify(r.result));
  noWifi = true;
  r = await call('device', { action: 'verify_wifi' });
  check('verify_wifi: refuses when no network is stored', /no Wi-Fi network is stored/.test(r.error ?? ''), r.error ?? '');
  noWifi = false;
  comesBack = false;
  r = await call('device', { action: 'verify_wifi', timeoutS: 9 });
  check('verify_wifi: reports a controller that never comes back', /did not come back|not answering/.test(r.error ?? ''), r.error ?? '');
  comesBack = true;
  r = await call('device', { action: 'set_boot', ps: 5 });
  check('set_boot saves and reads back the boot preset', r.result?.verified === true && cfgDef.ps === 5 && r.result.presetName === 'Main_Show', r.error ?? JSON.stringify(r.result));
  r = await call('device', { action: 'set_boot', ps: 9 });
  check('set_boot refuses a preset that is not stored', /not stored/.test(r.error ?? '') && cfgDef.ps === 5, r.error ?? '');
  r = await call('device', { action: 'set_boot', ps: 0 });
  check('set_boot refuses a bad id', /1 to 250/.test(r.error ?? ''), r.error ?? '');
  rejectCfg = true;
  r = await call('device', { action: 'set_boot', ps: 5 });
  check('set_boot reports a rejected write', /cfg write failed/.test(r.error ?? ''), r.error ?? '');
  rejectCfg = false;
  const page = (origin, body, method = 'POST', path = '/app/boot-preset') => new Promise((resolve) => {
    const rq = http.request({ host: '127.0.0.1', port: PORT, path, method, headers: { origin, 'content-type': 'application/json' } }, (rs) => { let t = ''; rs.on('data', (c) => (t += c)); rs.on('end', () => resolve({ code: rs.statusCode, headers: rs.headers, body: t })); });
    rq.end(body);
  });
  cfgDef = { ps: 0, on: true };
  let pr = await page('http://localhost:5173', JSON.stringify({ ip: wledAddr, ps: 5 }));
  check('an allowed page can set the boot preset directly', JSON.parse(pr.body).result?.verified === true && cfgDef.ps === 5 && pr.headers['access-control-allow-origin'] === 'http://localhost:5173', pr.body);
  pr = await page('http://localhost:5173', '', 'OPTIONS');
  check('the browser preflight is answered (incl. private-network)', pr.code === 204 && pr.headers['access-control-allow-private-network'] === 'true');
  pr = await page('https://evil.example', JSON.stringify({ ip: wledAddr, ps: 5 }));
  check('any other website is refused', pr.code === 403);
  pr = await page('http://localhost:5173', JSON.stringify({ ip: '8.8.8.8', ps: 5 }));
  check('a page cannot aim it at a public address', /LAN IP/.test(JSON.parse(pr.body).error ?? ''), pr.body);
  const show = { 0: {}, ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [String(i + 1), { n: `Step_${i + 1}` }])), 100: { n: 'Main_Show', playlist: {} } };
  r = await call('device', { action: 'push_presets', presets: show, boot: 100 });
  check('push_presets uploads all 13 presets and verifies by read-back', r.result?.verified === true && r.result.stored === 13 && Object.keys(JSON.parse(files.get('/presets.json'))).length === 14, r.error ?? JSON.stringify(r.result));
  check('push_presets then sets and confirms the boot preset', r.result?.boot?.verified === true && cfgDef.ps === 100, JSON.stringify(r.result?.boot));
  check('the previous presets.json was backed up first', readdirSync(join(home, '.led-letter-backups', 'presets')).length >= 1);
  r = await call('device', { action: 'push_presets', presets: { 0: {}, 999: { n: 'x' } } });
  check('push_presets refuses out-of-range ids', /1 to 250/.test(r.error ?? ''), r.error ?? '');
  r = await call('device', { action: 'push_presets', presets: [1, 2] });
  check('push_presets refuses a non-object', /keyed by preset id/.test(r.error ?? ''), r.error ?? '');
  corrupt = true;
  r = await call('device', { action: 'push_presets', presets: show });
  check('push_presets detects a corrupted upload', !!r.error, r.error ?? '');
  corrupt = false;
  const wiring = { outputs: [{ pin: 16, start: 0, len: 174 }, { pin: 12, start: 174, len: 112 }, { pin: 4, start: 286, len: 130 }], ledmap: { map: [2, 1, 0] }, bundle: { format: 'led-letter-bundle', version: 1, project: { a: 1 }, patterns: [] } };
  r = await call('device', { action: 'push_presets', presets: show, wiring });
  check('wiring: output lengths and starts are rewritten and read back', r.result?.wiring?.verified === true && ledIns.map((o) => `${o.pin[0]}:${o.start}+${o.len}`).join(',') === '16:0+174,12:174+112,4:286+130', JSON.stringify(ledIns));
  check('wiring: each output keeps its own current limit and colour order', ledIns[0].maxpwr === 2500 && ledIns[1].maxpwr === 850 && ledIns[2].maxpwr === 850 && ledIns[0].order === 1 && ledIns[2].order === 1, JSON.stringify(ledIns));
  check('wiring: ledmap1.json and the project are stored and verified', files.get('/ledmap1.json') === '{"map":[2,1,0]}' && JSON.parse(files.get('/led-letter-project.json')).project.a === 1 && !!r.result.wiring.ledmap && !!r.result.wiring.project);
  check('wiring: the old cfg was backed up first', readdirSync(join(home, '.led-letter-backups', 'wiring')).length >= 1);
  r = await call('device', { action: 'push_presets', presets: show, wiring });
  check('wiring: pushing the same layout again changes nothing', r.result?.wiring?.outputs === 'unchanged', JSON.stringify(r.result?.wiring));
  r = await call('device', { action: 'push_presets', presets: show, wiring: { ...wiring, files: [{ name: '/palette0.json', json: { palette: [0, 255, 0, 0, 255, 255, 255, 255] } }] } });
  check('wiring: a custom palette file is stored and verified', files.get('/palette0.json') === '{"palette":[0,255,0,0,255,255,255,255]}' && /palette0/.test(r.result?.wiring?.files ?? ''), r.error ?? JSON.stringify(r.result?.wiring));
  r = await call('device', { action: 'push_presets', presets: show, wiring: { ...wiring, files: [{ name: '/cfg.json', json: {} }] } });
  check('wiring: only palette/ledmap files may be written (cfg.json refused)', /not allowed/.test(r.error ?? ''), r.error ?? '');
  r = await call('device', { action: 'push_presets', presets: show, wiring: { ...wiring, files: [{ name: '/../palette0.json', json: {} }] } });
  check('wiring: path tricks refused', /not allowed/.test(r.error ?? ''), r.error ?? '');
  r = await call('device', { action: 'push_presets', presets: show, wiring: { outputs: [{ pin: 16, start: 5, len: 10 }] } });
  check('wiring: a layout with a gap is refused', /follows the previous output/.test(r.error ?? ''), r.error ?? '');
  r = await call('device', { action: 'push_presets', presets: show, wiring: { outputs: [{ pin: 16, start: 0, len: 5000 }] } });
  check('wiring: an absurd length is refused', !!r.error, r.error ?? '');
  // ---- Wi-Fi link: proxy + DDP streaming
  const proxy = async (b, origin = 'http://localhost:5173') => page(origin, JSON.stringify(b), 'POST', '/app/wled');
  let pr2 = await proxy({ ip: wledAddr, path: '/json/info' });
  check('proxy: GET /json/info reaches the controller', JSON.parse(pr2.body).result?.uptime !== undefined, pr2.body.slice(0, 120));
  pr2 = await proxy({ ip: wledAddr, path: '/json/cfg' });
  check('proxy: /json/cfg (Wi-Fi settings) is NOT reachable', /not allowed/.test(JSON.parse(pr2.body).error ?? ''), pr2.body.slice(0, 120));
  pr2 = await proxy({ ip: wledAddr, path: '/json/info', method: 'POST', body: {} });
  check('proxy: POST /json/info refused', /method not allowed/.test(JSON.parse(pr2.body).error ?? ''));
  pr2 = await proxy({ ip: '8.8.8.8', path: '/json/info' });
  check('proxy: public address refused', /LAN IP/.test(JSON.parse(pr2.body).error ?? ''));
  pr2 = await proxy({ ip: wledAddr, path: '/json/info' }, 'https://evil.example');
  check('proxy: foreign website refused', pr2.code === 403);
  const udp = dgram.createSocket('udp4');
  const got = [];
  udp.on('message', (m) => got.push(Buffer.from(m)));
  await new Promise((r2) => udp.bind(0, '127.0.0.1', r2));
  const sws = new WebSocket(`ws://127.0.0.1:${PORT}/stream`, { headers: { origin: 'http://localhost:5173' } });
  await new Promise((r2) => sws.on('open', r2));
  const replies = [];
  sws.on('message', (d) => replies.push(JSON.parse(String(d))));
  sws.send(Buffer.alloc(30)); // frame before hello is ignored
  sws.send(JSON.stringify({ ip: '127.0.0.1', port: udp.address().port }));
  await new Promise((r2) => setTimeout(r2, 200));
  check('stream: bridge says ready after hello', replies.some((m) => m.ready === true), JSON.stringify(replies));
  const frame = Buffer.alloc(540 * 3);
  for (let i = 0; i < frame.length; i++) frame[i] = i % 251;
  sws.send(frame);
  await new Promise((r2) => setTimeout(r2, 300));
  check('stream: a 540-pixel frame becomes two DDP packets (1440 + 180 bytes)', got.length === 2 && got[0].length === 10 + 1440 && got[1].length === 10 + 180, got.map((g) => g.length).join(','));
  check('stream: DDP header is version 1, push only on the last packet', (got[0][0] === 0x40) && (got[1][0] === 0x41), got.map((g) => g[0].toString(16)).join(','));
  check('stream: offsets and lengths are right', got[0].readUInt32BE(4) === 0 && got[0].readUInt16BE(8) === 1440 && got[1].readUInt32BE(4) === 1440 && got[1].readUInt16BE(8) === 180);
  check('stream: pixel data arrives byte for byte', Buffer.concat([got[0].subarray(10), got[1].subarray(10)]).equals(frame));
  check('stream: both packets share a sequence number', got[0][1] === got[1][1] && got[0][1] >= 1 && got[0][1] <= 15);
  const before = got.length;
  sws.send(Buffer.alloc(31)); // not a multiple of 3
  sws.send(Buffer.alloc(13000)); // too large for the socket limit: connection is closed by the server
  await new Promise((r2) => setTimeout(r2, 300));
  check('stream: bad frames are ignored (bad length / oversized)', got.length === before);
  sws.close();
  const sws2 = new WebSocket(`ws://127.0.0.1:${PORT}/stream`, { headers: { origin: 'https://evil.example' } });
  const refused = await new Promise((r2) => { sws2.on('open', () => r2(false)); sws2.on('error', () => r2(true)); sws2.on('unexpected-response', () => r2(true)); });
  check('stream: a foreign website cannot open the stream', refused);
  const sws3 = new WebSocket(`ws://127.0.0.1:${PORT}/stream`, { headers: { origin: 'http://localhost:5173' } });
  await new Promise((r2) => sws3.on('open', r2));
  const rep3 = [];
  sws3.on('message', (d) => rep3.push(JSON.parse(String(d))));
  sws3.send(JSON.stringify({ ip: '8.8.8.8' }));
  await new Promise((r2) => setTimeout(r2, 200));
  check('stream: a public address is refused', rep3.some((m) => /LAN IP/.test(m.error ?? '')), JSON.stringify(rep3));
  sws3.close();
  udp.close();
  ws.send(JSON.stringify({ hello: { page: 'x' } }));
  ws.send(JSON.stringify({ activity: { at: new Date().toISOString(), ms: 1234, kind: 'click', text: 'Start streaming (test/panel)' } }));
  ws.send(JSON.stringify({ activity: { at: new Date().toISOString(), ms: 2000, kind: 'hardware', text: 'CONTROLLER RESTARTED (uptime went 90s → 3s)' } }));
  ws.send(JSON.stringify({ activityBacklog: [{ at: '2026-01-01T00:00:00.000Z', ms: 1, kind: 'tab', text: 'Switched to the test tab' }] }));
  await new Promise((r2) => setTimeout(r2, 300));
  r = await call('activity_tail', { lines: 50 });
  check('activity: clicks and controller events reach the diary file with times', /click\s+Start streaming/.test(r.result) && /CONTROLLER RESTARTED/.test(r.result), r.result);
  check('activity: the file is private (mode 600)', (statSync(join(home, '.led-letter-activity.log')).mode & 0o077) === 0);
  ws.send(JSON.stringify({ activityBacklog: [{ at: '2026-01-01T00:00:00.000Z', ms: 1, kind: 'tab', text: 'Switched to the test tab' }] }));
  await new Promise((r2) => setTimeout(r2, 200));
  r = await call('activity_tail', { lines: 500 });
  check('activity: a repeated backlog is not written twice', r.result.split('Switched to the test tab').length === 2);
  r = await call('activity_tail', { lines: 1, sinceMinutes: 5 });
  check('activity: lines and sinceMinutes limit the result', r.result.split('\n').length === 1 && /CONTROLLER RESTARTED/.test(r.result), r.result);
  r = await call('device', { action: 'backup', ip: '8.8.8.8' });
  check('a public IP is refused', /LAN IP/.test(r.error ?? ''), r.error ?? '');
  r = await call('device', { action: 'wipe' });
  check('an unknown action is refused', /action must be/.test(r.error ?? ''), r.error ?? '');
} finally {
  ws.close();
  daemon.kill();
  wled.close();
}
console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
