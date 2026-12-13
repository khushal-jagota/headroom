// Headless browser pass on the COPY (loopback only). For each target: open its hash route, time
// until the pane's first stream snapshot and until the transcript region reports 'complete',
// then hold 2 s and require the stream still open, no connection-trouble mark, no upgrade 409.
// Screenshots hide all text and media. Usage: PLAYWRIGHT_FROM=tests/e2e node browser_check.mjs PORT TARGETS_JSONL OUT_DIR
import { createRequire } from 'node:module';
const { chromium } = createRequire(process.env.PLAYWRIGHT_FROM + '/package.json')('playwright');
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { restrict_to_rehearsal_origin } from './loopback_browser.mjs';
const [port, targets_file, out] = process.argv.slice(2);
if (port === '8767') throw new Error('never the live port');
mkdirSync(out + '/screenshots', { recursive: true });
const base = `http://127.0.0.1:${port}/`;
const targets = readFileSync(targets_file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
targets.push({ kind: 'review', id: 'review' });
const route = (t) => t.kind === 'chief' ? '#/workspace/chief-of-staff' : t.kind === 'manager' ? `#/workspace/manager/${t.id}`
  : t.kind === 'ticket' ? `#/workspace/${t.id}` : '#/review';
const MASK = `*{color:transparent!important;text-shadow:none!important;caret-color:transparent!important}
img,video,canvas,svg image,picture{visibility:hidden!important}`;
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
await restrict_to_rehearsal_origin(context, base);
await context.addInitScript(() => {
  const log = (window.__streams = []);
  // The page's one live socket. `snapshots` holds the time of the latest conversation_view snapshot
  // for each conversation, found through the subscribe frame that the page sent.
  const Native = window.WebSocket;
  window.WebSocket = class extends Native {
    constructor(url, protocols) {
      super(url, protocols);
      const entry = { url: String(url), created: performance.now(), open: null, snapshots: {}, errors: 0 };
      const subscriptions = {};
      log.push(entry);
      this.__entry = entry;
      this.addEventListener('open', () => { entry.open ??= performance.now(); });
      this.addEventListener('error', () => { entry.errors += 1; });
      this.addEventListener('message', (event) => {
        try {
          const frame = JSON.parse(event.data);
          if (frame.kind === 'snapshot' && subscriptions[frame.sub]) entry.snapshots[subscriptions[frame.sub]] = performance.now();
        } catch {}
      });
      const send = this.send.bind(this);
      this.send = (data) => {
        try {
          const frame = JSON.parse(data);
          if (frame.op === 'subscribe' && frame.kind === 'conversation_view') subscriptions[frame.id] = frame.conversation_id;
        } catch {}
        return send(data);
      };
      window.__sources = window.__sources || [];
      window.__sources.push(this);
    }
  };
  // Shell monitor: every 100 ms, keep each change of the status card, navigation-health line,
  // dimming and any conversation connection mark, with the route at that moment.
  const shell = (window.__shell = []);
  let last = null;
  setInterval(() => {
    const slot = document.querySelector('[data-shell-status]');
    const card = document.querySelector('[data-connection-status]');
    const nav = document.querySelector('[data-navigation-health]');
    const main = document.querySelector('main.shell-content');
    const s = { card_open: !!slot?.hasAttribute('data-open'), connection_state: card?.getAttribute('data-connection-state') ?? null,
      status_state: card?.getAttribute('data-status-state') ?? null, word: card?.querySelector('.status-word')?.textContent?.trim() ?? null,
      navigation: nav ? nav.textContent.trim() : null, dimmed: !!main?.classList.contains('update-dimmed'),
      connection_marks: document.querySelectorAll('[data-conversation-connection]').length };
    const key = JSON.stringify(s);
    if (key !== last) { shell.push({ t: Date.now(), route: location.hash, ...s }); last = key; }
  }, 100);
});
const page = await context.newPage();
const responses = [];
page.on('response', (r) => { const u = r.url(); if (u.includes('/api/')) responses.push({ url: u.replace(base, '/'), status: r.status(), at: Date.now() }); });
const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 300)); });
const t0 = Date.now();
await page.goto(base + '#/workspace', { waitUntil: 'load' });
const app_load_ms = Date.now() - t0;
const results = [];
for (const t of targets) {
  const from = responses.length;
  const started = Date.now();
  await page.evaluate(() => { window.__mark = performance.now(); });
  await page.evaluate((h) => { location.hash = h; }, route(t));
  const r = { kind: t.kind, id: t.id, conversation_id: t.conversation_id ?? null };
  try {
    if (t.kind === 'review') {
      await page.locator('[data-deck-item]').first().waitFor({ state: 'visible', timeout: 60000 });
      r.complete_seconds = (Date.now() - started) / 1000;
      r.review_cards = await page.locator('[data-deck-item]').count();
      r.api_failures = responses.slice(from).filter((x) => x.status >= 400).map((x) => `${x.status} ${x.url.split('?')[0]}`);
      r.pass = !responses.slice(from).some((x) => x.status >= 500 && !x.url.startsWith('/api/conversation/backends'));
    } else if (t.kind === 'manager' && !t.conversation_id) {
      const workspace = page.locator(`[data-manager-workspace="${t.id}"]`);
      await workspace.getByText(t.title, { exact: true }).first().waitFor({ state: 'visible', timeout: 15000 });
      r.complete_seconds = (Date.now() - started) / 1000;
      r.pass = true;
    } else {
      const pane = page.locator(`[data-conversation-pane][data-conversation-id="${t.conversation_id}"]`);
      await pane.waitFor({ state: 'attached', timeout: 60000 });
      // Chief and Manager pages show the conversation collapsed ('rest'); open it as the owner would.
      const expand = pane.locator('[data-conversation-expand]');
      r.opened_from_rest = (await pane.getAttribute('data-conversation-state')) === 'rest' && (await expand.count()) > 0;
      if (r.opened_from_rest) await expand.first().click();
      await pane.locator('[data-conversation-entry="complete"]').waitFor({ state: 'attached', timeout: 60000 });
      r.complete_seconds = (Date.now() - started) / 1000;
      const stream = await page.evaluate((id) => {
        const e = [...window.__streams].reverse().find((s) => s.snapshots[id] >= window.__mark);
        return e ? { snapshot_seconds: (e.snapshots[id] - window.__mark) / 1000 } : null;
      }, t.conversation_id);
      r.stream_snapshot_seconds = stream?.snapshot_seconds ?? null;
      await page.waitForTimeout(2000);
      const held = await page.evaluate((id) => {
        const i = [...window.__streams].map((s, n) => [s, n]).reverse().find(([s]) => s.snapshots[id] !== undefined);
        if (!i) return null;
        return { ready_state: window.__sources[i[1]].readyState, errors: i[0].errors };
      }, t.conversation_id);
      r.stream_after_2s = held;
      r.connection_trouble = (await pane.locator('[data-conversation-connection]').count()) > 0;
      r.load_error = (await pane.locator('[data-conversation-entry-status="error"]').count()) > 0;
      const mine = responses.slice(from);
      r.view_http = mine.filter((x) => x.url.includes(`/conversations/${t.conversation_id}/view`) && !x.url.includes('/tail')).map((x) => x.status);
      r.upgrading_409 = mine.some((x) => x.status === 409 && x.url.includes('/view'));
      r.upgrading_text = (await page.getByText('Conversation view is upgrading').count()) > 0;
      r.other_api_failures = mine.filter((x) => x.status >= 400).map((x) => `${x.status} ${x.url.split('?')[0]}`);
      r.pass = r.stream_snapshot_seconds !== null && held?.ready_state === 1 && held.errors === 0 && !r.connection_trouble && !r.load_error && !r.upgrading_409 && !r.upgrading_text;
    }
  } catch (error) {
    r.pass = false;
    r.error = String(error).slice(0, 300);
  }
  if (t.kind !== 'manager' || results.filter((x) => x.kind === 'manager').length < 2) {
    await page.addStyleTag({ content: MASK });
    await page.screenshot({ path: `${out}/screenshots/${t.kind}-${t.id}.png` });
    await page.evaluate(() => document.querySelectorAll('style').forEach((s) => { if (s.textContent.includes('color:transparent!important')) s.remove(); }));
  }
  results.push(r);
  console.log(JSON.stringify({ kind: r.kind, id: r.id, pass: r.pass, complete: r.complete_seconds, snapshot: r.stream_snapshot_seconds, error: r.error, stream_after_2s: r.stream_after_2s, connection_trouble: r.connection_trouble, load_error: r.load_error, upgrading_409: r.upgrading_409, other_api_failures: r.other_api_failures }));
}
// Every distinct stream route the app opened (one URL per path): re-open it from the page and read its first bytes.
const retry_frames = await page.evaluate(async () => {
  const seen = new Map();
  // A WebSocket route (/api/live) has no event-stream retry frame, and fetch cannot open it.
  for (const s of window.__streams) { const u = new URL(s.url, location.href); if (u.protocol === 'ws:' || u.protocol === 'wss:') continue; const key = u.pathname.replace(/conv_[0-9a-f]+/, ':id'); if (!seen.has(key)) seen.set(key, u.href); }
  const out = [];
  for (const [route, href] of seen) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const r = await fetch(href, { headers: { accept: 'text/event-stream' }, signal: controller.signal });
      const reader = r.body.getReader();
      let text = '';
      while (text.length < 13) { const { value, done } = await reader.read(); if (done) break; text += new TextDecoder().decode(value); }
      out.push({ route, status: r.status, first_bytes: text.slice(0, 40), starts_with_retry_1000: text.startsWith('retry: 1000\n\n') });
    } catch (e) { out.push({ route, error: String(e).slice(0, 200) }); }
    finally { clearTimeout(timer); controller.abort(); }
  }
  return out;
});
console.log(JSON.stringify({ retry_frames }));
const shell_timeline = await page.evaluate(() => window.__shell);
console.log(JSON.stringify({ shell_timeline }));
await browser.close();
writeFileSync(out + '/browser-results.json', JSON.stringify({ app_load_ms, total_seconds: (Date.now() - t0) / 1000, console_errors: consoleErrors.slice(0, 50), retry_frames, shell_timeline, results }, null, 1));
