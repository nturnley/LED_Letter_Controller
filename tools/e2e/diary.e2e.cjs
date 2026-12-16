// e2e suite: the activity diary. Self-contained: it makes its own clicks, settings changes and errors first.
const { suite } = require('./harness.cjs');
suite('diary', async ({ page, call, check, sleep, open }) => {
  await open();
  await page.getByRole('button', { name: 'Wiring' }).first().click();
  await page.getByRole('button', { name: 'Studio' }).first().click();
  await call('set_tab', { tab: 'test' });
  await call('test_run', { letters: ['M', 'E'], pattern: 'walk', start: false, params: { master: 0.4 } });
  await sleep(500);
  await page.evaluate(() => { window.dispatchEvent(new ErrorEvent('error', { error: new Error('synthetic window error'), message: 'synthetic window error' })); });
  let r = await call('get_activity', { limit: 1500 });
  const diary = r.result ?? '';
  check('clicks are recorded with what was clicked', /click\s+Wiring/.test(diary) && /click\s+Studio/.test(diary), diary.slice(-300));
  check('tab switches are recorded', /tab\s+Switched to the wiring tab/.test(diary) && /tab\s+Switched to the test tab/.test(diary));
  check('Test-tab setting changes are recorded', /test\s+Test settings: .*master/.test(diary));
  check('a window error is recorded', /error\s+window error: synthetic window error/.test(diary));
  // Simulate a crash: the page never gets to mark itself as cleanly closed.
  await page.evaluate(() => { window.addEventListener('pagehide', () => localStorage.setItem('led-letter-studio:alive', '1')); });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await sleep(1200);
  r = await call('get_activity', { limit: 1500 });
  check('survives a reload and flags an unclean previous session', /DID NOT END CLEANLY/.test(r.result ?? ''), (r.result ?? '').slice(-200));
  check('a normal close is marked as normal', /Page closed or reloaded normally/.test(r.result ?? ''));
  await call('set_tab', { tab: 'hardware' });
  // The Wi-Fi inputs are disabled without a USB link; enable them so the test really types a name and password.
  await page.evaluate(() => document.querySelectorAll('[data-testid="wifi"] input, [data-testid="wifi"] select').forEach((el) => el.removeAttribute('disabled')));
  const pw = page.locator('[data-testid="wifi"] input[type="password"]');
  check('the Wi-Fi password box is on the page for this test', (await pw.count()) === 1);
  await pw.fill('SuperSecret-Pass-123', { timeout: 3000 });
  await page.locator('[data-testid="wifi"] input').first().fill('MyHomeNetwork', { timeout: 3000 });
  await page.getByRole('heading').first().click({ timeout: 3000 }).catch(() => {});
  r = await call('get_activity', { limit: 1500 });
  check('Wi-Fi name and password never appear', !/SuperSecret|MyHomeNetwork/.test(r.result ?? ''));
  await page.getByTestId('activity-log').waitFor({ timeout: 4000 });
  check('shown on the Hardware tab', /Page loaded/.test(await page.getByTestId('activity-lines').innerText()));
});
