/**
 * Probe 2 for Ticket t_srm636uf: is the sent message redrawn as a new element when it changes
 * from sending to sent, and does that make it drop to the bottom and rise again? Not for commit.
 * Copy into tests/e2e/ and run: PROBE_OUT=<dir> node_modules/.bin/playwright test probe_send_remount.spec.ts
 *
 * Every painted frame records which DOM element shows the message (a stable number per element),
 * whether it is in the thread or in the held-queue tray, its place on the screen and in the thread,
 * its status text, and the scroll.
 */
import { writeFileSync } from 'node:fs';
import type { Page, Route, BrowserContext } from '@playwright/test';
import { bindConversation, cli, openPage, test, WAIT_MS } from './support/fixtures.ts';
import { post } from './support/conversation.ts';

const OUT = process.env.PANELS_UI_PROOF_DIR ?? process.env.PROBE_OUT ?? '.';
const LENS_STORAGE_KEY = 'panels.conversation.lens';
const SEND_ROUTE = '**/conversation/send';
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const reply = (turn: number) => `## Reply ${turn}\n\n` + Array.from({ length: 4 }, (_, i) => `Paragraph ${i} of reply ${turn}. `.repeat(12)).join('\n\n');

async function ticketHost(server: any, conversation: string, title: string) {
  const id: string = (await cli(server, ['ticket', 'create', '--input-json', '-'], {
    stdin: JSON.stringify({ worker_type: 'coding', title, brief: 'Agreed brief.', manager: { kind: 'chief', id: 'chief' } }), settleBrief: true,
  })).id;
  await post(server, `/api/test/signals/${conversation}/start`);
  await bindConversation(server, 'ticket', id, conversation);
  return { kind: 'ticket', id, label: title, conversation, sendPath: `/api/tickets/${id}/conversation/send` };
}
async function chiefHost(server: any, conversation: string) {
  await post(server, `/api/test/signals/${conversation}/start`);
  await bindConversation(server, 'agent', 'chief_of_staff', conversation);
  return { kind: 'chief', id: 'chief', label: 'Chief of Staff', conversation, sendPath: '/api/chief/conversation/send' };
}
async function fill(server: any, host: any, turns: number) {
  for (let turn = 1; turn <= turns; turn++) {
    if (turn > 1) await post(server, host.sendPath, { sender_label: 'Owner', mode: 'queue', content: [{ piece: 'text', text: `Question ${turn}` }] });
    await post(server, `/api/test/signals/${host.conversation}/message`, { kind: host.kind, id: host.id, label: host.label, text: reply(turn) });
    await post(server, `/api/test/signals/${host.conversation}/finish`);
  }
}

