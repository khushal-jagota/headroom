/**
 * Prove that a skip survives a reload, sorts out into its own pass, and reaches every device.
 *
 * The server keeps the skips and marks each card skipped or new in its Review queue. Only a real browser (its reload and
 * its live revision check) against a real server (its skip list and queue read) shows them together.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { api, decide, bindConversation, captureSuccess, connectedMessage, expect, openReviewPass, settleAnimations, startReviewNew, test, ticketPrincipal, WAIT_MS, type ServerHandle } from './support/fixtures.ts';
import { post } from './support/conversation.ts';

const FRONT = '[data-deck-item]:not([data-deck-leaving])';
const CARD = `${FRONT} [data-review-ticket-card]`;
// The front card's line, its actions included, stands on the Stage's top line in the wide layout.
const TOP_LINE = '[data-stage-top-line]';
const SHOTS = process.env.REVIEW_SKIPPED_SHOTS;

/** The opacity of the final page's blue in the seams, or null when it is not drawn. */
function finalBlue(page: Page): Promise<number | null> {
  return page.evaluate(() => {
    const sheet = document.querySelector('[data-seams-layer="final"] .stage-seam-sheet');
    return sheet ? Number(getComputedStyle(sheet).opacity) : null;
  });
}

async function waitingMessages(server: ServerHandle, count: number): Promise<string[]> {
  const project = await api.post(server, '/api/projects', { name: 'Skipped' });
  const principals: string[] = [];
  for (let index = 1; index <= count; index += 1) {
    const ticket = await api.post(server, '/api/tickets', {
      title: `Ticket ${index}`, worker_type: 'coding', brief: 'Approved task.', project_id: project.id,
      manager: { kind: 'chief', id: 'chief' },
    });
    const conversation = `skipped-${index}`;
    await decide(server, String(ticket.id), `approve-brief-${ticket.id}`, { decision: 'approve', field: 'brief', next_ceiling: 'needs_what_changes', next_holder: { kind: 'owner', id: 'owner' } });
    await post(server, `/api/test/signals/${conversation}/start`);
    await post(server, `/api/test/signals/${conversation}/finish`);
    await bindConversation(server, 'ticket', String(ticket.id), conversation);
    await connectedMessage(server, conversation, ticketPrincipal(String(ticket.id)), `Question ${index}?`);
    principals.push(String(ticket.id));
  }
  return principals;
}

