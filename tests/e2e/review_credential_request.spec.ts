/**
 * Prove that a pending key request is a card in Review, counted the same by the badge and the screen.
 *
 * A key request waits on the owner after its turn ends, so the Review card has no question to
 * read from the conversation. Only the real projection, the browser's card and its count
 * together show that the card stays and draws the form, that saving it removes the card, and
 * that the badge and the screen agree throughout. The scripted Signal host runs the turns.
 */
import { randomUUID } from 'node:crypto';
import {
  agentHeaders,
  api,
  decide,
  bindConversation,
  captureSuccess,
  connectedMessage,
  expect,
  openReviewPass,
  test,
  ticketPrincipal,
  WAIT_MS,
  type ServerHandle,
} from './support/fixtures.ts';
import { post } from './support/conversation.ts';

const FRONT = '[data-deck-item]:not([data-deck-leaving])';
// The front card's line, its Skip included, stands on the Stage's top line in the wide layout.
const TOP_LINE = '[data-stage-top-line]';

/** A key request made in a finished turn of `conversationId`, as its owner's agent. */
async function keyRequest(server: ServerHandle, headers: { Authorization: string }, conversationId: string): Promise<string> {
  const requestId = randomUUID();
  const response = await fetch(server.base + '/api/credentials/requests', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({
      request_id: requestId,
      name: 'PROVIDER_KEY',
      provider: 'Provider',
      use: 'Read the measurement',
      auth_kind: 'bearer',
      header_name: null,
      help: null,
      help_url: null,
      replacement: null,
    }),
  });
  expect(response.status, await response.text()).toBe(200);
  await post(server, `/api/test/signals/${conversationId}/finish`);
  return requestId;
}

async function ticket(server: ServerHandle, projectId: string, title: string, conversationId: string): Promise<string> {
  const created = await api.post(server, '/api/tickets', {
    title, worker_type: 'coding', brief: 'Approved task.', project_id: projectId,
    manager: { kind: 'chief', id: 'chief' },
  });
  const id = String(created.id);
  await decide(server, id, `approve-brief-${id}`, { decision: 'approve', field: 'brief', next_ceiling: 'needs_what_changes', next_holder: { kind: 'owner', id: 'owner' } });
  await post(server, `/api/test/signals/${conversationId}/start`);
  await bindConversation(server, 'ticket', id, conversationId);
  return id;
}

test('test_a_managers_key_request_is_a_review_card_the_badge_counts', async ({ signalServer, newContext }) => {
  const server = signalServer;
  const project = await api.post(server, '/api/projects', { name: 'Key requests' });
  const manager = String((await api.post(server, '/api/managers', { title: 'Suggestions box', project_id: project.id })).id);
  await post(server, '/api/test/signals/review-key-manager/start');
  await bindConversation(server, 'agent', `manager_${manager}`, 'review-key-manager');
  const requestId = await keyRequest(server, await agentHeaders(server, 'manager', manager, { conversationId: 'review-key-manager' }), 'review-key-manager');
  const messaged = await ticket(server, String(project.id), 'Has a message', 'review-key-message');
  await post(server, '/api/test/signals/review-key-message/finish');
  await connectedMessage(server, 'review-key-message', ticketPrincipal(messaged), 'A question for you?');

  const page = await openReviewPass(await newContext(), server, '[data-review-card]');
  page.setDefaultTimeout(WAIT_MS);
  const badge = page.locator('[data-review-badge]').first();
  const form = page.locator(`${FRONT} [data-review-ask="credential"] [data-credential-request="${requestId}"]`);
  await expect(badge).toHaveText('2');
  // The key request waited first, so it is the front card, with the form, and it stays.
  await expect(form).toHaveAttribute('data-credential-state', 'pending');
  // It says who asked, as the conversation's own form would not need to.
  await expect(form.locator('[data-credential-requester]')).toHaveText('From Suggestions box');
  await captureSuccess(page, 'review-key-request-manager-card.png');

  // The screen counts both: skipping each ends on two skipped, as the badge says.
  await page.locator(`${TOP_LINE} [data-skip]`).first().click();
  await expect(page.locator(`${FRONT} [data-review-ticket-card][data-ticket-id="${messaged}"]`)).toBeVisible();
  await page.locator(`${TOP_LINE} [data-skip]`).first().click();
  await expect(page.locator('[data-review-final-status]')).toContainText('2 skipped');
  await expect(badge).toHaveText('2');

  // Saving the key from its card settles the request: the card leaves and both counts drop.
  await page.locator('[data-review-return="skipped"]').click();
  await expect(form).toBeVisible();
  await form.getByLabel('API key', { exact: true }).fill('synthetic-review-key-' + randomUUID());
  await form.getByRole('button', { name: 'Save key', exact: true }).click();
  await expect(page.locator(`[data-review-ask="credential"]`)).toHaveCount(0);
  await expect(badge).toHaveText('1');
  await expect(page.locator(`${FRONT} [data-review-ticket-card][data-ticket-id="${messaged}"]`)).toBeVisible();
});

test('test_a_tickets_only_waiting_item_can_be_a_key_request', async ({ signalServer, newContext }) => {
  const server = signalServer;
  const project = await api.post(server, '/api/projects', { name: 'Ticket key request' });
  const id = await ticket(server, String(project.id), 'Measure weekly sign-ups', 'review-key-ticket');
  const requestId = await keyRequest(server, await agentHeaders(server, 'worker', id, { conversationId: 'review-key-ticket' }), 'review-key-ticket');

  const page = await openReviewPass(await newContext(), server, '[data-review-card]');
  page.setDefaultTimeout(WAIT_MS);
  await expect(page.locator('[data-review-badge]').first()).toHaveText('1');
  const form = page.locator(`${FRONT} [data-review-ticket-card][data-ticket-id="${id}"] [data-credential-request="${requestId}"]`);
  await expect(form).toHaveAttribute('data-credential-state', 'pending');
  await expect(form.locator('[data-credential-requester]')).toHaveText('From Measure weekly sign-ups');
  await captureSuccess(page, 'review-key-request-ticket-card.png');
  await page.locator(`${TOP_LINE} [data-skip]`).first().click();
  await expect(page.locator('[data-review-final-status]')).toContainText('1 skipped');
  await expect(page.locator('[data-review-badge]').first()).toHaveText('1');
});
