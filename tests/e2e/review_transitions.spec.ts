/**
 * Prove that every move into and out of the Review final page stays smooth.
 *
 * Two faults showed on a single Skip of the last card. The leaving card jumped sideways when
 * the final page changed its parent's box, and the final page printed "Unavailable" for the
 * round trip that the new queue view needed. Layout and a live server are both needed to
 * show either fault, so only a real browser against a real server can prove the repair.
 * Each run reads the page on every frame. It runs with no delay and again with a 400 ms
 * delay on `/api/navigation`, which stretches the pending window.
 */
import {
  api,
  decide,
  bindConversation,
  connectedMessage,
  expect,
  openReviewPass,
  test,
  ticketPrincipal,
  WAIT_MS,
  type ServerHandle,
} from './support/fixtures.ts';
import type { Page } from '@playwright/test';
import { post } from './support/conversation.ts';

interface Frame {
  status: string | null;
  finalHeadingTop: number | null;
  leaving: { left: number; top: number; final: boolean } | null;
}

const FRONT = '[data-deck-item]:not([data-deck-leaving])';
// In the wide layout the front card's line (Skip, Open ticket) stands on the Stage's top line;
// on a phone it stays in the card.
const FRONT_SKIP = `${FRONT} button, [data-stage-top-line] button`;

