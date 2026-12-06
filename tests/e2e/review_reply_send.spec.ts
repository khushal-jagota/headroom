/**
 * Prove that a reply sent from a Review message card shows one steady result.
 *
 * A reply used to draw a second copy of itself with "Sending…" and "Sent" under the message,
 * and the page that follows the last card said "1 thing awaits review." for a moment before it
 * said "All clear. Nothing to review.", drawn twice and fading over each other. The copy under
 * the message is a matter of what the live card holds, and the stale count and the double
 * drawing are a matter of the real queue count, layout and animation timing, so only a real
 * browser on a real server can show them. The test reads the page on every frame.
 * A key pressed straight after the send used to make a new draft that held the card in place
 * until it was deleted. The box now holds the sent words, greyed and closed, until the send answers.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  api,
  decide,
  bindConversation,
  connectedMessage,
  expect,
  openPage,
  openReviewPass,
  test,
  WAIT_MS,
  ticketPrincipal,
  type ServerHandle,
} from './support/fixtures.ts';
import { post } from './support/conversation.ts';

async function ticketMessage(server: ServerHandle, finishTurn = true, artifact = false, conversation = 'reply-proof'): Promise<string> {
  const project = await api.post(server, '/api/projects', { name: `Reply proof ${conversation}` });
  const ticket = await api.post(server, '/api/tickets', {
    title: 'Reply proof ticket', worker_type: 'coding', brief: 'Agreed brief.',
    project_id: project.id, manager: { kind: 'chief', id: 'chief' },
  });
  await decide(server, String(ticket.id), `approve-brief-${ticket.id}`, {
    decision: 'approve', field: 'brief',
    next_ceiling: 'needs_what_changes', next_holder: { kind: 'owner', id: 'owner' },
  });
  await post(server, `/api/test/signals/${conversation}/start`);
  if (finishTurn) await post(server, `/api/test/signals/${conversation}/finish`);
  await bindConversation(server, 'ticket', String(ticket.id), conversation);
  if (artifact) {
    const folder = join(server.root, 'files', 'tickets', String(ticket.id), 'artifacts');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'reply.md'), '# Reply artifact');
  }
  const message = artifact ? `Read [the artifact](/files/tickets/${ticket.id}/artifacts/reply.md).` : 'Which database should the migration use?';
  await connectedMessage(server, conversation, ticketPrincipal(String(ticket.id)), message);
  return String(ticket.id);
}

/** Every frame, from the page's start: what the card and the page after it hold. */
const WATCH = () => {
  const seen = { outgoing: 0, resultIcons: 0, finalTexts: new Set<string>(), finals: new Set<Element>(), busy: false };
  (window as unknown as { __seen: typeof seen }).__seen = seen;
  const tick = () => {
    if (document.querySelector('[data-review-outgoing]')) seen.outgoing += 1;
    if (document.querySelector('[data-review-send].sent, [data-review-send].failed, [data-review-send].unsure')) seen.resultIcons += 1;
    if (document.querySelector('[data-review-send][aria-busy="true"]')) seen.busy = true;
    for (const final of document.querySelectorAll('[data-screen="review"] [data-review-final-status]')) {
      seen.finalTexts.add(final.textContent ?? '');
      seen.finals.add(final.closest('[data-deck-item]')!);
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};

test('test_review_reply_keeps_one_steady_result_while_a_slow_send_arrives', async ({ signalServer, newContext }) => {
  const server = signalServer;
  await ticketMessage(server);
  const context = await newContext();
  await context.addInitScript(WATCH);
  await context.route(/\/conversation\/send$/, async (route) => {
    await new Promise((done) => setTimeout(done, 1200));
    await route.continue();
  });
  const page = await openReviewPass(context, server, '[data-review-card][data-review-loaded="true"]');
  page.setDefaultTimeout(WAIT_MS);
  await page.evaluate(() => {
    const seen = (window as unknown as { __seen: { finalTexts: Set<string>; finals: Set<Element> } }).__seen;
    seen.finalTexts.clear();
    seen.finals.clear();
  });
  await page.locator('[data-review-reply]').fill('Use Postgres, please.');
  // Enter sends with the cursor still in the box, and a key follows at once, as by accident.
  // The words stay greyed in a box that cannot take the key, so no new draft holds the card.
  await page.locator('[data-review-reply]').press('Enter');
  await page.keyboard.type('x');
  await expect(page.locator('[data-review-reply]')).toHaveValue('Use Postgres, please.');
  await expect(page.locator('[data-review-reply]')).toBeDisabled();
  await expect(page.locator('[data-review-send]')).toHaveAttribute('aria-busy', 'true');
  await expect(page.locator('[data-review-send] path')).toHaveAttribute('d', 'M12 19V5M5 12l7-7 7 7');
  await expect(page.locator('[data-review-send] .working-spinner')).toHaveCount(0);
  await expect(page.locator('[data-review-final-status]')).toHaveText('All clear. Nothing to review.');
  // The send answers at acceptance. The card leaves only once the conversation recorded the reply.
  // A text-only prompt is stored as `text`; one with several pieces as `content`.
  const events: { kind: string; payload: { text?: string; content?: { text?: string }[] } }[] =
    (await api.get(server, '/api/conversation/conversations/reply-proof/events')).events;
  expect(events.filter((event) => event.kind === 'prompt'
    && (event.payload.text === 'Use Postgres, please.'
      || (event.payload.content ?? []).some((piece) => piece.text === 'Use Postgres, please.')))).toHaveLength(1);
  await page.waitForTimeout(600);
  const seen = await page.evaluate(() => {
    const value = (window as unknown as { __seen: { outgoing: number; finalTexts: Set<string>; finals: Set<Element>; busy: boolean } }).__seen;
    return { outgoing: value.outgoing, finalTexts: [...value.finalTexts], finals: value.finals.size, busy: value.busy };
  });
  expect(seen.busy, 'the send button retained its busy semantics while the answer was on its way').toBe(true);
  expect(seen.outgoing, 'no second copy of the reply was drawn on any frame').toBe(0);
  expect(seen.finalTexts, 'the page after the card never said that something waits').toEqual(['All clear. Nothing to review.']);
  expect(seen.finals, 'the page after the card was drawn once').toBe(1);
});

test('test_review_reply_to_a_busy_agent_steers_and_leaves_its_card_before_the_turn_ends', async ({ signalServer, newContext }) => {
  const server = signalServer;
  await ticketMessage(server, false);
  const context = await newContext();
  const modes: string[] = [];
  await context.route(/\/conversation\/send$/, async (route) => {
    modes.push(route.request().postDataJSON().mode);
    await route.continue();
  });
  const page = await openReviewPass(context, server, '[data-review-card][data-review-loaded="true"]');
  page.setDefaultTimeout(WAIT_MS);
  await page.locator('[data-review-reply]').fill('Use Postgres, please.');
  await page.locator('[data-review-send]').click();
  // The turn never finishes in this test. Only a steer lets the card leave.
  await expect(page.locator('[data-review-final-status]')).toHaveText('All clear. Nothing to review.');
  expect(modes).toEqual(['steer']);
});

// The live queue accepts the reply while the turn runs. The card must leave without a result icon.
// This existing browser host proves that acceptance clears the real Review deck before delivery.
// The mode is rewritten to `queue`, which holds the reply behind the running turn (the live build sends it).
const sendAsQueue = async (route: import('@playwright/test').Route) =>
  route.continue({ postData: JSON.stringify({ ...route.request().postDataJSON(), mode: 'queue' }) });

test('test_review_reply_that_queues_behind_a_busy_agent_leaves_at_acceptance_without_a_result_icon', async ({ signalServer, newContext }) => {
  const server = signalServer;
  await ticketMessage(server, false);
  const context = await newContext();
  await context.addInitScript(WATCH);
  await context.route(/\/conversation\/send$/, sendAsQueue);
  const page = await openReviewPass(context, server, '[data-review-card][data-review-loaded="true"]');
  page.setDefaultTimeout(WAIT_MS);
  await page.locator('[data-review-reply]').fill('Use Postgres, please.');
  await page.locator('[data-review-send]').click();
  await expect(page.locator('[data-review-final-status]')).toHaveText('All clear. Nothing to review.');
  await expect(page.locator('[data-review-card]')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __seen: { resultIcons: number } }).__seen.resultIcons)).toBe(0);
  // The reply is still held: the turn has not ended, and the card left anyway.
  const events: { kind: string }[] = (await api.get(server, '/api/conversation/conversations/reply-proof/events')).events;
  expect(events.some((event) => event.kind === 'turn_ended')).toBe(false);
});

