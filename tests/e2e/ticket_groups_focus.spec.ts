/**
 * Prove that a Ticket with a message for the owner stays in its agent group on both surfaces.
 *
 * The sidebar card and the Tickets section of a Manager page render one TicketGroups
 * component, and Focus hides the agent groups except their Tickets with a message for the
 * owner. The risk is that a page or the sidebar loses such a Ticket: the server's group
 * windows, the live message signal and the stored Focus choice meet only in a real browser
 * against a real server. Unit tests cover the Focus filter alone.
 */
import { WAIT_MS, agentHeaders, api, bindConversation, connectedMessage, expect, expectResponse, openPage, test, ticketPrincipal } from './support/fixtures.ts';
import { post } from './support/conversation.ts';

test('test_a_ticket_with_a_message_for_the_owner_stays_in_its_agent_group_on_the_sidebar_and_the_page', async ({ signalServer, newContext }) => {
  const server = signalServer;
  const project = await api.post(server, '/api/projects', { name: 'Focus proof' });
  const item = await api.post(server, '/api/managers', { title: 'Focus manager', project_id: project.id });
  const ticket = async (title: string, holder: 'owner' | 'manager') => {
    const created = await api.post(server, '/api/tickets', {
      title, worker_type: 'coding', brief: 'Agreed brief.', manager: { kind: 'manager', id: item.id },
    });
    await api.post(server, `/api/tickets/${created.id}/accept/brief`, {
      next_ceiling: 'needs_what_changes', next_holder: holder === 'owner' ? { kind: 'owner', id: 'owner' } : { kind: 'manager', id: item.id },
    });
    return String(created.id);
  };
  // Agent owned: its turn is running.
  const working = await ticket('Working with a message', 'owner');
  const quiet = await ticket('Working without a message', 'owner');
  for (const [id, conversation] of [[working, 'focus-working'], [quiet, 'focus-quiet']]) {
    await post(server, `/api/test/signals/${conversation}/start`);
    await bindConversation(server, 'ticket', id, conversation);
  }
  // Awaiting an agent's approval: its proposal waits on its Manager.
  const parked = await ticket('Awaiting its Manager with a message', 'manager');
  const proposed = await fetch(server.base + `/api/tickets/${parked}/propose`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(await agentHeaders(server, 'worker', parked)) },
    body: JSON.stringify({ body: 'What changes.', recap: 'Waiting on the Manager.' }),
  });
  await expectResponse(proposed.ok, true, proposed);
  await post(server, '/api/test/signals/focus-parked/start');
  await post(server, '/api/test/signals/focus-parked/finish');
  await bindConversation(server, 'ticket', parked, 'focus-parked');
  await connectedMessage(server, 'focus-working', ticketPrincipal(working), 'A note for you.');
  await connectedMessage(server, 'focus-parked', ticketPrincipal(parked), 'A note for you.');

  const context = await newContext();
  // Focus starts on for the first load only, so the reload below can turn it off.
  await context.addInitScript(() => {
    if (sessionStorage.getItem('focus-proof')) return;
    sessionStorage.setItem('focus-proof', '1');
    localStorage.setItem('panels.rail-focus', '1');
  });
  const page = await openPage(context, server, `#/workspace/item/${item.id}`, `[data-manager-children="manager:${item.id}"]`);
  const surfaces = {
    sidebar: page.locator(`.manager-card[data-manager="${item.id}"]`),
    page: page.locator(`[data-manager-children="manager:${item.id}"]`),
  };
  for (const surface of Object.values(surfaces)) {
    await expect(surface.locator(`[data-bucket-key="agent"] [data-ticket-id="${working}"][data-unread="true"]`)).toBeVisible({ timeout: WAIT_MS });
    await expect(surface.locator(`[data-bucket-key="status_awaiting_approval"] [data-ticket-id="${parked}"][data-unread="true"]`)).toBeVisible({ timeout: WAIT_MS });
    await expect(surface.locator(`[data-ticket-id="${quiet}"]`)).toHaveCount(0);
  }
  // Focus off brings the quiet agent Ticket back on both surfaces.
  await page.evaluate(() => localStorage.setItem('panels.rail-focus', '0'));
  await page.reload();
  for (const surface of Object.values(surfaces))
    await expect(surface.locator(`[data-bucket-key="agent"] [data-ticket-id="${quiet}"]`)).toBeVisible({ timeout: WAIT_MS });
});