async function startTrace(page: Page, text: string, ms: number) {
  await page.evaluate(([text, ms]) => {
    const frames: any[] = [];
    (window as any).__trace = frames;
    const ids = (window as any).__ids ?? ((window as any).__ids = new WeakMap<Element, number>());
    let next = (window as any).__next ?? 1;
    const idOf = (el: Element | null) => { if (!el) return null; if (!ids.has(el)) { ids.set(el, next++); (window as any).__next = next; } return ids.get(el); };
    const start = performance.now();
    let latest = 0;
    const read = (t: number) => { latest = t; if (t - start < (ms as number)) requestAnimationFrame(read); setTimeout(() => { if (latest === t) capture(t); }, 0); };
    const status = (el: Element | null) => (el?.textContent ?? '').match(/sending…|accepted for delivery|queued|not sent|no response from Panels|the agent did not confirm receipt/i)?.[0] ?? null;
    const capture = (t: number) => {
      const thread = document.querySelector('[data-conversation-thread]') as HTMLElement | null;
      const pane = document.querySelector('[data-conversation-pane]') as HTMLElement | null;
      const region = thread?.closest('.conversation-transcript-region') as HTMLElement | null;
      const inThread = [...(thread?.querySelectorAll<HTMLElement>('[data-conversation-outgoing], [data-conversation-row="prompt"]') ?? [])].filter((n) => (n.textContent ?? '').includes(text as string));
      const node = inThread.at(-1) ?? null;
      const tray = [...document.querySelectorAll<HTMLElement>('[data-conversation-held-row]')].find((n) => (n.textContent ?? '').includes(text as string)) ?? null;
      const tb = thread?.getBoundingClientRect();
      const box = node?.getBoundingClientRect();
      const reserved = thread?.querySelector('[data-conversation-reserved-space]') as HTMLElement | null;

      const contentEls: Element[] = [];
      const consider = (e: Element) => { if (e === reserved) return; if (e.hasAttribute('data-conversation-content')) { for (const c of e.children) consider(c); return; } if (e.getClientRects().length > 0) { contentEls.push(e); return; } for (const c of e.children) consider(c); };
      if (thread) for (const c of thread.children) consider(c);
      const tTop = tb ? tb.top - (thread?.scrollTop ?? 0) : 0;
      const desc = (e: Element) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return { tag: e.tagName.toLowerCase(), cls: (e.getAttribute('class') ?? '').slice(0, 80), attrs: [...e.attributes].filter((a) => a.name.startsWith('data-')).map((a) => a.name + '=' + a.value.slice(0, 40)).join(' '), top: Math.round(r.top - tTop), h: Math.round(r.height), pos: cs.position, tr: cs.transform === 'none' ? null : cs.transform, mb: cs.marginBottom, txt: (e.textContent ?? '').slice(0, 40) }; };
      const lastEls = contentEls.slice(-3).map(desc);
      const deepest = (() => { let best: any = null; for (const e of contentEls) { const r = e.getBoundingClientRect(); const b = r.bottom - tTop; if (!best || b > best.b) best = { b: Math.round(b), d: desc(e) }; } return best; })();
      const msgDocTop = box ? Math.round(box.top - tTop) : null;
      frames.push({
        outs: [...(thread?.querySelectorAll<HTMLElement>('[data-conversation-outgoing]') ?? [])].map((e) => [e.dataset.conversationOutgoing, Math.round(e.getBoundingClientRect().top - tTop), Math.round(e.getBoundingClientRect().height)]),
        lastEls, deepest, msgDocTop, sh: thread ? thread.scrollHeight : null,
        t: Math.round(t - start),
        vis: !!thread && !!region && getComputedStyle(region).visibility !== 'hidden' && thread.clientHeight > 0,
        state: document.querySelector('[data-conversation-state]')?.getAttribute('data-conversation-state') ?? null,
        where: node && tray ? 'both' : node ? 'thread' : tray ? 'tray' : null,
        el: idOf(node), n: inThread.length, trayEl: idOf(tray),
        row: node?.getAttribute('data-conversation-row') ?? null,
        out: node?.getAttribute('data-conversation-outgoing') ?? null,
        sending: node?.getAttribute('data-conversation-sending') === 'true',
        accepted: node?.getAttribute('data-conversation-accepted') === 'true',
        note: status(node) ?? (tray ? 'tray:' + status(tray) : null),
        screen: box ? Math.round(box.top) : tray ? Math.round(tray.getBoundingClientRect().top) : null,
        top: box && tb ? Math.round(box.top - tb.top) : null,
        h: box ? Math.round(box.height) : null,
        st: thread ? Math.round(thread.scrollTop) : null,
        max: thread ? Math.round(thread.scrollHeight - thread.clientHeight) : null,
        ch: thread?.clientHeight ?? null,
        room: reserved ? Math.round(reserved.getBoundingClientRect().height) : 0,
        pane: pane ? Math.round(pane.getBoundingClientRect().height) : null,
      });
    };
    requestAnimationFrame(read);
  }, [text, ms] as const);
}

function judge(frames: any[]) {
  const shown = frames.filter((f) => f.vis && f.screen !== null);
  const elements = [...new Set(frames.filter((f) => f.el !== null).map((f) => f.el))];
  const wheres: string[] = [];
  for (const f of frames) if (f.where && wheres.at(-1) !== f.where) wheres.push(f.where);
  const notes: string[] = [];
  for (const f of frames) if (notes.at(-1) !== (f.note ?? '-')) notes.push(f.note ?? '-');
  // Screen motion after the pane reached its final height and the message reached the thread's top.
  const finalPane = shown.at(-1)?.pane;
  const si = shown.findIndex((f) => f.pane === finalPane && f.where === 'thread' && f.top !== null && f.top <= 60);
  let drop = 0; let worst = -1;
  if (si >= 0) for (let i = si; i < shown.length; i++) { const d = shown[i].screen - shown[si].screen; if (d > drop) { drop = d; worst = i; } }
  const rise = worst >= 0 ? shown[worst].screen - Math.min(...shown.slice(worst).map((f) => f.screen)) : 0;
  const elementChanges = frames.filter((f, i) => i > 0 && f.el !== null && frames[i - 1].el !== null && f.el !== frames[i - 1].el).map((f) => ({ t: f.t, note: f.note }));
  const gaps = frames.filter((f, i) => i > 0 && f.el === null && frames[i - 1].el !== null && f.vis).map((f) => f.t);
  return { jump: drop > 80 && rise > 80, drop, rise, elements: elements.length, elementChanges, gapsInThread: gaps, wheres: wheres.join('>'), notes: notes.join('>') };
}

