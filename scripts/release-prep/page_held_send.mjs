// Open the Chief page on the COPY. When the page shows the update pause, type one owner message and press
// Enter, so that the page holds it. Record every send request and its status, and the page's boot SHA,
// until STOP_FILE exists. Usage: PLAYWRIGHT_FROM=<dir> node page_held_send.mjs PORT OUT_JSON TEXT STOP_FILE
import { createRequire } from 'node:module';
import { existsSync, writeFileSync } from 'node:fs';
const { chromium } = createRequire(process.env.PLAYWRIGHT_FROM + '/package.json')('playwright');
const [port, out, text, stop] = process.argv.slice(2);
if (port === '8767') throw new Error('never the live port');
const base = `http://127.0.0.1:${port}/`;
const browser = await chromium.launch({ headless: true });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
const events = [];
const note = (e) => events.push({ t: Date.now(), ...e });
page.on('request', (r) => { if (r.method() !== 'GET' && r.url().includes('/api/')) note({ kind: 'request', method: r.method(), path: r.url().replace(base, '/').split('?')[0], body: (r.postData() || '').includes(text) ? 'has-text' : '' }); });
page.on('response', (r) => { if (r.request().method() !== 'GET' && r.url().includes('/api/')) note({ kind: 'response', status: r.status(), path: r.url().replace(base, '/').split('?')[0], admitted: r.headers()['x-panels-write-admitted'] ?? null }); });
page.on('framenavigated', (f) => { if (f === page.mainFrame()) note({ kind: 'navigated' }); });
await page.goto(base + '#/workspace/chief-of-staff', { waitUntil: 'load' });
await page.waitForTimeout(5000);
const state = () => page.evaluate(() => ({ boot: document.querySelector('meta[name="panels-app-sha"]')?.content ?? null,
  paused: !!document.querySelector('main.shell-content')?.classList.contains('update-dimmed') || !!document.querySelector('main.shell-content')?.classList.contains('update-in-progress') }));
note({ kind: 'start', ...(await state()) });
let typed = false, last = '';
while (!existsSync(stop)) {
  let s; try { s = await state(); } catch (e) { s = { error: String(e).slice(0, 120) }; }
  const k = JSON.stringify(s); if (k !== last) { note({ kind: 'state', ...s }); last = k; }
  if (!typed && s.paused) {
    try {
      const box = page.locator('textarea:visible').last();
      await box.click({ timeout: 3000, force: true }); await box.fill(text, { timeout: 3000, force: true }); await box.press('Enter');
      note({ kind: 'typed', value_after: await box.inputValue().catch(() => null) });
      await page.waitForTimeout(1500); await page.screenshot({ path: out.replace(/\.json$/, '-after-type.png') });
    } catch (e) { note({ kind: 'type_failed', error: String(e).slice(0, 300) }); }
    typed = true;
  }
  await page.waitForTimeout(250);
}
note({ kind: 'end', ...(await state().catch(() => ({}))) });
await page.screenshot({ path: out.replace(/\.json$/, '-end.png') }).catch(() => {});
note({ kind: 'end_text', text: (await page.locator('main').innerText().catch(() => '')).split('\n').filter((l) => /held write|paused|Waiting|not sent|Retry|Sending/i.test(l)).slice(0, 20) });
writeFileSync(out, JSON.stringify(events, null, 1));
await browser.close();
