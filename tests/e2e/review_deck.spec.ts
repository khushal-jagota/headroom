/**
 * Prove the review page's deck move keeps the leaving card exactly where it was.
 *
 * The first version of this design copied the card, lost its padding and height, and made
 * every move jump up before it slid across. Layout does not exist outside a real browser,
 * so only a real browser can show that the leaving card keeps its position and size and
 * that nothing moves vertically. The test reads the page on every frame of a move.
 */
import {
  api,
  decide,
  bindConversation,
  connectedMessage,
  expect,
  openReviewPass,
  proposeAsWorker,
  settleAnimations,
  test,
  ticketPrincipal,
  WAIT_MS,
  type ServerHandle,
} from './support/fixtures.ts';
import { post } from './support/conversation.ts';

const LONG_PROPOSAL = Array.from(
  { length: 40 },
  (_, index) => `Paragraph ${index + 1} of a long proposal that makes the card taller than the page.`,
).join('\n\n');

async function waitingTicket(server: ServerHandle, projectId: string, title: string, body: string): Promise<string> {
  const ticket = await api.post(server, '/api/tickets', {
    title,
    worker_type: 'coding',
    brief: 'Approved task.',
    project_id: projectId,
    manager: { kind: 'chief', id: 'chief' },
  });
  const id = String(ticket.id);
  await decide(server, id, `approve-brief-${id}`, {
    decision: 'approve', field: 'brief',
    next_ceiling: 'needs_what_changes',
    next_holder: { kind: 'owner', id: 'owner' },
  });
  await proposeAsWorker(server, id, body);
  return id;
}

interface Frame {
  leaving: { left: number; top: number; width: number; height: number; opacity: number; titleTop: number; titleLeft: number } | null;
  arriving: { left: number; top: number; opacity: number } | null;
}