type Ctx = { page: Page; context: BrowserContext; server: any; a: any; n: number };
type Condition = { name: string; mode?: 'queue' | 'steer'; running?: boolean; serverLate?: number; ackLate?: number; socketLate?: number; finishTurnAt?: number };

const CONDITIONS: Condition[] = [
  { name: 'idle-instant' },
  { name: 'idle-server-late-3s', serverLate: 3000 },
  { name: 'idle-ack-late-3s', ackLate: 3000 },
  { name: 'idle-socket-late-3s', socketLate: 3000 },
  { name: 'running-steer-instant', running: true, mode: 'steer' },
  { name: 'running-steer-ack-late-3s', running: true, mode: 'steer', ackLate: 3000 },
  { name: 'running-queue-instant-turn-ends-2s', running: true, mode: 'queue', finishTurnAt: 2000 },
  { name: 'running-queue-ack-late-3s-turn-ends-1s', running: true, mode: 'queue', ackLate: 3000, finishTurnAt: 1000 },
  { name: 'running-queue-server-late-3s-turn-ends-1s', running: true, mode: 'queue', serverLate: 3000, finishTurnAt: 1000 },
  { name: 'running-queue-socket-late-3s-turn-ends-1s', running: true, mode: 'queue', socketLate: 3000, finishTurnAt: 1000 },
  { name: 'running-queue-server-late-2s-turn-ends-4s', running: true, mode: 'queue', serverLate: 2000, finishTurnAt: 4000 },
];

const socketHold = { ms: 0 };
async function holdTheLiveSocket(context: BrowserContext) {
  await context.routeWebSocket(/\/api\/live/, (ws) => {
    const server = ws.connectToServer();
    let chain = Promise.resolve();
    ws.onMessage((m) => server.send(m));
    server.onMessage((m) => {
      const due = Date.now() + socketHold.ms;
      chain = chain.then(async () => { const wait = due - Date.now(); if (wait > 0) await sleep(wait); try { ws.send(m); } catch {} });
    });
    ws.onClose((code, reason) => server.close({ code, reason }));
    server.onClose((code, reason) => ws.close({ code, reason }));
  });
}

async function endTurn(ctx: Ctx) {
  await post(ctx.server, `/api/test/signals/${ctx.a.conversation}/message`, { kind: ctx.a.kind, id: ctx.a.id, label: ctx.a.label, text: reply(100 + ctx.n) });
  await post(ctx.server, `/api/test/signals/${ctx.a.conversation}/finish`, { only_if_running: true });
}

async function chooseMode(page: Page, mode: 'queue' | 'steer') {
  const trigger = page.locator('[data-conversation-send-mode-trigger]');
  if (!(await trigger.count())) return 'no-picker';
  await trigger.click();
  await page.locator(`[data-conversation-send-mode-choice="${mode}"]`).click();
  return mode;
}

