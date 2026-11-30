// Click-and-measure against live, read-only. Usage: node s2.cjs <outfile> <loops> [trace]
const { open, BASE } = require('./lib.cjs');
const fs = require('fs'); const { execSync } = require('child_process');
const out = process.argv[2], loops = +process.argv[3] || 1, doTrace = process.argv[4] === 'trace';
const init = () => {
  const R = (window.__rec = { adds: [], muts: [], lt: [], gaps: [], click: null, ev: [] });
  new MutationObserver((list) => { const t = performance.now(); let a = 0; for (const m of list) for (const n of m.addedNodes) if (n.nodeType === 1) a += 1 + n.querySelectorAll('*').length; if (a) R.adds.push([t, a]); R.muts.push(t); }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) R.lt.push([e.startTime, e.duration]); }).observe({ type: 'longtask', buffered: true }); } catch {}
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.name === 'click' || e.name === 'pointerdown' || e.name === 'pointerup' || e.name === 'mousedown') R.ev.push([e.name, e.startTime, e.processingStart, e.processingEnd, e.duration]); }).observe({ type: 'event', durationThreshold: 16, buffered: true }); } catch {}
  let last = performance.now(); const loop = (t) => { if (t - last > 40) R.gaps.push([last, t - last]); last = t; requestAnimationFrame(loop); }; requestAnimationFrame(loop);
  addEventListener('pointerdown', () => { R.click = performance.now(); R.adds = []; R.muts = []; R.lt = []; R.gaps = []; R.ev = []; }, true);
};
const load = () => execSync('uptime').toString().match(/load averages?: ([\d.]+)/)[1];
(async () => {
  const { ctx, page, cdp, log } = await open({ profile: require('./config.cjs').file('profile') });
  await page.addInitScript(init);
  await page.goto(BASE + '/#/review', { waitUntil: 'load' });
  await page.waitForTimeout(5000);
  const results = [];
  let frames = null; let shot = false;
  cdp.on('Page.screencastFrame', (e) => { cdp.send('Page.screencastFrameAck', { sessionId: e.sessionId }).catch(() => {}); if (frames) frames.push({ t: e.metadata.timestamp * 1000, data: e.data }); });
  async function measure(name, locator, opts = {}) {
    if (opts.film) { frames = []; await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 55, maxWidth: 900, maxHeight: 600, everyNthFrame: 1 }); await page.waitForTimeout(150); }
    if (opts.pre) { const p = page.locator(opts.pre.locator).first(); const pb = await p.boundingBox(); await page.mouse.click(pb.x + Math.min(pb.width / 2, 80), pb.y + pb.height / 2); await page.waitForTimeout(opts.pre.wait); }
    const el = page.locator(locator).first();
    if (!(await el.count())) { results.push({ name, missing: true }); return; }
    await el.scrollIntoViewIfNeeded();
    const box = await el.boundingBox();
    const r0 = log.reqs.length, w0 = log.ws.length, b0 = log.blocked.length; const wall0 = Date.now();
    let trace = null;
    if (doTrace) { trace = []; cdp.on('Tracing.dataCollected', (e) => trace.push(...e.value)); await cdp.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'v8.execute', 'blink.user_timing'] } }); }
    await page.mouse.click(box.x + Math.min(box.width / 2, 80), box.y + box.height / 2);
    // settle: no added nodes for 1200 ms and no request in flight for 1200 ms, max 12 s
    let settled = false; const tEnd = Date.now() + 20000; let lastReqCount = -1, lastChange = Date.now();
    while (Date.now() < tEnd) {
      await page.waitForTimeout(150);
      const s = await page.evaluate(() => ({ now: performance.now(), lastAdd: window.__rec.adds.at(-1)?.[0] ?? window.__rec.click }));
      const rc = log.reqs.length + log.ws.length; if (rc !== lastReqCount || log.inflight > 0) { lastReqCount = rc; lastChange = Date.now(); }
      const subs = log.ws.slice(w0).filter((f) => f.dir === 'out' && /"kind":"conversation_view"/.test(f.head)).map((f) => JSON.parse(f.head.match(/"id":"(s\d+)"/)[0].replace(/^/, '{') + '}').id);
      const lastSub = subs.at(-1); const answered = !lastSub || log.ws.slice(w0).some((f) => f.dir === 'in' && f.k.startsWith(lastSub + ':'));
      if (answered && s.now - s.lastAdd > 1200 && Date.now() - lastChange > 1200) { settled = true; break; }
    }
    if (doTrace) { const done = new Promise((r) => cdp.once('Tracing.tracingComplete', r)); await cdp.send('Tracing.end'); await done; cdp.removeAllListeners('Tracing.dataCollected'); }
    const rec = await page.evaluate(() => { const R = window.__rec; const c = R.click; return { adds: R.adds.map(([t, a]) => [Math.round(t - c), a]), lastMut: Math.round((R.muts.at(-1) ?? c) - c), lt: R.lt.filter(([s]) => s >= c - 5).map(([s, d]) => [Math.round(s - c), Math.round(d)]), gaps: R.gaps.filter(([s]) => s >= c - 20).map(([s, d]) => [Math.round(s - c), Math.round(d)]), ev: R.ev.map(([n, s, ps, pe, d]) => [n, Math.round(ps - s), Math.round(pe - ps), Math.round(d)]), nodes: document.querySelectorAll('*').length, rows: document.querySelectorAll('[data-conversation-lens] *').length, lens: document.querySelector('[data-conversation-lens]')?.getAttribute('data-conversation-lens') ?? null, hash: location.hash }; });
    if (opts.film) { await cdp.send('Page.stopScreencast'); const dir = `${out}.film.${results.length}.${name}`; fs.mkdirSync(dir, { recursive: true }); let last = null; for (const f of frames) { const dt = Math.round(f.t - wall0); if (dt < -100) continue; if (last === f.data) continue; last = f.data; fs.writeFileSync(`${dir}/${String(Math.max(dt, 0)).padStart(5, '0')}.jpg`, Buffer.from(f.data, 'base64')); } frames = null; }
    const reqs = log.reqs.slice(r0).map((r) => ({ at: Math.round(r.start - wall0), dur: Math.round(r.dur), ttfb: Math.round(r.ttfb || 0), wire: r.wire, bytes: r.bytes || 0, u: r.u.replace(/conv_[a-f0-9]+/g, 'conv_X').replace(/(t|si)_[a-z0-9]{6,}/g, '$1_X').slice(0, 120), st: r.st }));
    const ws = log.ws.slice(w0).map((f) => ({ at: f.t - wall0, dir: f.dir, len: f.len, k: f.k || f.head.slice(0, 90) }));
    const first = rec.adds[0]?.[0] ?? null; const lastAdd = rec.adds.at(-1)?.[0] ?? null;
    // "main content" time: the add burst holding the most nodes
    const big = rec.adds.reduce((m, a) => (a[1] > (m?.[1] ?? 0) ? a : m), null);
    const res = { name, load: load(), settled, firstAdd: first, bigAdd: big, lastAdd, addedNodes: rec.adds.reduce((s, a) => s + a[1], 0), longTaskMs: rec.lt.reduce((s, a) => s + a[1], 0), lt: rec.lt, gaps: rec.gaps.slice(0, 12), ev: rec.ev, nodes: rec.nodes, rows: rec.rows, hash: rec.hash.replace(/conv_[a-f0-9]+/, 'conv_X'), reqs, ws, blocked: log.blocked.slice(b0).map((b) => b.m + ' ' + b.u.replace(BASE, '')), adds: rec.adds };
    await page.screenshot({ path: `${out}.${results.length}.${name}.png` });
    if (trace) { fs.writeFileSync(`${out}.${results.length}.trace.json`, JSON.stringify(trace)); }
    results.push(res);
    console.log(name, 'load', res.load, 'first', first, 'big', JSON.stringify(big), 'last', lastAdd, 'nodes+', res.addedNodes, 'LT', res.longTaskMs, 'reqs', reqs.length, 'ws', ws.length, 'blocked', res.blocked.length);
  }
  const tickets = await page.$$eval('[data-ticket-id]', (els) => els.map((e) => e.getAttribute('data-ticket-id')));
  const managers = await page.$$eval('[data-manager]', (els) => els.map((e) => e.getAttribute('data-manager')));
  console.log('tickets', tickets.length, 'managers', managers);
  const mode = process.env.MODE || 'nav';
  for (let i = 0; i < loops; i++) {
    if (mode === 'nav') {
      await measure('chief', '[data-chief-destination]');
      await measure('ticketA', `[data-ticket-id="${tickets[0]}"]`);
      await measure('ticketB', `[data-ticket-id="${tickets[2]}"]`);
      await measure('manager1', `[data-manager] >> nth=0`);
      await measure('ticketC', `[data-ticket-id="${tickets[6] ?? tickets[1]}"]`);
      await measure('manager2', `[data-manager] >> nth=1`);
      await measure('review', 'a[href="#/review"] >> nth=0');
    } else if (mode === 'quick') {
      const film = i === 0; const chief = '[data-chief-destination]';
      await measure('settle:ticketB', `[data-ticket-id="${tickets[2]}"]`);
      await measure('chief-then-open@500ms', '[data-conversation-expand]', { film, pre: { locator: chief, wait: 500 } });
      await measure('settle:ticketB', `[data-ticket-id="${tickets[2]}"]`);
      await measure('chief-then-ticket@700ms', `[data-ticket-id="${tickets[0]}"]`, { film, pre: { locator: chief, wait: 700 } });
      await measure('settle:review', 'a[href="#/review"] >> nth=0');
      await measure('chief-then-manager@700ms', `[data-manager] >> nth=0`, { pre: { locator: chief, wait: 700 } });
      await measure('ticket-then-open@400ms', '[data-conversation-expand]', { pre: { locator: `[data-ticket-id="${tickets[2]}"]`, wait: 400 } });
    } else {
      const film = i === 0;
      const conv = async (tag) => {
        await measure(tag + ':open', '[data-conversation-expand]', { film });
        await measure(tag + ':full', '[data-conversation-lens-choice="full"]', { film });
        await measure(tag + ':focus', '[data-conversation-lens-choice="focus"]');
        await measure(tag + ':close', '[data-conversation-state-control]');
        await measure(tag + ':reopen', '[data-conversation-expand]');
        await measure(tag + ':close2', '[data-conversation-state-control]');
      };
      await measure('nav:ticketB', `[data-ticket-id="${tickets[2]}"]`); await conv('ticketB');
      await measure('nav:ticketA', `[data-ticket-id="${tickets[0]}"]`); await conv('ticketA');
      await measure('nav:manager2', `[data-manager] >> nth=1`); await conv('manager2');
      await measure('nav:chief', '[data-chief-destination]'); await conv('chief');
    }
  }
  fs.writeFileSync(out, JSON.stringify(results));
  await page.screenshot({ path: out + '.png' });
  await ctx.close();
})().catch((e) => { console.error(e); process.exit(1); });
