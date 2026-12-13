/** Gap: observer cancellation and new-agent cleanup have different durable effects.
 * Reuse the Ticket SQLite fixture and existing fake. No provider or network host.
 */
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { fixture, fixture_path, create, start_step, read, now } from './ticket_fixture.ts';
import { loadConfig } from '../core/config.ts';
import { InMemoryConversationSystem } from '../conversation/in_memory_conversation_system.ts';
import { text_message_content } from '../conversation/message_content.ts';
import {
  ConversationLinkLock,
  configure_conversation_start,
  agent_resolve,
  send_to_agent_conversation,
  send_to_ticket_conversation,
  start_agent_conversation,
  read_agent_conversation,
  worker_workspace,
} from '../runtime/conversation_start.ts';
afterEach(() => vi.restoreAllMocks());
function setup() {
  const db = fixture();
  configure_conversation_start(db, {
    db_path: fixture_path(db),
    workspace_root: dirname(fixture_path(db)),
  });
  const system = new InMemoryConversationSystem();
  const controller = new AbortController();
  let entered!: () => void;
  const sending = new Promise<void>((resolve) => {
    entered = resolve;
  });
  vi.spyOn(system, 'send').mockImplementation(() => {
    entered();
    return new Promise(() => {});
  });
  return { db, system, controller, sending };
}
test.each(['chief', 'manager_synthetic'])(
  'abort of a new %s send kills then unlinks only that conversation',
  async (key) => {
    const { db, system, controller, sending } = setup();
    const kill = system.kill.bind(system);
    vi.spyOn(system, 'kill').mockImplementation(async (id) => {
      expect(read_agent_conversation(db, key)).toBe(id);
      await kill(id);
    });
    const task = send_to_agent_conversation(
      system,
      db,
      key,
      text_message_content('opener'),
      agent_resolve(db),
      {
        conversation_id: null,
        created_conversation_id: 'new_agent',
        sender_label: 'test',
        signal: controller.signal,
      },
    );
    await sending;
    controller.abort();
    await expect(task).rejects.toMatchObject({ name: 'AbortError' });
    expect(system.kill).toHaveBeenCalledWith('new_agent', {
      reason: 'conversation_start_cleanup',
      subsystem: 'conversation_runtime',
    });
    expect(read_agent_conversation(db, key)).toBeNull();
  },
);
test('abort of an existing agent send stops its observer and preserves the link', async () => {
  const { db, system, controller, sending } = setup();
  await start_agent_conversation(system, db, 'chief', agent_resolve(db), {
    conversation_id: 'existing_agent',
  });
  const kill = vi.spyOn(system, 'kill');
  const task = send_to_agent_conversation(
    system,
    db,
    'chief',
    text_message_content('message'),
    null,
    {
      conversation_id: 'existing_agent',
      sender_label: 'test',
      signal: controller.signal,
    },
  );
  await sending;
  controller.abort();
  await expect(task).rejects.toMatchObject({ name: 'AbortError' });
  expect(kill).not.toHaveBeenCalled();
  expect(read_agent_conversation(db, 'chief')).toBe('existing_agent');
});
test('abort of a new Ticket send preserves its source, link, and outstanding attempt', async () => {
  const { db, system, controller, sending } = setup();
  const ticket = create(db);
  start_step(db, ticket.id);
  const kill = vi.spyOn(system, 'kill');
  const task = send_to_ticket_conversation(system, db, ticket.id, text_message_content('opener'), {
    conversation_id: null,
    created_conversation_id: 'new_ticket',
    sender_label: 'test',
    now,
    signal: controller.signal,
  });
  await sending;
  controller.abort();
  await expect(task).rejects.toMatchObject({ name: 'AbortError' });
  expect(kill).not.toHaveBeenCalled();
  expect(read(db, ticket.id)).toMatchObject({
    conversation_id: 'new_ticket',
    step_attempt: expect.objectContaining({ state: 'active' }),
  });
});

// Gap: abort of a queued lock waiter must neither bypass its holder nor stall its successor.
test('an aborted lock waiter releases its slot and the next operation completes after the holder', async () => {
  const lock = new ConversationLinkLock();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const holder = lock.run(() => held);
  const controller = new AbortController();
  const operation = vi.fn(async () => {});
  const waiter = lock.run(operation, controller.signal);
  let successor_entered = false;
  const successor = lock.run(async () => {
    successor_entered = true;
  });
  controller.abort();
  await expect(waiter).rejects.toMatchObject({ name: 'AbortError' });
  expect(operation).not.toHaveBeenCalled();
  expect(successor_entered).toBe(false);
  release();
  await holder;
  await successor;
  expect(successor_entered).toBe(true);
});

// Risk: a machine path absent on the server used to trigger physical setup or local defaults.
// Reuse the in-memory conversation and private database. No process or listener is needed.
test('machine workspace values survive resolution without server folder creation', async () => {
  const { db, system } = setup();
  const machine_path = join(dirname(fixture_path(db)), 'absent-machine-folder');
  const config = loadConfig(join(dirname(fixture_path(db)), 'absent-config.yaml'), {
    PLAN_TEST_MODE: '1',
    PLAN_DB_PATH: fixture_path(db),
    PLAN_WORKSPACE_ROOT: machine_path,
    PLAN_TICKET_SCRATCH_ROOT: machine_path,
  });
  expect(config.workspace_root).toBe(machine_path);
  expect(config.ticket_scratch_root).toBe(machine_path);
  configure_conversation_start(db, { db_path: fixture_path(db), workspace_root: machine_path });
  expect(worker_workspace(db)).toEqual([machine_path, 'absolute']);
  expect(worker_workspace(db, { explicit: machine_path })).toEqual([machine_path, 'absolute']);
  const values = agent_resolve(db, undefined, { workspace_folder: machine_path });
  await start_agent_conversation(system, db, 'chief', values, { conversation_id: 'machine_path' });
  expect(existsSync(machine_path)).toBe(false);
});