async function waitingMessages(server: ServerHandle, count: number): Promise<void> {
  const project = await api.post(server, '/api/projects', { name: 'Transitions' });
  for (let index = 1; index <= count; index += 1) {
    const ticket = await api.post(server, '/api/tickets', {
      title: `Ticket ${index}`,
      worker_type: 'coding',
      brief: 'Approved task.',
      project_id: project.id,
      manager: { kind: 'chief', id: 'chief' },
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

/** Run one move and read every frame of it. The leaving card must hold still until it fades. */
async function move(page: Page, label: string, act: () => Promise<void>, settled: string): Promise<void> {
  const stood = await page.locator(FRONT).evaluate((node) => {
    const box = node.getBoundingClientRect();
    return { left: box.left, top: box.top, final: node.querySelector('[data-review-empty]') !== null,
      headingTop: node.querySelector('[data-review-final-status]')?.getBoundingClientRect().top ?? null };
  });
  await page.evaluate(() => {
    const w = window as unknown as { __frames: Frame[]; __stop: boolean };
    w.__frames = [];
    w.__stop = false;
    const tick = () => {
      const node = document.querySelector('[data-deck-item][data-deck-leaving]');
      const box = node?.getBoundingClientRect();
      w.__frames.push({
        status: document.querySelector('[data-review-final-status]')?.textContent?.trim() ?? null,
        finalHeadingTop: document.querySelector('[data-review-final-status]')?.getBoundingClientRect().top ?? null,
        leaving: box && node ? { left: box.left, top: box.top, final: node.querySelector('[data-review-empty]') !== null } : null,
      });
      if (!w.__stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await act();
  await page.locator(settled).first().waitFor();
  await page.waitForTimeout(700);
  const frames = await page.evaluate(() => {
    const w = window as unknown as { __frames: Frame[]; __stop: boolean };
    w.__stop = true;
    return w.__frames;
  });
  expect(frames.length, `${label}: frames were read`).toBeGreaterThan(10);
  for (const frame of frames) expect(frame.status ?? '', `${label}: the final page never says Unavailable while the queue loads`).not.toMatch(/Unavailable/);
  if (stood.final) {
    // Navigation to Chief removes Review itself; only return actions animate the final page out.
    if (!settled.includes('data-review-card')) return;
    expect(stood.headingTop, `${label}: final heading exists before the click`).not.toBeNull();
    const finalFrames = frames.filter((frame) => frame.finalHeadingTop !== null);
    const outgoing = frames.filter((frame) => frame.leaving?.final);
    expect(outgoing.length, `${label}: the final page leaves over several frames`).toBeGreaterThan(3);
    for (const frame of outgoing) expect(frame.finalHeadingTop, `${label}: outgoing heading is sampled`).not.toBeNull();
    for (const frame of finalFrames) {
      expect(Math.abs(frame.finalHeadingTop! - stood.headingTop!), `${label}: the final heading stays at its height`).toBeLessThan(1);
    }
    return;
  }
  const leaving = frames.filter((frame) => frame.leaving).map((frame) => frame.leaving!);
  expect(leaving.length, `${label}: the card leaves over several frames`).toBeGreaterThan(3);
  for (const frame of leaving) {
    // It only slides left, by at most the item travel (32px), and never moves vertically.
    expect(Math.abs(frame.top - stood.top), `${label}: the card stays at its height`).toBeLessThan(1);
    expect(frame.left, `${label}: the card does not jump right`).toBeLessThanOrEqual(stood.left + 1);
    expect(frame.left, `${label}: the card does not jump left`).toBeGreaterThanOrEqual(stood.left - 33);
  }
}

for (const delay of [0, 400]) {
  test(`test_review_moves_stay_smooth_with_${delay}ms_delay`, async ({ signalServer, newContext }) => {
    test.setTimeout(120_000);
    const server = signalServer;
    await waitingMessages(server, 3);
    const context = await newContext();
    if (delay) {
      // Match the desktop preload.
      await context.addInitScript(() => {
        const mark = () => document.documentElement.toggleAttribute('data-desktop-window', true);
        if (document.documentElement) mark();
        else document.addEventListener('readystatechange', mark, { once: true });
      });
      await context.route(/\/api\/navigation/, async (route) => {
        await new Promise((resolve) => setTimeout(resolve, delay));
        await route.continue();
      });
    }
    const page = await openReviewPass(context, server, '[data-review-card][data-review-loaded="true"]');
    page.setDefaultTimeout(WAIT_MS);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(800);
    const button = (name: RegExp) => name.source === '^Skip$'
      ? page.locator('[data-stage-top-line]').getByRole('button', { name: 'Skip', exact: true }).first()
      : page.locator(`${FRONT} button`, { hasText: name }).first();
    const card = '[data-deck-item]:not([data-deck-leaving]) [data-review-card]';
    const final = '[data-review-return]';

    await move(page, 'skip a card that is not last', () => button(/^Skip$/).click(), card);
    await move(page, 'mark read a card that is not last', () => button(/^Mark read$/).click(), card);
    // The last card goes while one skipped card remains: the queue view is replaced.
    await move(page, 'skip the last card', () => button(/^Skip$/).click(), final);
    await expect(page.locator('[data-review-final-status]')).toContainText('2 skipped');
    await move(page, 'review skipped', () => page.locator(final).click(), card);
    await move(page, 'skip then mark read the last card', async () => {
      await button(/^Skip$/).click();
      await page.locator(card).first().waitFor();
      await page.waitForTimeout(700);
      await button(/^Mark read$/).click();
    }, final);
    await move(page, 'review skipped again', () => page.locator(final).click(), card);
    await move(page, 'reply on the last card', async () => {
      await page.locator(`${FRONT} [data-review-reply]`).fill('ok');
      await page.locator(`${FRONT} [data-review-send]`).click();
    }, '[data-review-final-count="0"]');
    await move(page, 'open Chief', () => page.locator('a', { hasText: 'Open Chief' }).click(), '[data-screen]:not([data-screen="review"])');
  });
}

for (const size of [{ name: 'desktop', width: 1440, height: 900 }, { name: 'phone', width: 390, height: 844 }]) {
  test(`test_review_next_card_arrives_at_its_final_size_on_${size.name}`, async ({ signalServer, newContext }) => {
    // Layout and a slow network are both needed: the next card loads its messages after it is
    // drawn, and a card that is shown before they arrive grows or moves while it arrives.
    test.setTimeout(120_000);
    const server = signalServer;
    await waitingMessages(server, 2);
    const context = await newContext();
    await context.route(/\/api\/conversation\//, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 250));
      await route.continue();
    });
    const page = await openReviewPass(context, server, '[data-review-card][data-review-loaded="true"]');
    page.setDefaultTimeout(WAIT_MS);
    await page.setViewportSize({ width: size.width, height: size.height });
    await page.waitForTimeout(800);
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
    await page.waitForTimeout(900);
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
  });
}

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
