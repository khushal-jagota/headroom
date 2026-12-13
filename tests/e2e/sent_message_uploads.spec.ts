/**
 * Sends and uploads belong to the app.
 *
 * Risk: a message with a file stops when its page closes or reloads, and every message after it
 * waits forever. Only a real browser can prove page teardown, a reload and a real upload, so
 * these run against the scripted signal server. Each test proves one rule of the one line:
 * uploads survive a reload or request failure, and both surfaces see the same queue.
 */
import type { Page } from '@playwright/test';
import { bindConversation, expect, openPage, test, WAIT_MS, type ServerHandle } from './support/fixtures.ts';
import { openConversationLayer, post } from './support/conversation.ts';

const BYTES = '**/api/conversation/video-uploads/*/bytes';
const ARRIVAL_MS = 30_000;

/** A gate the test opens itself. Requests held on it wait until then, however slow the runner. */
function gate(): { opened: Promise<void>; open: () => void } {
  let open = () => {};
  const opened = new Promise<void>(done => { open = done; });
  return { opened, open };
}

async function chiefPage(server: ServerHandle, context: Parameters<typeof openPage>[0], conversation: string): Promise<Page> {
  await post(server, `/api/test/signals/${conversation}/start`);
  await bindConversation(server, 'agent', 'chief_of_staff', conversation);
  await post(server, `/api/test/signals/${conversation}/finish`);
  const page = await openPage(context, server, '#/workspace/chief-of-staff', '[data-conversation-input]');
  page.setDefaultTimeout(WAIT_MS);
  return page;
}

type Send = { words: string; fate: string | null };
/** Every send the page makes, in the order it makes them, by the words in it, with home's answer. */
function watchSends(page: Page): Send[] {
  const sends: Send[] = [];
  const asked = new Map<object, Send>();
  page.on('request', request => {
    if (request.method() !== 'POST' || !/\/conversation\/send$/.test(request.url())) return;
    const body = request.postDataJSON() as { content: { piece: string; text?: string }[] };
    const send = { words: body.content.flatMap(piece => piece.piece === 'text' ? [piece.text!] : [`[${piece.piece}]`]).join(' '), fate: null };
    sends.push(send);
    asked.set(request, send);
  });
  page.on('response', async response => {
    const send = asked.get(response.request());
    if (send) send.fate = response.ok() ? String((await response.json().catch(() => ({}))).fate) : `HTTP ${response.status()}`;
  });
  return sends;
}

/** Hold the upload's bytes until the gate opens. Resolves once the first bytes request is held. */
async function heldBytes(page: Page, until: Promise<void>): Promise<{ held: Promise<void>; transfers: () => number }> {
  const first = gate();
  let transfers = 0;
  await page.route(BYTES, async route => {
    transfers += 1;
    first.open();
    await until;
    await route.continue().catch(() => undefined);
  });
  return { held: first.opened, transfers: () => transfers };
}

async function attach(page: Page, name: string): Promise<void> {
  const surface = page.locator('[data-conversation-input]').locator('xpath=ancestor::*[@data-composer-attachment-surface][1]');
  await surface.locator('input[type=file]').setInputFiles({ name, mimeType: 'image/png', buffer: Buffer.alloc(40_000, 3) });
}

async function send(page: Page, words: string): Promise<void> {
  const field = page.locator('[data-conversation-input]');
  await field.fill(words);
  await field.press('Enter');
  await expect(field).toHaveValue('');
}

/** Home took each of these messages, and they went out in this order. The scripted agent
 *  takes the first and queues the rest, so taken means accepted, queued or started. */
async function expectTaken(sends: Send[], words: string[]): Promise<void> {
  const fateOf = (word: string) => sends.filter(send => send.words.startsWith(word)).at(-1)?.fate ?? null;
  await expect.poll(() => words.map(fateOf), { timeout: ARRIVAL_MS })
    .toEqual(words.map(() => expect.stringMatching(/^(accepted|queued|started|injected)$/)));
  const order = words.map(word => sends.findIndex(send => send.words.startsWith(word)));
  expect(order).toEqual([...order].sort((one, other) => one - other));
}

function message(page: Page, words: string) {
  return page.locator('article[data-conversation-outgoing]', { hasText: words });
}

test('a reload mid-upload resumes it', async ({ signalServer, newContext }) => {
  const page = await chiefPage(signalServer, await newContext(), 'reload');
  const sends = watchSends(page);
  const reloaded = gate();
  const bytes = await heldBytes(page, reloaded.opened);
  const cut: string[] = [];
  page.on('requestfailed', request => { if (/\/bytes$/.test(request.url())) cut.push(request.failure()?.errorText ?? 'failed'); });
  await attach(page, 'reload.png');
  await send(page, 'R1 with a file');
  await send(page, 'R2 words');
  await send(page, 'R3 more words');
  // The reload cuts the bytes off mid-transfer. The file starts again from the bytes the tab kept.
  await bytes.held;
  await page.reload();
  await page.locator('[data-conversation-input]').waitFor();
  reloaded.open();
  await expectTaken(sends, ['R1', 'R2', 'R3']);
  expect(cut.length, 'the reload cut the first transfer').toBeGreaterThan(0);
  expect(bytes.transfers(), 'the file was sent again after the reload').toBeGreaterThan(1);
  await page.screenshot({ path: test.info().outputPath('reload-arrived.png') });
});

