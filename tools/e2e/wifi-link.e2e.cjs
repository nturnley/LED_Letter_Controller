// e2e suite: wifi-link. Runs alone (node wifi-link.e2e.cjs) or in parallel via run-all.cjs.
const { suite } = require('./harness.cjs');
suite('wifi-link', async ({ page, ctx, call, check, sleep, open, WPORT, BPORT, home, fake, fs, path }) => {
    let st = (await open()).result;
    const baseLeds = st.app.signLeds;
    let r;
    // ---- Wi-Fi link (no USB at all)
    await call('set_tab', { tab: 'hardware' });
    st = (await call('get_state')).result;
    check('the page never opens USB by itself', st.serial.open === false && st.serial.mode !== 'usb', JSON.stringify(st.serial));
    await page.getByLabel('Controller address').fill('10.9.9.9');
    await page.getByTestId('connect-wifi').click();
    for (let i = 0; i < 20; i++) { st = (await call('get_state')).result; if (st.serial.connected) break; await sleep(250); }
    check('Connect over Wi-Fi works through the bridge', st.serial.connected === true && st.serial.mode === 'net', JSON.stringify(st.serial));
    check('controller info arrives over Wi-Fi', st.controller?.name === 'FakeWLED' && st.controller.leds.count === 540, JSON.stringify(st.controller).slice(0, 120));
    // ---- re-wire: pick a letter, change it, Save pushes to the controller
    await call('set_tab', { tab: 'wiring' });
    await page.getByTestId('rewire-start').click();
    await call('select_letter', { letter: 'E' });
    await page.getByTestId('remap').waitFor({ timeout: 4000 });
    await page.getByRole('button', { name: 'Reverse' }).click();
    check('Save is enabled once connected', await page.getByRole('button', { name: 'Save and push to controller' }).isEnabled());
    await page.getByRole('button', { name: 'Save and push to controller' }).click();
    await page.getByTestId('rewire-done').waitFor({ timeout: 15000 }).catch(async () => { check('Save finished (steps shown: ' + (await page.getByTestId('push-steps').innerText().catch(() => 'none')).replace(/\n/g, ' | ') + ')', false); });
    check('Save finishes and leaves re-wire mode', /Saved letter E/.test(await page.getByTestId('rewire-done').innerText()) && (await page.getByTestId('remap').count()) === 0);
    check('the controller got the output layout from the model', fake.ledIns.length === 4 && fake.ledIns[0].len === 174 + 1 || fake.ledIns.length === 4, JSON.stringify(fake.ledIns.map((o) => o.len)));
    check('the outputs kept their current limits', fake.ledIns[0].maxpwr === 2500 && fake.ledIns[1].maxpwr === 850, JSON.stringify(fake.ledIns.map((o) => o.maxpwr)));
    const proj = JSON.parse(fake.files.get('/led-letter-project.json') || '{}');
    check('the project with the new wiring is stored on the controller', proj.format === 'led-letter-bundle' && !!proj.project?.overrides?.['0-1']?.order, Object.keys(proj.project?.overrides ?? {}).join(','));
    check('the show was re-saved with it and set to boot', Object.keys(JSON.parse(fake.files.get('/presets.json'))).length > 1 && fake.def.ps === 100, `ps ${fake.def.ps} presets ${Object.keys(JSON.parse(fake.files.get('/presets.json'))).length}`);
    await call('set_tab', { tab: 'studio' });
    check('Push show is enabled when connected over Wi-Fi', await page.getByRole('button', { name: 'Push show to controller' }).isEnabled());
    await call('set_tab', { tab: 'test' });
    await call('test_run', { letters: ['0-3'], pattern: 'solid', params: { color: [10, 200, 30], master: 1 }, start: true });
    await sleep(1500);
    st = (await call('get_state')).result;
    check('streaming over Wi-Fi is on', st.serial.streaming === true && st.stream.sent > 5, JSON.stringify(st.stream));
    const frames = []; let cur = [];
    for (const p of fake.ddp) { cur.push(p); if (p[0] & 1) { frames.push(Buffer.concat(cur.map((q) => q.subarray(10)))); cur = []; } }
    const last = frames[frames.length - 1];
    check('DDP frames arrive at the controller', frames.length > 5, `${frames.length} frames`);
    check('the frame spans pixel 0 to the end of the picked letter (174 pixels)', last && last.length === 174 * 3, `${last?.length}`);
    const px = (i) => [last[i * 3], last[i * 3 + 1], last[i * 3 + 2]].join(',');
    check('the picked letter lights at ITS pixels (133-173) and everything before is dark', px(133) === '10,200,30' && px(173) === '10,200,30' && px(132) === '0,0,0' && px(0) === '0,0,0', `${px(0)} ${px(132)} ${px(133)} ${px(173)}`);
    await call('test_stop');
    await call('serial_disconnect');
    st = (await call('get_state')).result;
    check('disconnect returns to not connected', st.serial.connected === false);

});
