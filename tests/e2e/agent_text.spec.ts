/**
 * Agent text in the conversation reads the way the agent laid it out.
 *
 * The rules that rewrite agent text are unit tested in web/tests/agent-text.test.ts. This test
 * proves what only the whole app in a real browser shows: that a message an agent sent reaches
 * the pane through the agent-text path and not the strict one, that the conversation stylesheet
 * draws it (line height, short table cells, quiet Ticket ids), that a bare file path stays a
 * plain link and never a preview, even to a picture that is not there, that a file link in a
 * sentence adds no space before the full stop after it, and that in Full a message to the owner keeps
 * its full colour while its turn is still running. It reuses the scripted Ticket conversation
 * host of the shared conversation tests: one host, one message, both lenses.
 */
import { WAIT_MS, captureSuccess, expect, test } from './support/fixtures.ts';
import { createTicketConversation, openTicketConversation, post } from './support/conversation.ts';

const MESSAGE = [
  'Made: the video Ticket. It finds the video and proves the cause.',
  'Model: Codex, high.',
  'Frames:',
  '/files/tickets/t_dr3z8y22/artifacts/frames.html',
  '/files/tickets/t_dr3z8y22/artifacts/kite.png',
  '',
  'After the paywall',
  '5. The kite is off-centre.',
  '6. The placeholder.',
  'Options:',
  '1. New Ticket ([the brief](/tickets/t_k8hwjfv9)), made as t_k8hwjfv9.',
  '- Recording at normal speed.',
  '- Review after.',
  '2. Or revert the whole commit.',
  'Which?',
  '',
  'I recommend the one under the recap: [open the design](/files/tickets/t_wwv780s9/artifacts/design.html).',
  '',
  '| Line | Sign-in usable | Bird settled |',
  '|---|---|---|',
  '| His version, 2 screen widths (780 points) | about 4.2 s | about 6.5 s |',
].join('\n');

test('test_agent_text_reads_as_written_in_focus_and_full', async ({ signalServer, newContext }) => {
  const conversationId = 'e2e-agent-text';
  const ticketId = await createTicketConversation(signalServer, { conversationId, title: 'Agent text as written' });
  // Sent while the turn still runs, so in Full the turn's narration rule applies to it.
  await post(signalServer, `/api/test/signals/${conversationId}/message`, { kind: 'ticket', id: ticketId, label: 'Proof Worker', text: MESSAGE });

  for (const lens of ['focus', 'full'] as const) {
    const context = await newContext();
    await context.addInitScript(({ id, lens }) => window.localStorage.setItem(`panels.conversation.lens.${id}`, lens), { id: conversationId, lens });
    const page = await openTicketConversation(signalServer, ticketId, context, '[data-conversation-to-owner] .markdown-block');
    const message = page.locator('[data-conversation-to-owner]').last();
    const text = message.locator('.markdown-block');

    // Lines: a finished sentence starts a paragraph, a label keeps its rows.
    await expect(text.locator(':scope > p').first()).toHaveText('Made: the video Ticket. It finds the video and proves the cause.', { timeout: WAIT_MS });
    await expect(text.locator(':scope > p').nth(2).locator('br')).toHaveCount(1);
    // Lists: the start number, bullets nested under their item, and a closing line outside the list.
    await expect(text.locator(':scope > ol').first()).toHaveAttribute('start', '5');
    const numbered = text.locator(':scope > ol').nth(1);
    await expect(numbered.locator(':scope > li')).toHaveCount(2);
    await expect(numbered.locator(':scope > li').first().locator('ul > li')).toHaveCount(2);
    await expect(text.locator(':scope > p', { hasText: /^Which\?$/ })).toHaveCount(1);
    // Links: a Ticket address and a Ticket id open the Ticket; the id is quiet.
    await expect(text.locator('a', { hasText: 'the brief' })).toHaveAttribute('href', '#/workspace/t_k8hwjfv9');
    await expect(text.locator('a.cv-ticket-ref')).toHaveText('t_k8hwjfv9');
    // A bare path is a plain link in its line, even to a picture that is not there; only the
    // written link to the design becomes a file preview.
    for (const path of ['/files/tickets/t_dr3z8y22/artifacts/frames.html', '/files/tickets/t_dr3z8y22/artifacts/kite.png']) {
      await expect(text.locator('a', { hasText: path })).toHaveAttribute('href', /^#\/preview\?source=ticket&/);
    }
    await expect(text.locator('.file-preview-slot')).toHaveCount(1);

    const drawn = await text.evaluate((root) => ({
      // The sentence as drawn: the full stop sits against the file link before it.
      linkSentence: [...root.querySelectorAll('p')].find((p) => p.textContent?.includes('open the design'))?.textContent?.trim(),
      lineHeight: getComputedStyle(root.querySelector('p')!).lineHeight,
      shortCellWraps: getComputedStyle(root.querySelector('td.cv-cell-short')!).whiteSpace !== 'nowrap',
      narration: root.closest('.chat-a')!.classList.contains('chat-a--narration'),
    }));
    expect(drawn).toEqual({ linkSentence: 'I recommend the one under the recap: open the design.', lineHeight: '22px', shortCellWraps: false, narration: false });

    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await message.scrollIntoViewIfNeeded();
      await captureSuccess(page, `agent-text-${lens}-${width}.png`);
    }
  }
  await post(signalServer, `/api/test/signals/${conversationId}/finish`);
});
