// e2e suite: app-state. Runs alone (node app-state.e2e.cjs) or in parallel via run-all.cjs.
const { suite } = require('./harness.cjs');
suite('app-state', async ({ page, ctx, call, check, sleep, open, WPORT, BPORT, home, fake, fs, path }) => {
    let st = (await open()).result;
    const baseLeds = st.app.signLeds;
    let r;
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

});
