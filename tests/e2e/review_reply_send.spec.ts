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
  openReviewPass,
  settleAnimations,
  test,
  WAIT_MS,
  ticketPrincipal,
  type ServerHandle,
} from './support/fixtures.ts';
import { post } from './support/conversation.ts';
import { keepHttpRequests } from './support/live_socket.ts';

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

test('test_review_reply_that_the_server_refuses_returns_to_the_box_with_a_warning', async ({ signalServer, newContext }) => {
  const server = signalServer;
  await ticketMessage(server, true, true, 'artifact-first');
  await ticketMessage(server, true, true, 'artifact-next');
  const queue = await api.get(server, '/api/review/queue');
  const nextId: string = queue.entries[1].messages[0].conversation_id;
  const context = await newContext();
  await keepHttpRequests(context);
  // Gate the second message before Review can prepare it. Only a browser sees
  // the temporary renders as the footer closes and the next card takes over.
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await context.route(new RegExp(`/conversation/conversations/${nextId}$`), async route => {
    await pending;
    await route.continue();
  });
  await context.addInitScript(WATCH);
  await context.route(/\/conversation\/send$/, (route) =>
    route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ detail: 'The agent is not taking messages.' }) }), { times: 2 });
  const page = await openReviewPass(context, server, '[data-review-card][data-review-loaded="true"]');
  page.setDefaultTimeout(WAIT_MS);
  await settleAnimations(page);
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

  // The retry now reaches the server. An abandoned render once kept this card
  // hidden forever. Its own unfinished read must still hold it until release.
  const front = page.locator('[data-deck-item]:not([data-deck-leaving])');
  const next = front.locator(`[data-review-card][data-conversation-id="${nextId}"]`);
  try {
    await bar.locator('[data-review-send]').click();
    await expect(next).toHaveAttribute('data-review-loaded', 'false');
    await expect(page.locator('[data-artifact-bar]')).toHaveCount(0);
    await expect(front.locator('.review-ticket-title')).toBeVisible();
    await expect(next).toBeHidden();
  } finally {
    release();
  }
  await expect(next).toBeVisible();
  const reply = next.locator('[data-review-reply]');
  await expect(reply).toBeEnabled();
  await reply.fill('Next reply');
  await expect(reply).toHaveValue('Next reply');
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
    // The artifact layer opens with a slide. Its footer stands still only once that has ended.
    await settleAnimations(page);
    await input.click();
    await page.evaluate(async () => navigator.clipboard.writeText(Array.from({ length: 150 }, (_, i) => `Pasted line ${i}: words in a reply.`).join('\n')));
    const button = page.locator('[data-artifact-bar] [data-review-mark-read]');
    const initial = await button.evaluate(el => el.getBoundingClientRect().bottom);
    await page.evaluate(() => {
      const state = window as unknown as { replyBottoms: number[]; replyStop: boolean };
      state.replyBottoms = [];
      state.replyStop = false;
      const frame = () => {
        state.replyBottoms.push(document.querySelector('[data-artifact-bar] [data-review-mark-read]')!.getBoundingClientRect().bottom);
        if (!state.replyStop) requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
    await page.keyboard.press('Control+V');
    await expect.poll(async () => (await input.inputValue()).length).toBeGreaterThan(1000);
    // Sample until the reply's change of rows has finished.
    await settleAnimations(page);
    const bottoms = await page.evaluate(() => {
      const state = window as unknown as { replyBottoms: number[]; replyStop: boolean };
      state.replyStop = true;
      return state.replyBottoms;
    });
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
  await keepHttpRequests(context);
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
  const sent = page.waitForResponse(/\/conversation\/send$/);
  await page.locator('[data-review-send]').click();
  // The newer message waits as new work: the end screen counts it, so the queue read that carries
  // it is in. The send's own answer is the last thing that could still move Review: wait for it to
  // reach the page, then for any move it started to end.
  await expect(page.locator('[data-review-final-status]')).toHaveText('1 new. Ready to review.');
  await (await sent).finished();
  await page.evaluate(() => new Promise((done) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(done)), 0)));
  await settleAnimations(page);
  const shows = await page.evaluate(() => (window as unknown as { __shows: string[] }).__shows);
  expect(shows.slice(shows.indexOf('end')), 'nothing moved Review off the end screen').toEqual(['end']);
  // The newer message is not lost: Review new opens it.
  await page.locator('[data-review-return="new"]').click();
  await expect(page.locator('[data-review-card]').first()).toContainText('While you typed: one more thing?');
});