test('test_review_chief_box_returns_to_the_arrow_at_acceptance_and_shows_that_the_reply_is_queued', async ({ signalServer, newContext }) => {
  const chiefConversation = 'review-queued-chief';
  await post(signalServer, `/api/test/signals/${chiefConversation}/start`);
  await bindConversation(signalServer, 'agent', 'chief_of_staff', chiefConversation);
  const context = await newContext();
  await context.route(/\/conversation\/send$/, sendAsQueue);
  const page = await openPage(context, signalServer, '#/review', '[data-review-chief-composer]');
  page.setDefaultTimeout(WAIT_MS);
  const chief = page.locator('[data-review-chief-composer]');
  await chief.locator('[data-review-reply]').fill('Use Postgres, please.');
  await chief.locator('[data-review-send]').click();
  await expect(chief.locator('[data-review-send]')).not.toHaveClass(/sent|failed|unsure|is-sending/);
  await expect(chief.locator('[data-review-send] path')).toHaveAttribute('d', 'M12 19V5M5 12l7-7 7 7');
  await expect(chief.locator('[data-review-reply-note]')).toHaveText('Queued. It goes when Chief finishes its turn.');
});

test('test_review_reply_that_the_server_refuses_returns_to_the_box_with_a_warning', async ({ signalServer, newContext }) => {
  const server = signalServer;
  await ticketMessage(server, true, true);
  const context = await newContext();
  await context.addInitScript(WATCH);
  await context.route(/\/conversation\/send$/, (route) =>
    route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ detail: 'The agent is not taking messages.' }) }));
  const page = await openReviewPass(context, server, '[data-review-card][data-review-loaded="true"]');
  page.setDefaultTimeout(WAIT_MS);
  await page.locator('[data-review-reply]').fill('Use Postgres, please.');
  await page.locator('[data-review-send]').click();
  await expect(page.locator('[data-review-reply]')).toHaveValue('Use Postgres, please.');
  await expect(page.locator('[data-review-reply-note]')).toContainText('Not sent:');
  await expect(page.locator('[data-review-send]')).not.toHaveClass(/sent|failed|unsure|is-sending/);
  // The card stays for another try, and the refused reply was never drawn as a copy under the message.
  await expect(page.locator('[data-review-card]')).toBeVisible();
  // Under the message's file the reply is sent from the file's bar. A refusal there stays with
  // the file and puts its warning in the bar, not on the card hidden under it.
  await page.locator('a[href*="reply.md"]').first().click();
  const bar = page.locator('[data-review-artifact] [data-artifact-bar]');
  await expect(bar.locator('[data-review-reply]')).toHaveValue('Use Postgres, please.');
  await bar.locator('[data-review-reply]').fill('Use Postgres 16, please.');
  await expect(bar.locator('[data-review-reply-note]')).toHaveCount(0);
  await bar.locator('[data-review-send]').click();
  await expect(bar.locator('[data-review-reply-note]')).toContainText('Not sent:');
  await expect(bar.locator('[data-review-reply]')).toHaveValue('Use Postgres 16, please.');
  await expect(page.locator('[data-review-artifact] [data-ticket-artifact]')).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __seen: { outgoing: number } }).__seen.outgoing)).toBe(0);
});

