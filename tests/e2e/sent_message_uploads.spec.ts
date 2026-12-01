/**
 * Sends and uploads belong to the app.
 *
 * Risk: a message with a file stops when its page closes or reloads, and every message after it
 * waits forever. Only a real browser can prove page teardown, a reload and a real upload, so
 * these run against the scripted signal server. Each test proves one rule of the one line:
 * the upload goes on, messages arrive in order, and a message that truly failed steps out.
 */
import type { Page } from '@playwright/test';
import { bindConversation, expect, openPage, test, WAIT_MS, type ServerHandle } from './support/fixtures.ts';
import { createTicketConversation, openConversationLayer, post } from './support/conversation.ts';

const BYTES = '**/api/conversation/video-uploads/*/bytes';
/** Long enough to leave or reload the page while the bytes are on their way. */
const SLOW_UPLOAD_MS = 2_500;
const ARRIVAL_MS = 30_000;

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

async function slowBytes(page: Page, ms = SLOW_UPLOAD_MS): Promise<void> {
  await page.route(BYTES, async route => {
    await new Promise(done => setTimeout(done, ms));
    await route.continue().catch(() => undefined);
  });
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

async function goToReviewAndBack(page: Page, server: ServerHandle, back: string): Promise<void> {
  await page.goto(`${server.base}/#/review`);
  await page.locator('[data-review-chief-composer]').waitFor();
  await page.goto(`${server.base}/${back}`);
  await page.locator('[data-conversation-input]').waitFor();
}

test('leaving the page mid-upload keeps the upload', async ({ signalServer, newContext }) => {
  const page = await chiefPage(signalServer, await newContext(), 'leave');
  const sends = watchSends(page);
  await slowBytes(page);
  await attach(page, 'leave.png');
  await send(page, 'L1 with a file');
  await send(page, 'L2 words');
  await send(page, 'L3 more words');
  await goToReviewAndBack(page, signalServer, '#/workspace/chief-of-staff');
  await expectTaken(sends, ['L1', 'L2', 'L3']);
  expect(sends.map(send => send.words)).toEqual(['L1 with a file [attachment_upload]', 'L2 words', 'L3 more words']);
});

test('a reload mid-upload resumes it', async ({ signalServer, newContext }) => {
  const page = await chiefPage(signalServer, await newContext(), 'reload');
  const sends = watchSends(page);
  await slowBytes(page);
  await attach(page, 'reload.png');
  await send(page, 'R1 with a file');
  await send(page, 'R2 words');
  await send(page, 'R3 more words');
  // The reload cuts the bytes off mid-transfer. The file starts again from the bytes the tab kept.
  await page.reload();
  await page.locator('[data-conversation-input]').waitFor();
  await expectTaken(sends, ['R1', 'R2', 'R3']);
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

test('a file message keeps its place while it uploads', async ({ signalServer, newContext }) => {
  const page = await chiefPage(signalServer, await newContext(), 'place');
  const sends = watchSends(page);
  await slowBytes(page, 4_000);
  await attach(page, 'place.png');
  await send(page, 'P1 with a file');
  await send(page, 'P2 sent after it');
  await expect(message(page, 'P1 with a file').locator('[data-conversation-message-status]')).toContainText('Uploading');
  await expect(message(page, 'P2 sent after it').locator('[data-conversation-message-status]')).toContainText('Waiting');
  await page.screenshot({ path: test.info().outputPath('waiting-behind-upload.png') });
  expect(sends).toEqual([]);
  await expectTaken(sends, ['P1', 'P2']);
  expect(sends.map(send => send.words)).toEqual(['P1 with a file [attachment_upload]', 'P2 sent after it']);
});

test('a truly failed upload steps out', async ({ signalServer, newContext }) => {
  const page = await chiefPage(signalServer, await newContext(), 'failed');
  const sends = watchSends(page);
  // The bytes never get through, and the reload finds no copy of them in the tab.
  await page.route(BYTES, route => route.abort('connectionreset'));
  await attach(page, 'failed.png');
  await send(page, 'F1 with a file');
  await send(page, 'F2 words behind it');
  await page.evaluate(() => new Promise<void>(done => {
    const request = indexedDB.deleteDatabase('panels-attachment-update-handoff');
    request.onsuccess = request.onerror = request.onblocked = () => done();
  }));
  await page.reload();
  await page.locator('[data-conversation-input]').waitFor();
  await expectTaken(sends, ['F2']);
  // The dock opens collapsed after a reload: open the thread to see the message that stepped out.
  await openConversationLayer(page);
  const failed = message(page, 'F1 with a file');
  await expect(failed.locator('[data-conversation-upload-retry]')).toBeVisible();
  await expect(failed.locator('[data-conversation-upload-edit]')).toBeVisible();
  await expect(failed.locator('[data-conversation-upload-remove]')).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('stepped-out.png') });
  // Behind it, the line goes on: a new message arrives too.
  await send(page, 'F3 later words');
  await expectTaken(sends, ['F2', 'F3']);
  await failed.locator('[data-conversation-upload-remove]').click();
  await expect(failed).toHaveCount(0);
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
  await page.route('**/api/conversation/conversations/loading', async route => {
    if (slow && route.request().method() === 'GET') await new Promise(done => setTimeout(done, 4_000));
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
  await send(page, 'E1 attached while loading');
  await expectTaken(sends, ['E1']);
});

test('Review and the conversation share one line', async ({ signalServer, newContext }) => {
  const page = await chiefPage(signalServer, await newContext(), 'shared');
  const sends = watchSends(page);
  await slowBytes(page, 4_000);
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
  await expectTaken(sends, ['S1', 'S2']);
  expect(sends.map(send => send.words)).toEqual(['S1 from the conversation with a file [attachment_upload]', 'S2 from Review']);
});

test('a Ticket page behaves the same', async ({ signalServer, newContext }) => {
  const ticketId = await createTicketConversation(signalServer, { conversationId: 'ticket-line', title: 'Ticket line' });
  await post(signalServer, '/api/test/signals/ticket-line/finish');
  const context = await newContext();
  const page = await openPage(context, signalServer, `#/workspace/${ticketId}`, `[data-screen="ticket"][data-ticket-id="${ticketId}"]`);
  page.setDefaultTimeout(WAIT_MS);
  const sends = watchSends(page);
  await openConversationLayer(page);
  await page.locator('[data-conversation-input]').waitFor();
  await slowBytes(page);
  await attach(page, 'ticket.png');
  await send(page, 'T1 with a file');
  await send(page, 'T2 words');
  await page.goto(`${signalServer.base}/#/review`);
  await page.locator('[data-review-chief-composer]').waitFor();
  await page.goto(`${signalServer.base}/#/workspace/${ticketId}`);
  await expectTaken(sends, ['T1', 'T2']);
});
