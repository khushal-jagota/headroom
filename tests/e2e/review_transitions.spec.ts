import {
  api,
  decide,
  bindConversation,
  connectedMessage,
  expect,
  openReviewPass,
  settleAnimations,
  test,
  ticketPrincipal,
  WAIT_MS,
  type ServerHandle,
} from './support/fixtures.ts';
import { post } from './support/conversation.ts';

const FRONT = '[data-deck-item]:not([data-deck-leaving])';
// In the wide layout the front card's line (Skip, Open ticket) stands on the Stage's top line;
// on a phone it stays in the card.
const FRONT_SKIP = `${FRONT} button, [data-stage-top-line] button`;

async function waitingMessages(server: ServerHandle, count: number, managerTitle?: string): Promise<void> {
  const project = await api.post(server, '/api/projects', { name: 'Transitions' });
  const manager = managerTitle
    ? { kind: 'manager', id: String((await api.post(server, '/api/managers', { title: managerTitle, project_id: project.id })).id) }
    : { kind: 'chief', id: 'chief' };
  for (let index = 1; index <= count; index += 1) {
    const ticket = await api.post(server, '/api/tickets', {
      title: `Ticket ${index}`,
      worker_type: 'coding',
      brief: 'Approved task.',
      project_id: project.id,
      manager,
    });
    const conversation = `transition-${index}`;
    await decide(server, String(ticket.id), `approve-brief-${ticket.id}`, {
      decision: 'approve', field: 'brief',
      next_ceiling: 'needs_what_changes',
      next_holder: { kind: 'owner', id: 'owner' },
    });
    await post(server, `/api/test/signals/${conversation}/start`);
    await post(server, `/api/test/signals/${conversation}/finish`);
    await bindConversation(server, 'ticket', String(ticket.id), conversation);
    await connectedMessage(server, conversation, ticketPrincipal(String(ticket.id)), `Question ${index}?`);
  }
}

test('test_review_next_card_arrives_at_its_final_size_on_phone', async ({ signalServer, newContext }) => {
  // A prepared message card must keep its height and controls through the phone
  // transition even when a fresh conversation read would take longer than the slide.
  // Its top line must then still show the card's Manager in full beside the card's actions.
  test.setTimeout(120_000);
  const server = signalServer;
  await waitingMessages(server, 2, 'Harbour Planning');
  const context = await newContext();
  await context.route(/\/api\/conversation\//, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 250));
    await route.continue();
  });
  const page = await openReviewPass(context, server, '[data-review-card][data-review-loaded="true"]');
  page.setDefaultTimeout(WAIT_MS);
  await page.setViewportSize({ width: 390, height: 844 });
  // The phone layout takes its place once the moves the resize started have ended.
  await settleAnimations(page);
  await page.evaluate(() => {
    const w = window as unknown as { __arrive: Array<{ shown: boolean; height: number; top: number; bar: number | null }>; __stop: boolean };
    w.__arrive = [];
    w.__stop = false;
    const tick = () => {
      const node = document.querySelector('[data-deck-item]:not([data-deck-leaving])');
      if (node) {
        const style = getComputedStyle(node);
        const box = node.getBoundingClientRect();
        w.__arrive.push({
          shown: style.visibility !== 'hidden' && Number(style.opacity) > 0,
          height: box.height,
          top: box.top,
          bar: (node.querySelector('[data-review-top-decisions]') ?? document.querySelector('[data-stage-top-line] [data-review-top-decisions]'))?.getBoundingClientRect().top ?? null,
        });
      }
      if (!w.__stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.locator(FRONT_SKIP, { hasText: /^Skip$/ }).first().click();
  await page.locator('[data-deck-item]:not([data-deck-leaving]) [data-review-card][data-review-loaded="true"]').waitFor();
  // The last frame is the card's settled place once the leaving card is gone and the arrival has ended.
  await expect(page.locator('[data-deck-item][data-deck-leaving]')).toHaveCount(0);
  await settleAnimations(page);
  const frames = await page.evaluate(() => {
    const w = window as unknown as { __arrive: Array<{ shown: boolean; height: number; top: number; bar: number | null }>; __stop: boolean };
    w.__stop = true;
    return w.__arrive;
  });
  const settled = frames.at(-1)!;
  const seen = frames.filter((frame) => frame.shown);
  expect(seen.length, 'the card is shown over several frames').toBeGreaterThan(5);
  for (const frame of seen) {
    expect(frame.height, 'the card is shown only at the height it keeps').toBeCloseTo(settled.height, 0);
    expect(frame.top, 'the card is shown only at the top it keeps').toBeCloseTo(settled.top, 0);
    expect(frame.bar, 'the top bar is shown only where it stays').toBe(settled.bar);
  }
  // A 16-character Manager keeps its full name at 390 px, beside "Skipped 1", "Open" and "Skip".
  const place = page.locator(`${FRONT} [data-page-facts]`);
  await expect(page.locator(`${FRONT} [data-review-pass]`)).toHaveText('Skipped 1');
  await expect(place).toHaveText('Harbour Planning');
  expect(await place.evaluate((node) => node.scrollWidth <= node.clientWidth), 'the Manager is not cut short').toBe(true);
});

test('test_review_final_page_still_says_unavailable_when_the_queue_cannot_load', async ({ signalServer, newContext }) => {
  // The pending state must not hide a real failure: with every queue read refused, the page tells the truth.
  const server = signalServer;
  await waitingMessages(server, 1);
  const context = await newContext();
  const page = await openReviewPass(context, server, '[data-review-card][data-review-loaded="true"]');
  page.setDefaultTimeout(WAIT_MS);
  await page.waitForTimeout(800);
  // Review reads one server queue. Refuse every later read of it, direct or versioned.
  await context.route(/\/api\/review\/queue|\/api\/resource-body\?key=%2Fapi%2Freview%2Fqueue/, (route) => route.abort());
  await page.locator('[data-stage-top-line] button', { hasText: /^Skip$/ }).first().click();
  await expect(page.locator('[data-review-final-status]')).toContainText('Unavailable', { timeout: 30_000 });
});