test('test_a_skip_survives_a_reload_and_is_reviewed_on_purpose', async ({ signalServer, newContext }) => {
  const server = signalServer;
  const tickets = await waitingMessages(server, 3);
  const context = await newContext();
  const page = await openReviewPass(context, server, '[data-review-card][data-review-loaded="true"]');
  page.setDefaultTimeout(WAIT_MS);
  await page.setViewportSize({ width: 1280, height: 800 });
  const title = () => page.locator(`${CARD} .review-ticket-title`).first();
  const shot = async (name: string) => { if (SHOTS) await page.waitForTimeout(1200); if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
  const skip = async () => { const was = await title().textContent(); await page.keyboard.press('s'); await expect(title()).not.toHaveText(was ?? ''); };

  const text = async () => ((await title().textContent()) ?? '').trim();
  const first = await text();
  await expect(page.locator('[data-review-pass]')).toHaveCount(0);
  await skip();
  const second = await text();
  expect(second).not.toBe(first);
  await expect(page.locator(TOP_LINE).getByRole('button', { name: 'Review skipped (1)', exact: true })).toBeVisible();
  await captureSuccess(page, 'review-skipped-stage-top-line.png');
  await shot('1-skipped-one-band-button');

  // Reload: the skipped Ticket stays out of the main pass.
  await page.reload();
  await expect(page.locator('[data-review-final-status]')).toContainText('2 new, 1 skipped');
  await startReviewNew(page);
  await expect(title()).toHaveText(second);
  await skip();
  const third = await text();
  expect([first, second]).not.toContain(third);
  await page.keyboard.press('s');
  await expect(page.locator('[data-review-return="skipped"]')).toBeVisible();
  await expect(page.locator('[data-review-final-status]')).toContainText('3 skipped');
  await expect(page.locator('[data-review-return="new"]')).toHaveCount(0);
  // Only skipped cards: the final page's blue is dimmed (--seam-final-idle).
  await expect.poll(() => finalBlue(page)).toBeCloseTo(0.45, 2);
  await shot('2-final-only-skipped');

  // The skipped pass holds the three, and "Review new" is not offered while nothing is new.
  await page.reload();
  await expect(page.locator('[data-review-return="skipped"]')).toBeVisible();
  await page.locator('[data-review-return="skipped"]').click();
  await expect(title()).toBeVisible();
  await expect(page.locator('[data-review-pass]')).toHaveCount(0);
  await shot('3-skipped-pass');

  // A new message on a skipped Ticket makes it new again, and the other skips stay.
  const changed = Number(first.replace('Ticket ', ''));
  await connectedMessage(server, `skipped-${changed}`, ticketPrincipal(tickets[changed - 1]), 'A second question?');
  await page.goto(`${server.base}/#/review`);
  await page.reload();
  await startReviewNew(page);
  await expect(title()).toHaveText(first);
  await expect(page.locator(`${TOP_LINE} [data-review-pass]`).first()).toHaveText('Review skipped (2)');
  await shot('4-changed-item-is-new-again');

  // The skipped pass offers the way back to the new card, and ends on a page with both buttons.
  await page.locator(`${TOP_LINE} [data-review-pass]`).first().click();
  await expect(page.locator(`${TOP_LINE} [data-review-pass]`).first()).toHaveText('Review new');
  await expect(title()).not.toHaveText(first);
  await shot('5-skipped-pass-band-button');
  await page.keyboard.press('s');
  await expect(title()).not.toHaveText(first);
  await page.keyboard.press('s');
  await expect(page.locator('[data-review-final-status]')).toContainText('1 new, 2 skipped');
  await expect(page.locator('[data-review-return="new"]')).toHaveText('Review new');
  await expect(page.locator('[data-review-return="skipped"]')).toHaveText('Review skipped');
  // A new card waits: the blue is stronger (--seam-final-new).
  await expect.poll(() => finalBlue(page)).toBeCloseTo(0.75, 2);
  await shot('6-final-both-buttons');
  await page.locator('[data-review-return="new"]').click();
  await expect(title()).toHaveText(first);

  // A second tab skips the card this tab is showing. The skip also reaches this tab through the
  // shared storage, unlike another device. This tab keeps the card on screen, and its count follows.
  const other = await context.newPage();
  await other.goto(`${server.base}/#/review`);
  await startReviewNew(other);
  await other.locator('[data-review-card][data-review-loaded="true"]').first().waitFor();
  // The card has arrived once its entry has finished, and only then takes the key.
  await settleAnimations(other);
  await other.keyboard.press('s');
  await expect(other.locator('[data-review-final-status]')).toContainText('3 skipped');
  await expect(page.locator(`${TOP_LINE} [data-review-pass]`).first()).toHaveText('Review skipped (3)');
  await expect(title()).toHaveText(first);
  await shot('7-other-tab-skip-keeps-card');
});

test('test_a_skip_on_one_device_reaches_another_and_a_new_message_returns_the_card_on_both', async ({ signalServer, newContext }) => {
  // Two browser contexts share no storage, like two devices. The skip reaches the second one only
  // through the server's list and the live revision check, which no unit test runs.
  const server = signalServer;
  const tickets = await waitingMessages(server, 2);
  const open = async () => {
    const page = await openReviewPass(await newContext(), server, '[data-review-card][data-review-loaded="true"]');
    page.setDefaultTimeout(WAIT_MS);
    return page;
  };
  const phone = await open(), desk = await open();
  const title = (page: typeof phone) => page.locator(`${CARD} .review-ticket-title`).first();
  const band = (page: typeof phone) => page.locator(`${TOP_LINE} [data-review-pass]`);
  const first = ((await title(phone).textContent()) ?? '').trim();
  await expect(title(desk)).toHaveText(first);
  await phone.locator(TOP_LINE).getByRole('button', { name: 'Skip', exact: true }).click();
  await expect(title(phone)).not.toHaveText(first);
  // The other device keeps the card it shows, and its count follows without a reload.
  await expect(band(desk).first()).toHaveText('Review skipped (1)');
  await desk.reload();
  await startReviewNew(desk);
  await expect(title(desk)).not.toHaveText(first);
  await expect(band(desk).first()).toHaveText('Review skipped (1)');

  // A new message on the skipped Ticket returns it on both devices.
  const changed = Number(first.replace('Ticket ', ''));
  await connectedMessage(server, `skipped-${changed}`, ticketPrincipal(tickets[changed - 1]), 'Another question?');
  for (const page of [phone, desk]) {
    await page.reload();
    await startReviewNew(page);
    await expect(title(page)).toHaveText(first);
    await expect(band(page)).toHaveCount(0);
  }
});

/** The newest message to the owner in a ticket's conversation, as a queue read gives it. */
function latestSequence(queue: { entries?: { kind: string; messages?: { conversation_id: string; latest_sequence: number | null }[] }[] }, conversation: string): number {
  for (const entry of queue.entries ?? [])
    for (const message of entry.messages ?? []) if (message.conversation_id === conversation) return message.latest_sequence ?? 0;
  return 0;
}

/** A message arrives while the card stays on screen, and the page's queue read holds it. */
async function arrivesWhileOpen(page: Page, server: ServerHandle, conversation: string, ticket: string, text: string): Promise<void> {
  const before = latestSequence(await api.get(server, '/api/review/queue'), conversation);
  // Watch the queue bodies the page itself receives. It reads the queue through
  // `/api/resource-body?key=/api/review/queue`, which wraps it in `body`.
  await page.evaluate(() => {
    const state = window as unknown as { __queueBodies?: unknown[] };
    if (state.__queueBodies) return;
    const bodies: unknown[] = [];
    state.__queueBodies = bodies;
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const response = await original(input, init);
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      const queueRead = url.pathname === '/api/review/queue' || (url.pathname === '/api/resource-body' && url.searchParams.get('key') === '/api/review/queue');
      if (queueRead && response.ok) void response.clone().json().then((json) => bodies.push(json.body ?? json), () => undefined);
      return response;
    };
  });
  await connectedMessage(server, conversation, ticketPrincipal(ticket), text);
  await expect.poll(async () => Math.max(0, ...(await page.evaluate(() => (window as unknown as { __queueBodies: unknown[] }).__queueBodies))
    .map((body) => latestSequence(body as Parameters<typeof latestSequence>[0], conversation))), { timeout: WAIT_MS }).toBeGreaterThan(before);
  // The page has the body. Let its query take it (the query library notifies on the next task) and draw.
  await page.evaluate(() => new Promise((done) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(done)), 0)));
}