test('test_review_chief_box_shrinks_back_to_one_line_after_a_long_message_is_sent', async ({ signalServer, newContext }) => {
  // The Chief box holds its height while a send is in flight. Only a real browser lays out the box,
  // so only it shows that the hold is let go once the send succeeds, and kept when it fails.
  const chiefConversation = 'review-shrink-chief';
  await post(signalServer, `/api/test/signals/${chiefConversation}/start`);
  await bindConversation(signalServer, 'agent', 'chief_of_staff', chiefConversation);
  await post(signalServer, `/api/test/signals/${chiefConversation}/finish`);
  const page = await openPage(await newContext(), signalServer, '#/review', '[data-review-chief-composer]');
  page.setDefaultTimeout(WAIT_MS);
  const chief = page.locator('[data-review-chief-composer]');
  const input = chief.locator('[data-review-reply]');
  const height = async () => (await chief.locator('.chat-box').boundingBox())!.height;
  const oneLine = await height();
  const long = Array.from({ length: 8 }, (_, line) => `Line ${line + 1} of a long message to the Chief.`).join('\n');
  const evidence = process.env.PANELS_SHRINK_CAPTURE_DIR;
  const sendRoute = '**/api/chief/conversation/send';
  await page.route(sendRoute, (route) => route.fulfill({
    status: 409, contentType: 'application/json', body: '{"detail":"The Chief is not available right now."}',
  }));
  await input.fill(long);
  await expect.poll(height, { message: 'a long draft grows the box' }).toBeGreaterThan(oneLine * 2);
  if (evidence) await chief.screenshot({ path: `${evidence}/before-send.png` });
  await chief.locator('[data-review-send]').click();
  await expect(chief.locator('[data-review-reply-note]')).toContainText('Not sent:');
  await expect(input).toHaveValue(long);
  expect(await height(), 'a failed send keeps the size').toBeGreaterThan(oneLine * 2);
  await page.unroute(sendRoute);
  await chief.locator('[data-review-send]').click();
  await expect(input).toHaveValue('');
  await expect.poll(height, { message: 'a sent message lets the box shrink back' }).toBeLessThan(oneLine + 2);
  if (evidence) await chief.screenshot({ path: `${evidence}/after-send.png` });
});

