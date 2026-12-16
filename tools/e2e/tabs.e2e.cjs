// e2e suite: tabs. Runs alone (node tabs.e2e.cjs) or in parallel via run-all.cjs.
const { suite } = require('./harness.cjs');
suite('tabs', async ({ page, ctx, call, check, sleep, open, WPORT, BPORT, home, fake, fs, path }) => {
    let st;
    await open();
    // ---- two tabs must not fight over the bridge
    const countConn = () => (fs.readFileSync(path.join(home, '.led-letter-activity.log'), 'utf8').match(/app connected to the bridge/g) || []).length;
    const before = countConn();
    const page2 = await ctx.newPage();
    await page2.addInitScript(([bp]) => { localStorage.setItem('led-letter-studio:remote', '1'); localStorage.setItem('led-letter-studio:bridge-port', String(bp)); }, [BPORT]);
    await page2.goto(`http://localhost:${WPORT}/`, { waitUntil: 'networkidle' });
    await sleep(6000);
    check('two tabs do not fight over the bridge (at most 2 new connections in 9 s)', countConn() - before <= 2, `${countConn() - before} new connections`);
    await page2.close();
    await page.bringToFront();
    await sleep(5000);
    st = (await call('get_state')); 
    check('the first tab takes the link back when it is shown again', !st.error, st.error ?? '');

});
