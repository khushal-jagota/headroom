/**
 * Prove that Focus changes the sidebar and never the Tickets card of a Manager page.
 *
 * Focus hides the sidebar's agent-group rows except the Tickets with a message for the owner. The
 * page card reads the same group windows but stands alone. The risk is that the card loses a
 * Ticket to Focus, or that the sidebar stops hiding one: the server's group windows, the live
 * message signal and the stored Focus choice meet only in a real browser against a real server.
 * Unit tests cover the Focus filter and the card's group rules alone.
 *
 * It then opens a Ticket from the card while the Ticket's read is slow, and proves how the page
 * comes: at the click, with its title, and never as an empty pane or a placeholder; its body then
 * comes in one piece (web/src/lib/pageReads). The owner saw the old page wait, then a placeholder
 * flash, then the page, over a slow link. Only a real browser paints the frames between the click
 * and the read, so no unit test can see them.
 */
import { WAIT_MS, agentHeaders, api, decide, bindConversation, connectedMessage, expect, expectResponse, openPage, test, ticketPrincipal } from './support/fixtures.ts';
import { expectSameTicketMark, post } from './support/conversation.ts';

test('test_focus_hides_quiet_agent_tickets_in_the_sidebar_and_never_on_the_page_card', async ({ signalServer, newContext }) => {
  const server = signalServer;
  const project = await api.post(server, '/api/projects', { name: 'Focus proof' });
  const item = await api.post(server, '/api/managers', { title: 'Focus manager', project_id: project.id });
  const ticket = async (title: string, holder: 'owner' | 'manager') => {
    const created = await api.post(server, '/api/tickets', {
      title, worker_type: 'coding', brief: 'Agreed brief.', manager: { kind: 'manager', id: item.id },
    });
    await decide(server, String(created.id), `approve-brief-${created.id}`, {
      decision: 'approve', field: 'brief',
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
  await context.addInitScript(() => localStorage.setItem('panels.rail-focus', '1'));
  const page = await openPage(context, server, `#/workspace/item/${item.id}`, `[data-manager-children="manager:${item.id}"]`);
  // The sidebar with Focus on keeps only the agent Tickets with a message for the owner.
  const sidebar = page.locator(`.manager-card[data-manager="${item.id}"]`);
  await expect(sidebar.locator(`[data-ticket-id="${working}"][data-ticket-group="agent"][data-unread="true"]`)).toBeVisible({ timeout: WAIT_MS });
  await expect(sidebar.locator(`[data-ticket-id="${parked}"][data-ticket-group="status_awaiting_approval"][data-unread="true"]`)).toBeVisible({ timeout: WAIT_MS });
  await expect(sidebar.locator(`[data-ticket-id="${quiet}"]`)).toHaveCount(0);
  // A closed group shows only its count. Open it to see both Tickets despite Focus.
  const card = page.locator(`[data-manager-children="manager:${item.id}"]`);
  const agent = card.locator('[data-workspace-group="agent"]');
  const head = agent.locator('.group-head');
  await expect(head).toBeVisible({ timeout: WAIT_MS });
  await expect(head).toHaveAttribute('aria-expanded', 'false', { timeout: WAIT_MS });
  await expect(agent.locator('[data-group-count]')).toHaveText('2', { timeout: WAIT_MS });
  await expect(agent.locator("[data-ticket-id]:visible")).toHaveCount(0);
  await head.click();
  await expect(head).toHaveAttribute('aria-expanded', 'true');
  await expect(agent.locator('[data-group-count]')).toHaveText('2');
  await expect(agent.locator(`[data-ticket-id="${working}"][data-unread="true"]`)).toBeVisible({ timeout: WAIT_MS });
  await expect(agent.locator(`[data-ticket-id="${quiet}"]`)).toBeVisible({ timeout: WAIT_MS });
  const awaitingHead = card.locator('[data-workspace-group="status_awaiting_approval"] .group-head');
  await expect(awaitingHead).toBeVisible({ timeout: WAIT_MS });
  if ((await awaitingHead.getAttribute('aria-expanded')) !== 'true') await awaitingHead.click();
  await expect(awaitingHead).toHaveAttribute('aria-expanded', 'true');
  await expect(card.locator(`[data-workspace-group="status_awaiting_approval"] [data-ticket-id="${parked}"]`)).toBeVisible({ timeout: WAIT_MS });

  const sameTicket = `[data-ticket-id="${working}"]`;
  await expectSameTicketMark(sidebar.locator(sameTicket), agent.locator(sameTicket));

  // A slow Ticket read, under the one-second placeholder delay. Each frame shows the Manager page,
  // the Ticket's title alone, or the whole Ticket: never an empty pane and never a placeholder.
  // The page reads its record through the resource endpoint, keyed by the record's path.
  const ticketRead = encodeURIComponent(`/api/tickets/${working}/workspace`);
  await page.route((url) => url.search.includes(ticketRead), async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 600));
    await route.continue();
  });
  await page.evaluate(({ managerId, title }) => {
    const frames: string[] = [];
    (window as unknown as { paneFrames: string[] }).paneFrames = frames;
    const seen = (node: Element | null | undefined) => {
      for (let at = node; at; at = at.parentElement) {
        const style = getComputedStyle(at);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) < 0.05) return false;
      }
      return Boolean(node && node.getBoundingClientRect().height > 0);
    };
    const sample = () => {
      const pane = document.querySelector('.board-workspace-right');
      const ticket = pane?.querySelector<HTMLElement>('.ticket-screen');
      const placeholder = [...(pane?.querySelectorAll('.skeleton') ?? [])].some(seen);
      const shown = placeholder ? 'placeholder'
        : ticket ? (!ticket.innerText.includes(title) ? 'empty' : seen(ticket.querySelector('.ticket-steps')) ? 'whole' : 'title')
          : pane?.querySelector(`[data-manager-children="manager:${managerId}"] [data-ticket-id]`) ? 'manager' : 'empty';
      frames.push(shown);
      if (frames.filter((frame) => frame === 'whole').length < 3) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  }, { managerId: item.id, title: 'Working with a message' });
  await agent.locator(`[data-ticket-id="${working}"]`).click();
  await expect(page.locator(`.ticket-screen[data-ticket-id="${working}"] .ticket-steps`)).toBeVisible({ timeout: WAIT_MS });
  await expect.poll(() => page.evaluate(() => (window as unknown as { paneFrames: string[] }).paneFrames.filter((frame) => frame === 'whole').length)).toBeGreaterThanOrEqual(3);
  const frames = await page.evaluate(() => (window as unknown as { paneFrames: string[] }).paneFrames);
  // The order is the Manager page, the title, then the whole page, with nothing in between.
  const runs = frames.filter((frame, index) => frame !== frames[index - 1]);
  expect(runs).toEqual(['manager', 'title', 'whole']);
});