// Acceptance closes the artifact and replaces nested cards. The next card must arrive visibly.
test('an artifact reply reveals the next actionable review card', async ({ signalServer, newContext }) => {
  await ticketMessage(signalServer, true, true, 'artifact-next');
  await ticketMessage(signalServer, true, true, 'artifact-first');
  const page = await openReviewPass(await newContext(), signalServer, '[data-review-loaded="true"]');
  page.setDefaultTimeout(WAIT_MS);
  const first = await page.locator('[data-review-card][data-review-loaded="true"]').first().getAttribute('data-conversation-id');
  const nextId = first === 'artifact-first' ? 'artifact-next' : 'artifact-first';
  await page.locator('a[href*="reply.md"]').first().click();
  const footer = page.locator('[data-artifact-bar]');
  await footer.locator('[data-review-reply]').fill('Go ahead.');
  let releaseLoad!: () => void;
  const loadGate = new Promise<void>((resolve) => { releaseLoad = resolve; });
  let loadStarted!: () => void;
  const loadRequest = new Promise<void>((resolve) => { loadStarted = resolve; });
  await page.route(new RegExp(`/conversation/conversations/${nextId}$`), async (route) => {
    loadStarted();
    await loadGate;
    await route.continue();
  });
  await footer.locator('[data-review-send]').click();
  const next = page.locator(`[data-deck-item]:not([data-deck-leaving]) [data-review-card][data-conversation-id="${nextId}"]`);
  try {
    await loadRequest;
    await expect(next).toHaveAttribute('data-review-loaded', 'false');
    await expect(next).toBeHidden();
  } finally {
    releaseLoad();
  }
  await expect(next).toBeVisible();
  await expect(next.locator('[data-review-reply]')).toBeEnabled();
  await next.locator('[data-review-reply]').fill('Next reply');
  await expect(next.locator('[data-review-reply]')).toHaveValue('Next reply');
});