test('a dropped upload connection retries', async ({ signalServer, newContext }) => {
  const page = await chiefPage(signalServer, await newContext(), 'dropped');
  const sends = watchSends(page);
  let drops = 0;
  await page.route(BYTES, async route => {
    if (drops++ === 0) await route.abort('connectionreset');
    else await route.continue();
  });
  await attach(page, 'dropped.png');
  await send(page, 'D1 with a file');
  await send(page, 'D2 words');
  await expectTaken(sends, ['D1', 'D2']);
  expect(drops).toBeGreaterThanOrEqual(2);
});

test('a Review reply whose file is gone can be tried and edited from the thread', async ({ signalServer, newContext }) => {
  const page = await chiefPage(signalServer, await newContext(), 'review-gone');
  await page.route(BYTES, route => route.abort('connectionreset'));
  await page.goto(`${signalServer.base}/#/review`);
  const chief = page.locator('[data-review-chief-composer]');
  await chief.locator('input[type=file]').setInputFiles({ name: 'gone.png', mimeType: 'image/png', buffer: Buffer.alloc(40_000, 3) });
  await chief.locator('[data-review-reply]').fill('V1 from Review with a file');
  await chief.locator('[data-review-send]').click();
  // Review keeps the words greyed while the reply waits. It is sent once the tab saved it.
  await page.waitForFunction(() => (sessionStorage.getItem('panels.sent-messages.owner:chief') ?? '').includes('V1 from Review'));
  // The reload finds no copy of the bytes, so the reply steps out in the conversation's line.
  await page.evaluate(() => new Promise<void>(done => {
    const request = indexedDB.deleteDatabase('panels-attachment-update-handoff');
    request.onsuccess = request.onerror = request.onblocked = () => done();
  }));
  await page.goto(`${signalServer.base}/#/workspace/chief-of-staff`);
  await page.reload();
  await page.locator('[data-conversation-input]').waitFor();
  if (await page.locator('[data-conversation-expand]').isVisible()) await openConversationLayer(page);
  const reply = message(page, 'V1 from Review with a file');
  // Try Again says plainly that the file has to be selected again.
  await reply.locator('[data-conversation-upload-retry]').click();
  await expect(reply).toContainText('The file has to be selected again');
  await page.screenshot({ path: test.info().outputPath('review-reply-try-again.png') });
  // Edit puts the words in the conversation's box, which takes the file again.
  await reply.locator('[data-conversation-upload-edit]').click();
  await expect(page.locator('[data-conversation-input]')).toHaveValue('V1 from Review with a file');
  await expect(page.getByText('Select gone.png again before sending.')).toBeVisible();
  await expect(reply).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('review-reply-edit.png') });
});

test('a file attached while the pane loads is accepted', async ({ signalServer, newContext }) => {
  await post(signalServer, '/api/test/signals/loading/start');
  await bindConversation(signalServer, 'agent', 'chief_of_staff', 'loading');
  await post(signalServer, '/api/test/signals/loading/finish');
  const page = await (await newContext()).newPage();
  page.setDefaultTimeout(WAIT_MS);
  const sends = watchSends(page);
  let slow = true;
  const loaded = gate();
  // The pane's read of its conversation waits until the file has been reserved.
  await page.route('**/api/conversation/conversations/loading', async route => {
    if (slow && route.request().method() === 'GET') await loaded.opened;
    await route.continue().catch(() => undefined);
  });
  const reservations: (string | null)[] = [];
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/video-uploads')) reservations.push(request.postDataJSON().destination.expected_conversation_id);
  });
  await page.goto(`${signalServer.base}/#/workspace/chief-of-staff`);
  await page.locator('[data-conversation-input]').waitFor();
  await attach(page, 'early.png');
  await expect.poll(() => reservations.length).toBe(1);
  // The pane had not read its conversation when the file was reserved.
  expect(reservations).toEqual([null]);
  slow = false;
  loaded.open();
  await send(page, 'E1 attached while loading');
  await expectTaken(sends, ['E1']);
});

test('Review and the conversation share one line', async ({ signalServer, newContext }) => {
  const page = await chiefPage(signalServer, await newContext(), 'shared');
  const sends = watchSends(page);
  // The file's bytes wait until Review has sent its own reply behind it.
  const replied = gate();
  await heldBytes(page, replied.opened);
  await attach(page, 'shared.png');
  await send(page, 'S1 from the conversation with a file');
  await page.goto(`${signalServer.base}/#/review`);
  const chief = page.locator('[data-review-chief-composer]');
  await chief.waitFor();
  // Review shows the conversation's message in the line, still on its way.
  await expect(chief.locator('[data-review-sent-line]', { hasText: 'S1 from the conversation' })).toHaveAttribute('data-review-sent-line-state', 'waiting');
  await page.screenshot({ path: test.info().outputPath('review-shows-line.png') });
  await chief.locator('[data-review-reply]').fill('S2 from Review');
  await chief.locator('[data-review-send]').click();
  // The reply has joined the line once the tab has saved it.
  await page.waitForFunction(() => (sessionStorage.getItem('panels.sent-messages.owner:chief') ?? '').includes('S2 from Review'));
  replied.open();
  await expectTaken(sends, ['S1', 'S2']);
  expect(sends.map(send => send.words)).toEqual(['S1 from the conversation with a file [attachment_upload]', 'S2 from Review']);
});
