/** Risk: a Ticket that an agent creates leaves no entry in its chat, an entry lands for a
 * creation that was refused, or a person's own creation lands in some chat. Gap: the create
 * route was proven only for the Ticket it makes. Reuse the real core and record fixture. */
import { expect, test } from 'vitest';
import { issue_launch_token } from '../agent_identity/data.ts';
import { createApp } from '../app.ts';
import { ConversationStartRequest } from '../conversation/contracts.ts';
import { loadConfig } from '../core/config.ts';
import { routes } from '../tickets/routes.ts';
import { setup } from './conversation_core_fixture.ts';

test('an agent creation records the real Ticket in the chat that asked, and only there', async () => {
  const f = setup();
  const conversation_id = 'creating-chat';
  await f.core.start_conversation(
    new ConversationStartRequest({ conversation_id, model: 'model', workspace_folder: '/w' }),
  );
  f.database.write((tx) =>
    tx.run('INSERT INTO agents(agent_key,conversation_id) VALUES(?,?)', [
      'chief_of_staff',
      conversation_id,
    ]),
  );
  const app = await createApp(
    loadConfig(undefined, { PLAN_TEST_MODE: '1', PLAN_DB_PATH: f.database_path }),
    { database: f.database, conversationSystem: f.core, areas: [{ prefix: '/api', routes }] },
  );
  const headers = { Authorization: `Bearer ${issue_launch_token(f.database, conversation_id)}` };
  const create = (payload: Record<string, unknown>, as: Record<string, string>) =>
    app.inject({ method: 'POST', url: '/api/tickets', headers: as, payload });
  const entries = () =>
    f.store
      .read_events_after(conversation_id, 0)
      .map((row) => ({ ...row.payload }) as Record<string, unknown>);
  try {
    const ticket = { title: 'Named in the chat', brief: 'Brief', worker_type: 'coding' };
    expect((await create({ ...ticket, worker_type: 'absent' }, headers)).statusCode).toBe(400);
    expect((await create(ticket, {})).statusCode).toBe(200);
    expect(entries()).toEqual([]);
    const created = await create(ticket, headers);
    expect(created.statusCode).toBe(200);
    expect(entries()).toEqual([
      { kind: 'ticket_created', ticket_id: created.json().id, title: 'Named in the chat' },
    ]);
  } finally {
    await app.close();
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});
