/**
 * Prove that scrolling past the end of a Review card moves nothing above the card's scroll area.
 *
 * Review's scroll area sits inside the destination pane's fill wrapper. That wrapper once had
 * room to scroll: hidden 1px loading-status spans stood far down the card, outside the scroll
 * area. When the card reached its end, the wheel scrolled the wrapper, and the whole page moved
 * up over a blank pane. Only a real browser lays the page out and scrolls it, so only a real
 * browser can show that no box above the card moves. See the .shell rule in assets/app.css.
 */
import {
  api,
  decide,
  bindConversation,
  connectedMessage,
  expect,
  openReviewPass,
  proposeAsWorker,
  test,
  ticketPrincipal,
  WAIT_MS,
} from './support/fixtures.ts';
import { post } from './support/conversation.ts';

const LONG_PROPOSAL = Array.from(
  { length: 30 },
  (_, index) => `Paragraph ${index + 1} of a long proposal that makes the card taller than the page, with enough words to wrap.`,
).join('\n\n');

for (const desktopWindow of [false, true]) {
  test(`test_review_scroll_past_card_end_moves_nothing_above_it desktop=${desktopWindow}`, async ({ signalServer, newContext }) => {
    const server = signalServer;
    const project = await api.post(server, '/api/projects', { name: 'Scroll proof' });
    const ticket = await api.post(server, '/api/tickets', {
      title: 'Card A',
      worker_type: 'coding',
      brief: 'Approved task.',
      project_id: String(project.id),
      manager: { kind: 'chief', id: 'chief' },
    });
    const id = String(ticket.id);
    await decide(server, id, `approve-brief-${id}`, {
      decision: 'approve', field: 'brief',
      next_ceiling: 'needs_what_changes',
      next_holder: { kind: 'owner', id: 'owner' },
    });
    await proposeAsWorker(server, id, LONG_PROPOSAL);
    // A card with a message as well as a proposal: the case that left the page blank below.
    await post(server, '/api/test/signals/sig-a/start');
    await post(server, '/api/test/signals/sig-a/finish');
    await bindConversation(server, 'ticket', id, 'sig-a');
    await connectedMessage(server, 'sig-a', ticketPrincipal(id), 'Done. The plan waits for your approval.');

    const context = await newContext();
    if (desktopWindow) {
      // What the desktop app's preload does on macOS (desktop/src/preload.ts).
      await context.addInitScript(() => {
        const mark = () => document.documentElement.toggleAttribute('data-desktop-window', true);
        if (document.documentElement) mark();
        else document.addEventListener('readystatechange', mark, { once: true });
      });
    }
    const page = await openReviewPass(context, server, '[data-review-ticket-card]');
    page.setDefaultTimeout(WAIT_MS);
    await page.setViewportSize({ width: 1512, height: 949 });
    const scroller = page.locator('[data-deck-scroll]');
    await expect(scroller).toBeVisible();

    // Watch the page take each wheel, and every box that scrolls until its scroll has ended.
    await page.evaluate(() => {
      const state = window as unknown as { __wheels: number; __scrolling: Set<EventTarget> };
      state.__wheels = 0;
      state.__scrolling = new Set();
      addEventListener('wheel', () => { state.__wheels += 1; }, { capture: true, passive: true });
      document.addEventListener('scroll', (event) => state.__scrolling.add(event.target!), { capture: true, passive: true });
      document.addEventListener('scrollend', (event) => state.__scrolling.delete(event.target!), { capture: true });
    });
    // Wheel well past the end of the card, over the card, one wheel after the page took the last.
    const box = (await scroller.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let step = 1; step <= 20; step += 1) {
      await page.mouse.wheel(0, 400);
      await page.waitForFunction((step) => (window as unknown as { __wheels: number }).__wheels >= step, step);
    }
    // The card reaches its end, and every scroll the wheels started has ended.
    await expect.poll(() => scroller.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThanOrEqual(1);
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    await page.waitForFunction(() => (window as unknown as { __scrolling: Set<EventTarget> }).__scrolling.size === 0);

    const result = await scroller.evaluate((node) => {
      const moved: string[] = [];
      for (let box = node.parentElement; box; box = box.parentElement) {
        if (box.scrollTop !== 0 || box.scrollLeft !== 0) {
          moved.push(`${box.tagName}.${String(box.className).slice(0, 80)} top=${box.scrollTop} left=${box.scrollLeft}`);
        }
      }
      const root = document.scrollingElement;
      if (root && (root.scrollTop !== 0 || root.scrollLeft !== 0)) moved.push(`document top=${root.scrollTop}`);
      return { moved, own: node.scrollTop, end: node.scrollHeight - node.clientHeight };
    });
    // The wheel reached the card's own end, so it had the chance to spill over.
    expect(result.end).toBeGreaterThan(0);
    expect(result.own).toBeGreaterThanOrEqual(result.end - 1);
    expect(result.moved, 'no box above the card scroll area has a scroll position').toEqual([]);
  });
}
