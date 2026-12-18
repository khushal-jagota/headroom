// Keep one page open on the Chief while the COPY updates from the live release to the candidate.
// Records, every 250 ms, only changes of: the screens' boot SHA (meta panels-app-sha), the route,
// the status card, and the streams that the page opened (EventSource and
// WebSocket, by path). Also records navigations, API answers of 400 or more, and failed requests.
// It shows whether a page from the live release reloads onto the candidate's screens by itself.
// Ends after DURATION_S, or earlier when STOP_FILE exists.
// Usage: PLAYWRIGHT_FROM=<dir> node old_page_watch.mjs PORT DURATION_S OUT_DIR [STOP_FILE]
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { restrict_to_rehearsal_origin } from './loopback_browser.mjs';
const { chromium } = createRequire(process.env.PLAYWRIGHT_FROM + '/package.json')('playwright');
const [port, duration, out, stopFile] = process.argv.slice(2);
if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535 || port === '8767')
  throw new Error('Expected the private rehearsal port');
mkdirSync(out + '/screenshots', { recursive: true });
const base = `http://127.0.0.1:${port}/`;
const MASK = `*{color:transparent!important;text-shadow:none!important}img,video,canvas{visibility:hidden!important}
[data-shell-status] *{color:revert!important}`;
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
await restrict_to_rehearsal_origin(context, base);
await context.addInitScript(() => {
  const log = (window.__streams = []);
  const path = (url) => { try { return new URL(String(url), location.href).pathname; } catch { return String(url); } };
  const NativeSocket = window.WebSocket;
  window.WebSocket = class extends NativeSocket {
    constructor(url, protocols) { super(url, protocols); const e = { kind: 'ws', path: path(url), source: this }; log.push(e); }
  };
  const NativeSource = window.EventSource;
  if (NativeSource) window.EventSource = class extends NativeSource {
    constructor(url, init) { super(url, init); const e = { kind: 'sse', path: path(url), source: this }; log.push(e); }
  };
});
const page = await context.newPage();
const events = [];
page.on('framenavigated', (f) => { if (f === page.mainFrame()) events.push({ t: Date.now(), kind: 'navigated', url: f.url().replace(base, '/') }); });
page.on('response', (r) => { const u = r.url(); if (u.includes('/api/') && r.status() >= 400) events.push({ t: Date.now(), kind: 'http', status: r.status(), path: u.replace(base, '/').split('?')[0] }); });
page.on('requestfailed', (r) => { if (r.url().includes('/api/')) events.push({ t: Date.now(), kind: 'failed', path: r.url().replace(base, '/').split('?')[0], error: r.failure()?.errorText }); });
await page.goto(base + '#/workspace/chief-of-staff', { waitUntil: 'load' });
await page.waitForTimeout(5000);
const read = () => page.evaluate(() => {
  const card = document.querySelector('[data-connection-status]');
  const slot = document.querySelector('[data-shell-status]');
  const main = document.querySelector('main.shell-content');
  const open = (window.__streams || []).filter((s) => s.source.readyState < 2).map((s) => s.kind + ' ' + s.path).sort();
  return {
    boot_sha: document.querySelector('meta[name="panels-app-sha"]')?.content ?? null,
    route: location.hash,
    chief_view: location.hash.includes('/chief-of-staff') && !!document.querySelector('[data-conversation-pane]'),
    chief_complete: location.hash.includes('/chief-of-staff') && !!document.querySelector('[data-conversation-pane] [data-conversation-entry="complete"]'),
    chief_rest: location.hash.includes('/chief-of-staff') && !!document.querySelector('[data-conversation-pane][data-conversation-state="rest"]'),
    socket_open: (window.__streams || []).some((s) => s.kind === 'ws' && s.source.readyState === 1),
    card_open: !!slot?.hasAttribute('data-open'),
    connection_state: card?.getAttribute('data-connection-state') ?? null,
    status_state: card?.getAttribute('data-status-state') ?? null,
    word: card?.querySelector('.status-word')?.textContent?.trim() ?? null,
    detail: card?.querySelector('.status-detail')?.textContent?.trim() ?? null,
    updating_class: !!main?.classList.contains('update-in-progress'),
    open_streams: open,
  };
});
const timeline = [];
let last = null, shots = 0;
const end = Date.now() + Number(duration) * 1000;
while (Date.now() < end && !(stopFile && existsSync(stopFile))) {
  let s;
  try { s = await read(); } catch (e) { s = { read_error: String(e).slice(0, 200) }; }
  const key = JSON.stringify(s);
  if (key !== last) {
    timeline.push({ t: Date.now(), ...s });
    last = key;
    if (shots < 16) {
      try { await page.addStyleTag({ content: MASK }); await page.screenshot({ path: `${out}/screenshots/${String(shots).padStart(2, '0')}-${Date.now()}.png` }); shots += 1;
        await page.evaluate(() => document.querySelectorAll('style').forEach((x) => { if (x.textContent.includes('color:transparent!important')) x.remove(); })); } catch {}
    }
  }
  await page.waitForTimeout(250);
}
writeFileSync(out + '/old-page-watch.json', JSON.stringify({ started: timeline[0]?.t, ended: Date.now(), timeline, events: events.slice(0, 400) }, null, 1));
for (const e of timeline) console.log(new Date(e.t).toISOString(), JSON.stringify({ ...e, t: undefined }));
await browser.close();
