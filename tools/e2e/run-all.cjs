#!/usr/bin/env node
// Runs every test at the same time: unit tests, the bridge self-test, and (after the build) all e2e suites in parallel.
//   node tools/e2e/run-all.cjs            everything
//   node tools/e2e/run-all.cjs --no-build reuse web/dist
//   node tools/e2e/run-all.cjs --only=unit,wifi-link
const { spawn } = require('child_process');
const fs = require('fs'), path = require('path'), net = require('net');

const root = path.join(__dirname, '../..');
const args = process.argv.slice(2);
const noBuild = args.includes('--no-build');
const only = (args.find((a) => a.startsWith('--only=')) || '').slice(7).split(',').filter(Boolean);
const want = (n) => !only.length || only.includes(n);
const started = Date.now();
const results = [];

function run(name, cmd, cmdArgs, opts = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let out = '';
    const p = spawn(cmd, cmdArgs, { cwd: opts.cwd, env: { ...process.env, ...(opts.env || {}) }, stdio: ['ignore', 'pipe', 'pipe'] });
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('close', (code) => {
      const secs = (Date.now() - t0) / 1000;
      results.push({ name, ok: code === 0, secs, out });
      console.log(`${code === 0 ? 'PASS' : 'FAIL'}  ${name.padEnd(16)} ${secs.toFixed(1)}s`);
      resolve(code === 0);
    });
  });
}

const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SUITES = ['patterns-remap', 'app-state', 'wifi-link', 'tabs', 'diary'];

(async () => {
  const web = path.join(root, 'web');
  const jobs = [];
  if (want('unit')) jobs.push(run('unit', 'npx', ['vitest', 'run'], { cwd: web }));
  if (want('bridge')) jobs.push(run('bridge', 'node', ['device.selftest.mjs'], { cwd: path.join(root, 'tools/mcp-bridge') }));

  const e2eWanted = SUITES.filter(want);
  if (e2eWanted.length) {
    jobs.push(
      (async () => {
        if (!noBuild && !(await run('build', 'npm', ['run', 'build'], { cwd: web }))) return false;
        if (!fs.existsSync(path.join(web, 'dist/index.html'))) { console.log('FAIL  no web/dist (run without --no-build)'); results.push({ name: 'dist', ok: false, secs: 0, out: 'web/dist/index.html is missing' }); return false; }
        const port = await freePort();
        const preview = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort'], { cwd: web, stdio: 'ignore', detached: true });
        for (let i = 0; i < 80; i++) { try { if ((await fetch(`http://localhost:${port}/`)).ok) break; } catch { /* starting */ } await sleep(150); }
        try {
          const oks = await Promise.all(e2eWanted.map((s) => run(`e2e:${s}`, 'node', [`${s}.e2e.cjs`], { cwd: __dirname, env: { E2E_WEB: String(port) } })));
          return oks.every(Boolean);
        } finally {
          try { process.kill(-preview.pid); } catch { /* already gone */ }
        }
      })(),
    );
  }
  await Promise.all(jobs);

  const bad = results.filter((r) => !r.ok);
  for (const r of bad) {
    console.log(`\n=== ${r.name} failed ===`);
    const lines = r.out.split('\n');
    const fails = lines.filter((l) => /FAIL|Error|error TS|✗|×/.test(l));
    console.log((fails.length ? fails : lines.slice(-25)).slice(0, 40).join('\n'));
  }
  const total = (Date.now() - started) / 1000;
  const sum = results.reduce((a, r) => a + r.secs, 0);
  console.log(`\n${bad.length ? bad.length + ' of ' + results.length + ' FAILED' : 'all ' + results.length + ' passed'} in ${total.toFixed(1)}s (would be ${sum.toFixed(1)}s one after another)`);
  process.exit(bad.length ? 1 : 0);
})();
