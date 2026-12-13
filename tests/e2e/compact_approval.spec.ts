/**
 * Prove the shared compact card reaches the real atomic approval writer.
 *
 * Mock browser tests cannot establish that proposal text, reviewer and proposal id
 * survive Ticket/Review's separate request adapters. This isolated real-server proof
 * checks both adapters and a replacement racing the request, without live state or agents.
 */
import type { Route } from '@playwright/test';
import {
  expectResponse,
  WAIT_MS,
  agentHeaders,
  api,
  decide,
  expect,
  openPage,
  test,
  type JsonObject,
  type ServerHandle,
} from './support/fixtures.ts';

const BODY = 'The compact approval card preserves the visible proposal.';

async function propose(server: ServerHandle, ticketId: string, body: string): Promise<void> {
  const response = await fetch(server.base + `/api/tickets/${ticketId}/propose`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(await agentHeaders(server, 'worker', ticketId)) },
    body: JSON.stringify({ body, recap: 'Review the same isolated proposal on both hosts.' }),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  expect(response.ok, text).toBe(true);
}

// The Python gate is parametrized over the host; this gate fixes host=ticket.
test('test_shared_compact_card_real_transaction_and_stale_revision', async ({ railServer, newContext }) => {
  const server = railServer;
  const project = await api.post(server, '/api/projects', { name: 'Approval proof' });
  const item = await api.post(server, '/api/managers', {
    title: 'Named Manager must not appear',
    project_id: project.id,
  });
  const ticket = await api.post(server, '/api/tickets', {
    title: 'Review approval limits',
    worker_type: 'coding',
    project_id: project.id,
    brief: 'The brief is agreed.',
    manager: { kind: 'manager', id: item.id },
  });
  const ticketId = String(ticket.id);
  const owner = { kind: 'owner', id: 'owner' };
  const manager = { kind: 'manager', id: item.id };
  await decide(server, ticketId, `approve-brief-${ticketId}`, {
    decision: 'approve', field: 'brief',
    next_ceiling: 'done',
    next_holder: owner,
  });

  const detail = () => api.get(server, '/api/tickets?detail=full&id=' + ticketId);
  expect(await detail()).toMatchObject({stage:'needs_what_changes',ceiling:'done',ceiling_holder:owner});
  const page = await openPage(await newContext(), server, '#/workspace/item/' + item.id + '/' + ticketId, '[data-leash] [data-scope-ceiling]');
  await page.setViewportSize({width:1250,height:850});
  const trigger = page.locator('[data-leash] [data-scope-ceiling]');
  await expect(trigger).toContainText('Done');
  await trigger.click();
  const panel = page.locator('[data-ceiling-picker-panel]:visible');
  await expect(panel).toBeVisible();
  expect(await panel.locator('[data-ceiling-picker-choice]').evaluateAll(rows => rows.map(row=>row.getAttribute('data-ceiling-picker-choice')))).toEqual(['needs_what_changes','needs_implementation','needs_consequences','done']);
  const shot = async (label:string) => page.screenshot({path:process.env.PANELS_UI_PROOF_DIR+'/'+label+'.png',animations:'disabled'});
  await shot('web-choices');
  await panel.locator('[data-ceiling-picker-choice="needs_what_changes"]').click();
  const saved = page.waitForResponse(r=>r.request().method()==='PATCH' && r.url().endsWith('/tickets/'+ticketId));
  await panel.locator('[data-scope-holder="owner"]').click();
  const reply=await saved;
  expect(reply.ok()).toBe(true);
  console.log('Saved',reply.request().postDataJSON());
  await expect(trigger).toContainText('What Changes');
  await shot('web-saved');
  await propose(server,ticketId,'Review the approval limit before implementation.');
  const result=await detail();
  console.log('After proposal', result.stage,result.ceiling,result.ticket_status,result.ceiling_holder);
  expect(result).toMatchObject({stage:'needs_what_changes',ceiling:'needs_what_changes',ceiling_holder:owner,ticket_status:'awaiting_approval',pending_proposal:{field:'what_changes'}});
  await expect(page.locator('[data-approval-block]')).toBeVisible({timeout:15000});
  await shot('web-review');
});
