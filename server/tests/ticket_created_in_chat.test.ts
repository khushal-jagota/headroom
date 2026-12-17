/** Risk: a Ticket that an agent creates leaves no entry in its chat, an entry lands for a
 * creation that was refused, or a person's own creation lands in some chat. Gap: the create
 * route was proven only for the Ticket it makes. Reuse the real core and record fixture. */
import { expect, test } from 'vitest';
import { issue_launch_token } from '../agent_identity/data.ts';
import { createApp } from '../app.ts';
import { ConversationStartRequest } from '../conversation/contracts.ts';
import { loadConfig } from '../core/config.ts';
import { apply } from '../tickets/core/apply.ts';
import { read_ticket, read_ticket_by_conversation_id } from '../tickets/data/index.ts';
import { routes } from '../tickets/routes.ts';
import { CHIEF, OWNER } from '../core/contracts.ts';
import { manager } from './ticket_fixture.ts';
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
    const supervisor = { kind: 'manager', id: manager(f.database, 'Orchard') };
    const created = await create(
      { ...ticket, manager: supervisor, ceiling_holder: supervisor, ceiling: 'what_changes' },
      headers,
    );
    expect(created.statusCode).toBe(200);
    expect(entries()).toEqual([
      { kind: 'ticket_created', ticket_id: created.json().id, title: 'Named in the chat' },
    ]);

    // The source Ticket owns this chat even after a restart. Only an accepted handoff
    // can leave a creation event there, and it must not start a step on the new Ticket.
    const chat = 'worker-chat';
    await f.core.start_conversation(
      new ConversationStartRequest({
        conversation_id: chat,
        model: 'model',
        workspace_folder: '/w',
      }),
    );
    f.database.write((tx) =>
      apply(tx, 'conversation_started', created.json().id, {
        conversation_id: chat,
        backend: 'codex',
        model: 'model',
        reasoning_effort: null,
        now: 1,
      }),
    );
    const worker = { Authorization: `Bearer ${issue_launch_token(f.database, chat)}` };
    const handoff = {
      ...ticket,
      title: 'Follow up',
      ceiling_holder: OWNER,
    };
    for (const invalid of [{ brief: '  ' }, { ceiling: 'what_changes' }])
      expect((await create({ ...handoff, ...invalid }, worker)).statusCode).toBe(400);
    const child = await create(handoff, worker);
    expect(child.statusCode).toBe(200);
    expect(f.database.read((sql) => read_ticket(sql, child.json().id))).toMatchObject({
      stage: 'needs_brief',
      ceiling: 'needs_brief',
      manager_id: supervisor.id,
      ceiling_holder: handoff.ceiling_holder,
      pending_proposal: {
        field: 'brief',
        body: ticket.brief,
        proposed_by: `ticket:${created.json().id}`,
      },
      step_attempt: null,
    });
    expect(f.database.read((sql) => read_ticket_by_conversation_id(sql, chat).id)).toBe(
      created.json().id,
    );
    const delegated = await create({ ...handoff, manager: CHIEF, ceiling_holder: CHIEF }, worker);
    expect(delegated.statusCode).toBe(200);
    expect(delegated.json()).toMatchObject({ manager: CHIEF, ceiling_holder: CHIEF });
    expect(f.store.read_events_after(chat, 0).map((row) => row.payload)).toEqual([
      { kind: 'ticket_created', ticket_id: child.json().id, title: handoff.title },
      { kind: 'ticket_created', ticket_id: delegated.json().id, title: handoff.title },
    ]);
  } finally {
    await app.close();
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});
