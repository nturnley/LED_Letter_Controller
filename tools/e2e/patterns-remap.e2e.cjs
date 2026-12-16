// e2e suite: patterns-remap. Runs alone (node patterns-remap.e2e.cjs) or in parallel via run-all.cjs.
const { suite } = require('./harness.cjs');
suite('patterns-remap', async ({ page, ctx, call, check, sleep, open, WPORT, BPORT, home, fake, fs, path }) => {
    let st = (await open()).result;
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
    await sleep(500);
    check('the re-wire panel is NOT on the Test tab any more', (await page.getByTestId('remap').count()) === 0);
    await call('set_tab', { tab: 'wiring' });
    await page.getByTestId('rewire-start').click();
    check('Re-wire asks you to click a letter in the preview', /Click the letter/.test(await page.getByTestId('rewire-pick').innerText()));
    check('no remap editor until a letter is picked', (await page.getByTestId('remap').count()) === 0);
    r = await call('select_letter', { letter: 'Z' });
    check('picking a letter that does not exist is refused', !!r.error, r.error ?? '');
    r = await call('select_letter', { letter: 'E' });
    await page.getByTestId('remap').waitFor({ timeout: 4000 });
    const ledsAtPick = (await call('get_state')).result.app.signLeds;
    check('picking a letter opens its re-wire editor on the Wiring tab', (await page.locator('text=Re-wiring letter').count()) > 0 && (await page.getByTestId('remap').count()) === 1);
    check('Save and push is there and disabled with no controller', await page.getByRole('button', { name: 'Save and push to controller' }).isDisabled());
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
    // Cancel puts the letter back as it was when it was picked.
    st = (await call('get_state')).result;
    const ledsBeforeCancel = st.app.signLeds;
    await page.getByText('Add extra LED').click();
    const box2 = await page.getByTestId('remap-svg').boundingBox();
    await page.mouse.click(box2.x + box2.width * 0.8, box2.y + box2.height * 0.5);
    st = (await call('get_state')).result;
    check('an edit inside re-wire changes the sign', st.app.signLeds === ledsBeforeCancel + 1, `${ledsBeforeCancel} -> ${st.app.signLeds}`);
    await page.getByRole('button', { name: 'Cancel' }).first().click();
    st = (await call('get_state')).result;
    check('Cancel puts the letter back to how it was when picked (even after a reset and a new edit)', st.app.signLeds === ledsAtPick, `${ledsAtPick} -> ${st.app.signLeds}`);
    check('Cancel leaves re-wire mode', (await page.getByTestId('remap').count()) === 0 && (await page.getByTestId('rewire-start').count()) === 1);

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

});
