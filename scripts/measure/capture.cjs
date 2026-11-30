// Save the inputs that bench.mjs, eq.mjs and wsreplay.cjs replay: the Chief page, its charts answer, and the
// socket frames of the page (hello, navigation, conversation view). Read-only GETs plus a browser run behind the guard.
// Usage: node capture.cjs        Writes chiefpage.json, readings.json, wsframes.json into MEASURE_DIR.
const fs = require('fs'); const C = require('./config.cjs'); const { open, BASE } = require('./lib.cjs');
const get = (p) => new Promise((res, rej) => C.mod.get(C.req(p), (r) => { const b = []; r.on('data', (c) => b.push(c)); r.on('end', () => r.statusCode === 200 ? res(Buffer.concat(b).toString()) : rej(new Error(p + ' ' + r.statusCode))); }).on('error', rej));
(async () => {
  fs.writeFileSync(C.file('chiefpage.json'), await get('/api/chief/page'));
  fs.writeFileSync(C.file('readings.json'), await get('/api/chief/page/readings'));
  const { ctx, page, cdp, log } = await open({ profile: C.file('profile') });
  const frames = []; cdp.on('Network.webSocketFrameSent', (e) => frames.push(e.response.payloadData));
  await page.goto(BASE + '/#/review', { waitUntil: 'load' }); await page.waitForTimeout(4000);
  for (const sel of ['[data-chief-destination]', '[data-conversation-expand]']) { const el = page.locator(sel).first(); if (await el.count()) { await el.click(); await page.waitForTimeout(3500); } }
  fs.writeFileSync(C.file('wsframes.json'), JSON.stringify(frames));
  const has = (k) => frames.some((f) => f.includes(`"kind":"${k}"`));
  console.log('frames', frames.length, 'hello', frames.some((f) => f.includes('"op":"hello"')), 'navigation', has('navigation'), 'conversation_view', has('conversation_view'), 'blocked', log.blocked.length);
  await ctx.close();
})().catch((e) => { console.error(e); process.exit(1); });
