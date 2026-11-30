// Shared read-only harness. Blocks every non-GET request and logs it, unless PANELS_ALLOW_WRITES=1 on a 127.0.0.1 server.
// Headless only: Playwright's headless shell, never a visible window. Install with `npm ci` in this folder.
// PANELS_PLAYWRIGHT=<folder of an installed playwright> uses that copy and its browser, for a machine that already has one.
const { chromium } = require(process.env.PANELS_PLAYWRIGHT || 'playwright');
const { BASE, allowWrites, file } = require('./config.cjs');
async function open({ profile, viewport = { width: 1440, height: 900 } } = {}) {
  const args = [];
  const ctx = profile
    ? await chromium.launchPersistentContext(profile, { headless: true, viewport, args })
    : await (await chromium.launch({ headless: true, args })).newContext({ viewport });
  const log = { blocked: [], reqs: [], ws: [], inflight: 0 };
  await ctx.route('**/*', (route) => {
    const r = route.request();
    if (r.method() !== 'GET' && !allowWrites) { log.blocked.push({ t: Date.now(), m: r.method(), u: r.url() }); return route.abort(); }
    return route.continue();
  });
  const page = ctx.pages()[0] || await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  const byId = new Map();
  cdp.on('Network.requestWillBeSent', (e) => { if (!byId.has(e.requestId)) log.inflight++; byId.set(e.requestId, { u: e.request.url.replace(BASE, ''), m: e.request.method, start: e.wallTime * 1000, ts: e.timestamp }); });
  cdp.on('Network.responseReceived', (e) => { const r = byId.get(e.requestId); if (!r) return; r.status = e.response.status; r.timing = e.response.timing; r.ttfb = (e.timestamp - r.ts) * 1000; r.proto = e.response.protocol; r.enc = e.response.headers['content-encoding']; r.cache = e.response.fromDiskCache || e.response.fromPrefetchCache; r.st = e.response.headers['server-timing']; });
  cdp.on('Network.loadingFinished', (e) => { const r = byId.get(e.requestId); if (!r) return; log.inflight--; r.dur = (e.timestamp - r.ts) * 1000; r.wire = e.encodedDataLength; log.reqs.push(r); });
  cdp.on('Network.dataReceived', (e) => { const r = byId.get(e.requestId); if (r) r.bytes = (r.bytes || 0) + e.dataLength; });
  cdp.on('Network.loadingFailed', (e) => { const r = byId.get(e.requestId); if (!r) return; log.inflight--; r.failed = e.errorText; r.dur = (e.timestamp - r.ts) * 1000; log.reqs.push(r); });
  cdp.on('Network.webSocketFrameSent', (e) => log.ws.push({ t: Date.now(), dir: 'out', len: e.response.payloadData.length, head: e.response.payloadData.slice(0, 300) }));
  cdp.on('Network.webSocketFrameReceived', (e) => { const d = e.response.payloadData; let k = ''; try { const j = JSON.parse(d); k = `${j.sub ?? '-'}:${j.kind}`; } catch {} log.ws.push({ t: Date.now(), dir: 'in', len: d.length, k }); });
  return { ctx, page, cdp, log, BASE };
}
module.exports = { open, BASE };