// A reply under an artifact uses the same animated field in a separate footer.
test('a pasted artifact reply stays anchored', async ({ signalServer, newContext }) => {
  await ticketMessage(signalServer, true, true);
  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    const context = await newContext({ viewport, permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await openReviewPass(context, signalServer, '[data-review-reply]');
    await page.locator('a[href*="reply.md"]').first().click();
    const input = page.locator('[data-artifact-bar] [data-review-reply]');
    await input.waitFor();
    await page.waitForTimeout(500);
    await input.click();
    await page.evaluate(async () => navigator.clipboard.writeText(Array.from({ length: 150 }, (_, i) => `Pasted line ${i}: words in a reply.`).join('\n')));
    const button = page.locator('[data-artifact-bar] [data-review-mark-read]');
    const initial = await button.evaluate(el => el.getBoundingClientRect().bottom);
    await page.evaluate(() => {
      const state = window as unknown as { replyBottoms: number[] };
      state.replyBottoms = [];
      const start = performance.now();
      const frame = () => {
        state.replyBottoms.push(document.querySelector('[data-artifact-bar] [data-review-mark-read]')!.getBoundingClientRect().bottom);
        if (performance.now() - start < 350) requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
    await page.keyboard.press('Control+V');
    await page.waitForTimeout(400);
    expect((await input.inputValue()).length).toBeGreaterThan(1000);
    const bottoms = await page.evaluate(() => (window as unknown as { replyBottoms: number[] }).replyBottoms);
    expect(bottoms.length).toBeGreaterThan(3);
    expect(Math.max(...bottoms.map(bottom => Math.abs(bottom - initial)))).toBeLessThan(3);
  }
});

// Only the owner's action moves Review. A reply used to bring its card back over the end screen when
// the agent wrote again while the reply was on its way: a late read cleared the end screen. The race is
// between the send, the agent's next message and the queue refresh, so only a real browser on a real
// server orders them. The test reads the front of the deck on every frame.
test('test_review_end_screen_stays_when_the_agent_writes_again_during_the_reply', async ({ signalServer, newContext }) => {
  const server = signalServer;
  const ticket = await ticketMessage(server, false);
  const context = await newContext();
  await context.addInitScript(() => {
    const shows: string[] = [];
    (window as unknown as { __shows: string[] }).__shows = shows;
    const frame = () => {
      const front = document.querySelector('[data-screen="review"] [data-deck-item]:not([data-deck-leaving])');
      const now = !front ? 'nothing' : front.querySelector('[data-review-final-status]') ? 'end' : 'card';
      if (shows.at(-1) !== now) shows.push(now);
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  await context.route(/\/conversation\/send$/, async (route) => {
    await connectedMessage(server, 'reply-proof', ticketPrincipal(ticket), 'While you typed: one more thing?');
    await route.continue();
  });
  const page = await openReviewPass(context, server, '[data-review-card][data-review-loaded="true"]');
  page.setDefaultTimeout(WAIT_MS);
  await page.evaluate(() => { (window as unknown as { __shows: string[] }).__shows.length = 0; });
  await page.locator('[data-review-reply]').fill('Go ahead.');
  await page.locator('[data-review-send]').click();
  // The newer message waits as new work: the end screen counts it and stays.
  await expect(page.locator('[data-review-final-status]')).toHaveText('1 new. Ready to review.');
  await page.waitForTimeout(1500);
  const shows = await page.evaluate(() => (window as unknown as { __shows: string[] }).__shows);
  expect(shows.slice(shows.indexOf('end')), 'nothing moved Review off the end screen').toEqual(['end']);
  // The newer message is not lost: Review new opens it.
  await page.locator('[data-review-return="new"]').click();
  await expect(page.locator('[data-review-card]').first()).toContainText('While you typed: one more thing?');
});