async function runCondition(ctx: Ctx, where: string, pane: 'open' | 'docked', cond: Condition) {
  const { page } = ctx;
  if (pane === 'docked' && !(await page.locator('[data-conversation-state="rest"]').count())) {
    await page.locator('[data-conversation-collapse]').click();
    await page.locator('[data-conversation-state="rest"]').waitFor({ timeout: WAIT_MS });
  } else if (pane === 'open' && await page.locator('[data-conversation-state="rest"]').count()) {
    await page.locator('[data-conversation-expand]').click();
  }
  await page.waitForTimeout(1200);
  if (cond.running) {
    await post(ctx.server, `/api/test/signals/${ctx.a.conversation}/start`).catch(() => {});
    await post(ctx.server, `/api/test/signals/${ctx.a.conversation}/backend-news`, { events: [{ kind: 'AgentMessageDelta', text_delta: 'Working on it. '.repeat(20) }] });
    await page.waitForTimeout(1000);
  }
  const text = `Probe send ${ctx.n} ${cond.name}`;
  const field = page.locator('[data-conversation-input]');
  await field.click();
  await field.fill(text);
  const modeUsed = cond.mode ? await chooseMode(page, cond.mode) : 'default';
  if (pane === 'docked' && !(await page.locator('[data-conversation-state="rest"]').count())) {
    await page.locator('[data-conversation-collapse]').click().catch(() => {});
    await page.waitForTimeout(500);
  }
  let handler: ((route: Route) => Promise<void>) | null = null;
  if (cond.serverLate || cond.ackLate) {
    handler = async (route: Route) => {
      if (cond.serverLate) { await sleep(cond.serverLate); await route.continue(); return; }
      const response = await route.fetch();
      await sleep(cond.ackLate!);
      await route.fulfill({ response });
    };
    await page.route(SEND_ROUTE, handler);
  }
  const traceMs = Math.max((cond.serverLate ?? 0), (cond.ackLate ?? 0), (cond.socketLate ?? 0), cond.finishTurnAt ?? 0) + 4000;
  await startTrace(page, text, traceMs);
  if (cond.socketLate) socketHold.ms = cond.socketLate;
  await field.click();
  await page.keyboard.press('Enter');
  const started = Date.now();
  if (cond.finishTurnAt) { await sleep(cond.finishTurnAt); await endTurn(ctx); }
  if (cond.socketLate) { await sleep(Math.max(0, cond.socketLate - (Date.now() - started))); socketHold.ms = 0; }
  await sleep(Math.max(0, traceMs + 300 - (Date.now() - started)));
  const frames: any[] = await page.evaluate(() => (window as any).__trace);
  if (handler) await page.unroute(SEND_ROUTE, handler);
  const verdict = judge(frames);
  writeFileSync(`${OUT}/probe-${where}-${pane}-${cond.name}.json`, JSON.stringify({ where, pane, condition: cond.name, modeUsed, verdict, frames }));
  console.log('PROBE', JSON.stringify({ where, pane, condition: cond.name, modeUsed, ...verdict }));
  await endTurn(ctx);
  await page.waitForTimeout(800);
  await endTurn(ctx);
  await page.waitForTimeout(1200);
}

for (const [where, lens] of [['ticket-full', 'full']] as const) {
  for (const pane of ['docked'] as const) {
    test(`send remount (${where}, ${pane})`, async ({ signalServer: server, newContext }) => {
      test.setTimeout(1_500_000);
      const context = await newContext({ viewport: { width: 1280, height: 800 } });
      await context.addInitScript(([key, value]) => window.localStorage.setItem(key, value), [LENS_STORAGE_KEY, lens] as const);
      await holdTheLiveSocket(context);
      const conv = `rm-${where}-${pane}`;
      const a = where.startsWith('chief') ? await chiefHost(server, conv) : await ticketHost(server, conv, 'Remount A');
      await fill(server, a, 10);
      const route = a.kind === 'chief' ? '#/workspace/chief-of-staff' : `#/workspace/${a.id}`;
      const ready = a.kind === 'chief' ? '[data-conversation-state]' : `[data-screen="ticket"][data-ticket-id="${a.id}"]`;
      const page = await openPage(context, server, route, ready);
      const throttle = Number(process.env.PROBE_THROTTLE ?? 4);
      if (throttle > 1) await (await context.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: throttle });
      await page.waitForTimeout(1500);
      const only = process.env.PROBE_ONLY ? new RegExp(process.env.PROBE_ONLY) : null;
      const repeats = Number(process.env.PROBE_REPEATS ?? 3);
      let n = 1;
      for (let r = 0; r < repeats; r++)
        for (const cond of CONDITIONS.filter((c) => !only || only.test(c.name)))
          await runCondition({ page, context, server, a, n: n++ }, where, pane, r ? { ...cond, name: `${cond.name}-r${r}` } : cond);
    });
  }
}