test('test_deck_move_keeps_the_leaving_card_where_it_was', async ({ railServer, newContext }) => {
  const server = railServer;
  const project = await api.post(server, '/api/projects', { name: 'Deck proof' });
  // All three cards are tall, so the first can scroll in any queue order.
  await waitingTicket(server, String(project.id), 'Card A', LONG_PROPOSAL);
  await waitingTicket(server, String(project.id), 'Card B', LONG_PROPOSAL);
  await waitingTicket(server, String(project.id), 'Card C', LONG_PROPOSAL);
  const queue = await api.get(server, '/api/review/queue');
  const [, next, slow] = queue.entries as { id: string; title: string }[];
  const context = await newContext();
  const workspace = (id: string) => (url: URL) => url.searchParams.get('key') === `/api/tickets/${id}/workspace`;
  let nextReads = 0;
  context.on('request', request => {
    if (workspace(next.id)(new URL(request.url()))) nextReads++;
  });
  const prepared = context.waitForEvent('requestfinished', request => workspace(next.id)(new URL(request.url())));
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await context.route(workspace(slow.id), async route => {
    await gate;
    await route.continue();
  });
  const page = await openReviewPass(context, server, '[data-review-ticket-card] [data-accept]');
  await prepared;
  page.setDefaultTimeout(WAIT_MS);
  await page.setViewportSize({ width: 1280, height: 720 });
  const scroller = page.locator('[data-deck-scroll]');
  const first = page.locator('[data-deck-item]:not([data-deck-leaving])');
  const title = first.locator('.review-ticket-title');
  await expect(title).toContainText(/Card [ABC]/);

  // The page enters with a short slide. Where a card stands is only fixed once that has ended.
  await page.evaluate(async () => {
    await document.fonts.ready;
    const running = document.getAnimations().filter((animation) => Number.isFinite(animation.effect?.getComputedTiming().endTime));
    await Promise.all(running.map((animation) => animation.finished.catch(() => undefined)));
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
  // Where a card stands when it is at the top of the scroll area.
  const resting = await first.evaluate((node) => {
    const box = node.getBoundingClientRect();
    return { left: box.left, top: box.top };
  });
  // Scroll the first card, so that going back to the top is a move the test can see.
  await scroller.evaluate((node) => node.scrollTo(0, 200));
  expect(await scroller.evaluate((node) => node.scrollTop)).toBeGreaterThan(100);
  const before = await first.evaluate((node) => {
    const box = node.getBoundingClientRect();
    const title = node.querySelector('.review-ticket-title')!.getBoundingClientRect();
    return { left: box.left, top: box.top, width: box.width, height: box.height, titleTop: title.top, titleLeft: title.left };
  });

  // Record every frame of the move, starting before the key is pressed, until the test stops it.
  await page.evaluate(() => {
    const frames: Frame[] = [];
    const state = window as unknown as { __deckFrames: Frame[]; __deckStop: boolean };
    state.__deckFrames = frames;
    state.__deckStop = false;
    const read = (node: Element) => {
      const box = node.getBoundingClientRect();
      // The card's own title: its place inside the leaving item must not change either.
      const title = node.querySelector('.review-ticket-title')?.getBoundingClientRect();
      return {
        left: box.left, top: box.top, width: box.width, height: box.height,
        // A hidden item can still have full opacity and a bounding box.
        opacity: title?.height && getComputedStyle(node).visibility === 'visible' ? Number(getComputedStyle(node).opacity) : 0,
        titleTop: title?.top ?? 0, titleLeft: title?.left ?? 0,
      };
    };
    const tick = () => {
      const leaving = document.querySelector('[data-deck-item][data-deck-leaving]');
      const arriving = document.querySelector('[data-deck-item]:not([data-deck-leaving])');
      frames.push({ leaving: leaving ? read(leaving) : null, arriving: arriving ? read(arriving) : null });
      if (!state.__deckStop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.keyboard.press('s');
  await expect(title).toHaveText(next.title);
  await expect(first.locator('[data-accept]')).toBeVisible();
  // The move has ended once the leaving card is gone and the arrival has finished.
  await expect(page.locator('[data-deck-item][data-deck-leaving]')).toHaveCount(0);
  await settleAnimations(page);
  const recorded = await page.evaluate(() => {
    const state = window as unknown as { __deckFrames: Frame[]; __deckStop: boolean };
    state.__deckStop = true;
    return state.__deckFrames;
  });
  // The move starts at the first frame that has a card leaving. Frames before the key press are not part of it.
  const frames = recorded.slice(Math.max(0, recorded.findIndex((frame) => frame.leaving)));

  const leaving = frames.filter((frame) => frame.leaving).map((frame) => frame.leaving!);
  expect(leaving.length, 'the card leaves over several frames').toBeGreaterThan(3);
  for (const frame of leaving) {
    // Same size and same height from the screen's top: nothing moves vertically.
    expect(frame.width).toBeCloseTo(before.width, 1);
    expect(frame.height).toBeCloseTo(before.height, 1);
    expect(frame.top).toBeCloseTo(before.top, 1);
    // The title inside it stands at the same height, and moves with the card across.
    expect(frame.titleTop).toBeCloseTo(before.titleTop, 1);
    expect(frame.titleLeft - frame.left).toBeCloseTo(before.titleLeft - before.left, 1);
    // It only slides left, by at most the item travel (32px).
    expect(frame.left).toBeLessThanOrEqual(before.left + 0.01);
    expect(frame.left).toBeGreaterThanOrEqual(before.left - 32.01);
  }
  // Its first drawn frame is where it stood, before any slide has taken it away.
  expect(Math.abs(leaving[0].left - before.left)).toBeLessThan(4);

  const arriving = frames.filter((frame) => frame.arriving).map((frame) => frame.arriving!);
  for (const frame of arriving) {
    // The next card starts at the top of the scroll area and never moves vertically.
    expect(frame.top).toBeCloseTo(resting.top, 1);
    // It comes from the right, by at most 32px.
    expect(frame.left).toBeGreaterThanOrEqual(resting.left - 0.01);
    expect(frame.left).toBeLessThanOrEqual(resting.left + 32.01);
  }
  expect(await scroller.evaluate((node) => node.scrollTop)).toBe(0);
  // The screen is never blank: something is drawn in every frame of the move.
  for (const frame of frames)
    expect(Math.max(frame.leaving?.opacity ?? 0, frame.arriving?.opacity ?? 0)).toBeGreaterThan(0);
  // Nothing is left behind when the move ends.
  await expect(page.locator('[data-deck-item][data-deck-leaving]')).toHaveCount(0);

  expect(nextReads, 'Skip reuses the prepared proposal').toBe(1);

  // The next body cannot arrive yet. Its own title must remain after the old
  // card leaves, with no way to approve the previous proposal.
  await page.keyboard.press('s');
  await expect(title).toHaveText(slow.title);
  await expect(page.locator('[data-deck-leaving]')).toHaveCount(0);
  await expect(title).toBeVisible();
  await expect(first.locator('[data-accept]')).toHaveCount(0);
  await settleAnimations(page);

  // For a person who prefers reduced motion every change is a fade, and nothing travels.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => {
    const seen = { leaving: [] as number[], arriving: [] as number[], stop: false };
    (window as unknown as { __reducedLefts: typeof seen }).__reducedLefts = seen;
    const tick = () => {
      const leaving = document.querySelector('[data-deck-item][data-deck-leaving]');
      const arriving = document.querySelector('[data-deck-item]:not([data-deck-leaving])');
      if (leaving) seen.leaving.push(Math.round(leaving.getBoundingClientRect().left * 10) / 10);
      // The sampler starts before the keypress. Track the final scene's arrival only.
      if (arriving?.querySelector('[data-review-empty]')) seen.arriving.push(Math.round(arriving.getBoundingClientRect().left * 10) / 10);
      if (!seen.stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  // Remove a pending card. The final screen must arrive before that read resolves.
  try {
    await page.keyboard.press('s');
    await expect(page.locator('[data-review-return]')).toBeVisible();
    await expect(page.locator('[data-deck-item][data-deck-leaving]')).toHaveCount(0);
  } finally {
    release();
  }
  await settleAnimations(page);
  const lefts = await page.evaluate(() => {
    const seen = (window as unknown as { __reducedLefts: { leaving: number[]; arriving: number[]; stop: boolean } }).__reducedLefts;
    seen.stop = true;
    return seen;
  });
  expect(lefts.leaving.length, 'the last card fades out over several frames').toBeGreaterThan(1);
  expect(new Set(lefts.leaving).size).toBe(1);
  expect(lefts.arriving.length, 'the final page fades in over several frames').toBeGreaterThan(1);
  expect(new Set(lefts.arriving).size).toBe(1);
});

test('test_resolved_part_keeps_its_place_while_it_leaves_and_the_gap_closes', async ({ signalServer, newContext }) => {
  // The part of a mixed Ticket that is decided leaves left, in the place it stood. The card
  // below it only moves when the gap closes. Only a real browser lays this out.
  const server = signalServer;
  const project = await api.post(server, '/api/projects', { name: 'Deck part proof' });
  const id = await waitingTicket(server, String(project.id), 'Mixed card', 'A short proposal.');
  await post(server, '/api/test/signals/deck-part/start');
  await bindConversation(server, 'ticket', id, 'deck-part');
  await connectedMessage(server, 'deck-part', ticketPrincipal(id), 'A message that waits for the owner.');

  const page = await openReviewPass(await newContext(), server, '[data-review-item-type="message"]');
  page.setDefaultTimeout(WAIT_MS);
  await page.setViewportSize({ width: 1280, height: 720 });
  const part = page.locator('[data-deck-part]:has([data-review-item-type="message"])');
  await expect(part.locator('[data-review-mark-read]')).toBeEnabled();
  const before = await part.evaluate(async (node, timeout) => {
    const deadline = performance.now() + timeout;
    const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const item = node.closest('[data-deck-item]') ?? node;
    const read = () => {
      const box = node.getBoundingClientRect();
      const card = node.querySelector('.review-message-card')!.getBoundingClientRect();
      const keys = document.querySelector('.review-keys')!.getBoundingClientRect();
      return { left: box.left, top: box.top, height: box.height, cardTop: card.top, cardLeft: card.left, keysTop: keys.top };
    };
    let previous = '';
    let stableFrames = 0;
    while (performance.now() < deadline) {
      // Arrival and viewport layout must finish before this test measures a removal.
      const animations = item.getAnimations({ subtree: true }).filter((animation) =>
        Number.isFinite(animation.effect?.getComputedTiming().endTime) && animation.playState !== 'finished');
      await Promise.all(animations.map((animation) => animation.finished.catch(() => undefined)));
      await frame();
      const measured = read();
      const geometry = JSON.stringify(measured);
      stableFrames = animations.length === 0 && geometry === previous ? stableFrames + 1 : 0;
      previous = geometry;
      if (stableFrames >= 2) return measured;
    }
    throw new Error('The mixed Review card did not settle before the removal baseline.');
  }, WAIT_MS);

  await page.evaluate(() => {
    const frames: unknown[] = [];
    (window as unknown as { __partFrames: unknown[] }).__partFrames = frames;
    const started = performance.now();
    const tick = () => {
      const leaving = document.querySelector('[data-deck-part][data-deck-leaving]:has(.review-message-card)');
      if (leaving) {
        const box = leaving.getBoundingClientRect();
        const card = leaving.querySelector('.review-message-card')!.getBoundingClientRect();
        frames.push({
          left: box.left, top: box.top, height: box.height, cardTop: card.top, cardLeft: card.left,
          opacity: Number(getComputedStyle(leaving).opacity), keysTop: document.querySelector('.review-keys')!.getBoundingClientRect().top,
        });
      }
      if (performance.now() - started < 1200) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await part.locator('[data-review-mark-read]').click();
  await expect(page.locator('[data-deck-part][data-deck-leaving]')).toHaveCount(0);
  // The gap closes after the part has gone. Read the keys line once that has finished.
  await settleAnimations(page);
  const frames = (await page.evaluate(() => (window as unknown as { __partFrames: unknown[] }).__partFrames)) as Array<{
    left: number; top: number; height: number; cardTop: number; cardLeft: number; opacity: number; keysTop: number;
  }>;

  expect(frames.length, 'the part leaves over several frames').toBeGreaterThan(3);
  for (const frame of frames) {
    // The card inside the part stays at its height and only slides left, by at most 32px.
    expect(frame.cardTop).toBeCloseTo(before.cardTop, 1);
    expect(frame.height).toBeCloseTo(before.height, 1);
    expect(frame.left).toBeLessThanOrEqual(before.left + 0.01);
    expect(frame.left).toBeGreaterThanOrEqual(before.left - 32.01);
    // What follows it starts where it was and never goes below that.
    expect(frame.keysTop).toBeLessThanOrEqual(before.keysTop + 0.01);
  }
  // The gap has closed at the end: the keys line sits higher than it did.
  const after = await page.evaluate(() => document.querySelector('.review-keys')!.getBoundingClientRect().top);
  expect(after).toBeLessThan(before.keysTop);
});

// The artifact footer is bottom anchored. A large paste must not lift its decisions while
// the note changes rows. DOM-only tests cannot observe the browser's animated layout.
test('a pasted proposal note keeps the artifact decisions at the bottom', async ({ railServer, newContext }) => {
  const project = await api.post(railServer, '/api/projects', { name: 'Paste proof' });
  const created = await api.post(railServer, '/api/tickets', {
    title: 'Paste proof', worker_type: 'coding', brief: 'Approved task.', project_id: project.id,
    manager: { kind: 'chief', id: 'chief' },
  });
  const ticket = String(created.id);
  await decide(railServer, ticket, `approve-brief-${ticket}`, {
    decision: 'approve', field: 'brief',
    next_ceiling: 'needs_what_changes', next_holder: { kind: 'owner', id: 'owner' },
  });
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const folder = join(railServer.root, 'files', 'tickets', ticket, 'artifacts');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'proof.md'), '# Paste proof');
  await proposeAsWorker(railServer, ticket, `Review [the artifact](/files/tickets/${ticket}/artifacts/proof.md).`);
  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    const context = await newContext({ viewport, permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await openReviewPass(context, railServer, '[data-review-ticket-card]');
    await page.locator('a[href*="proof.md"]').first().click();
    const input = page.locator('[data-artifact-bar] [data-review-revision-input]');
    await input.waitFor();
    // The artifact layer opens with a slide. Its footer stands still only once that has ended.
    await settleAnimations(page);
    await input.click();
    await page.evaluate(async () => navigator.clipboard.writeText(Array.from({ length: 150 }, (_, i) => `Pasted line ${i}: words in the note.`).join('\n')));
    const initial = await page.locator('[data-artifact-bar] [data-accept]').evaluate(el => el.getBoundingClientRect().bottom);
    await page.evaluate(() => {
      const state = window as unknown as { pasteBottoms: number[]; pasteStop: boolean };
      state.pasteBottoms = [];
      state.pasteStop = false;
      const frame = () => {
        state.pasteBottoms.push(document.querySelector('[data-artifact-bar] [data-accept]')!.getBoundingClientRect().bottom);
        if (!state.pasteStop) requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
    await page.keyboard.press('Control+V');
    await expect.poll(async () => (await input.inputValue()).length).toBeGreaterThan(1000);
    // Sample until the note's change of rows has finished.
    await settleAnimations(page);
    const bottoms = await page.evaluate(() => {
      const state = window as unknown as { pasteBottoms: number[]; pasteStop: boolean };
      state.pasteStop = true;
      return state.pasteBottoms;
    });
    expect(bottoms.length).toBeGreaterThan(3);
    expect(Math.max(...bottoms.map(bottom => Math.abs(bottom - initial)))).toBeLessThan(3);
  }
});
