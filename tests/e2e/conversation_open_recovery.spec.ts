/**
 * A conversation whose tail is refused at open shows its trouble mark and no note, and the mark
 * goes once the reader's own retry has drawn the transcript.
 *
 * The risk is a connection note staying in the composer after the open recovered, which makes a
 * healthy conversation look broken. Only a real live socket against a refusing server shows it.
 * A note that came from something else, such as a refused stop, stays.
 */
import { expect, test, WAIT_MS } from './support/fixtures.ts';
import { createTicketConversation, openConversationLayer, post } from './support/conversation.ts';
import { refuseLiveSubscriptions } from './support/live_socket.ts';

for (const laterNoteDuringOutage of [false, true]) {
  test(`a refused open leaves no note and its mark goes when it recovers${laterNoteDuringOutage ? ', but a later refusal stays' : ''}`, async ({ signalServer, newContext }) => {
    const context = await newContext({ viewport: { width: 1280, height: 800 } });
    const id = `open-recovery-${laterNoteDuringOutage}`;
    const ticket = await createTicketConversation(signalServer, { conversationId: id, title: 'Open recovery' });
    await post(signalServer, `/api/test/signals/${id}/message`, { kind: 'ticket', id: ticket, label: 'Open recovery', text: 'A message from the record.' });
    // The turn stays running, so the composer offers Stop; the other case lets it finish.
    if (!laterNoteDuringOutage) await post(signalServer, `/api/test/signals/${id}/finish`);

    const page = await context.newPage();
    let upgrading = true;
    // The page's socket carries the view tail, so refuse its subscribe while `upgrading`.
    await refuseLiveSubscriptions(page, 'conversation_view', () => upgrading);
    await page.route('**/interrupt', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"detail":"The stop was refused."}' }));
    await page.goto(`${signalServer.base}/#/workspace/${ticket}`);
    await page.waitForSelector(`[data-screen="ticket"][data-ticket-id="${ticket}"]`, { timeout: WAIT_MS });
    await openConversationLayer(page);

    const note = page.locator('[data-conversation-error]');
    await expect(page.locator('[data-conversation-connection]')).toHaveCount(1, { timeout: WAIT_MS });
    await expect(note).toHaveCount(0);
    if (laterNoteDuringOutage) {
      // Stop is refused while the tail is still down: a note the open did not leave.
      await page.locator('[data-conversation-stop]').click({ timeout: WAIT_MS });
      await expect(note).toContainText('The stop was refused.', { timeout: WAIT_MS });
    }

    upgrading = false;
    await expect(page.getByText('A message from the record.')).toBeVisible({ timeout: WAIT_MS });
    await expect(page.locator('[data-conversation-connection]')).toHaveCount(0);
    if (laterNoteDuringOutage) await expect(note).toContainText('The stop was refused.');
    else await expect(note).toHaveCount(0);
  });
}