test('test_review_actions_cover_only_the_messages_the_card_showed', async ({ signalServer, newContext }) => {
  // The card reads its messages once. The queue, the bar under a file and Skip see a newer message
  // that arrives meanwhile. Only a real browser on a real server runs the card, the file bar and the
  // live queue read together.
  const server = signalServer;
  const [ticket] = await waitingMessages(server, 1);
  const conversation = 'skipped-1';
  const folder = join(server.root, 'files', 'tickets', ticket, 'artifacts');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'unseen.md'), '# Unseen proof');
  await connectedMessage(server, conversation, ticketPrincipal(ticket), `Read [the file](/files/tickets/${ticket}/artifacts/unseen.md).`);
  const page = await openReviewPass(await newContext(), server, '[data-review-card][data-review-loaded="true"]');
  page.setDefaultTimeout(WAIT_MS);
  const final = page.locator('[data-review-final-status]');

  // Mark read under the file covers the shown messages, and the unseen one stays new.
  await arrivesWhileOpen(page, server, conversation, ticket, 'Unseen question one?');
  await expect(page.locator(FRONT).getByText('Unseen question one?')).toHaveCount(0);
  await page.locator('a[href*="unseen.md"]').first().click();
  await page.locator('[data-artifact-bar] [data-review-mark-read]').click();
  await expect(final).toHaveText('1 new. Ready to review.');

  // The next pass shows it. Skip covers what the card shows, and a newer message stays new.
  await startReviewNew(page);
  await expect(page.locator(FRONT).getByText('Unseen question one?')).toBeVisible();
  await arrivesWhileOpen(page, server, conversation, ticket, 'Unseen question two?');
  await page.locator(TOP_LINE).getByRole('button', { name: 'Skip', exact: true }).click();
  await expect(final).toHaveText('1 new. Ready to review.');

  // Skip under a file skips what the card showed, though closing the file makes the card read again.
  const skipUnderFile = async () => {
    await page.locator('a[href*="unseen.md"]').last().click();
    await expect(page.locator('[data-artifact-bar] [data-review-mark-read]')).toBeVisible();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('s');
  };
  await connectedMessage(server, conversation, ticketPrincipal(ticket), `Read [the file](/files/tickets/${ticket}/artifacts/unseen.md) again.`);
  await startReviewNew(page);
  await expect(page.locator(FRONT).getByText('Unseen question two?')).toBeVisible();
  await skipUnderFile();
  await expect(final).toHaveText('1 skipped. Nothing new.');
  // And it leaves a message that arrived while the card was open new.
  await page.locator(`${FRONT} [data-review-return="skipped"]`).click();
  await expect(page.locator(FRONT).getByText('Unseen question two?')).toBeVisible();
  await arrivesWhileOpen(page, server, conversation, ticket, 'Unseen question three?');
  await skipUnderFile();
  await expect(final).toHaveText('1 new. Ready to review.');
});
