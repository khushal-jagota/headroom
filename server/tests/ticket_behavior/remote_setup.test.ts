/** A Worker setup on another machine, as the rail shows it.
 *
 * Distinct risk: the rail shows "Setting up" from the stored navigation record of the Ticket, and
 * only `apply()` marks that record now. The setup ends when its start command settles, a write
 * of the executor mailbox, so a missed mark leaves "Setting up" on the rail after the Worker
 * runs. This case runs the server's real executor endpoint, machine code's own reports and the
 * real navigation commit step. The world of `driver.ts` runs Workers on local scripted children
 * and has no other machine, so this case builds its own. */
import { dirname } from 'node:path';
import { expect, test } from 'vitest';
import type { Database } from '../../core/database/contracts.ts';
import { TestClock } from '../../core/clock.ts';
import { ChangeSignal } from '../../core/changes/index.ts';
import { SignalPublicationCoordinator } from '../../conversation/publication/coordinator.ts';
import { HomeExecutorRegistry } from '../../executor/registry.ts';
import { PROTOCOL_VERSION, SPOOL_FORMAT_VERSION } from '../../execution_configuration.ts';
import { ORIGINAL_MAC_MACHINE_ID } from '../../execution_identity.ts';
import { createSignalNavigationRuntime } from '../../navigation/index.ts';
import { configure_conversation_start, worker_resolve } from '../../runtime/conversation_start.ts';
import { link_ticket_conversation } from '../../tickets/testing/conversation_link.ts';
import { add_work_attention } from '../../work_attention.ts';
import { create, fixture, fixture_path, now } from '../ticket_fixture.ts';

/** The Ticket fixture with the real Signal producer and navigation commit steps. */
function home(): Database {
  let producer: SignalPublicationCoordinator | undefined;
  let navigation: ReturnType<typeof createSignalNavigationRuntime> | undefined;
  const database = fixture({
    commitSteps: [
      (tx) => producer?.finalize_signal(tx),
      (tx) => navigation?.navigationCommitStep(tx),
    ],
  });
  database.write((tx) => {
    tx.run("INSERT INTO navigation_meta VALUES(1,'source',7,'view-epoch',0)");
    tx.run('INSERT INTO chief_page(singleton) VALUES(1)');
  });
  producer = new SignalPublicationCoordinator({ database, require_runtime_ownership: () => {} });
  producer.bind_runtime(() => null);
  producer.initialize();
  navigation = createSignalNavigationRuntime(producer);
  navigation.attach();
  return database;
}

/** What the rail shows about the Ticket's setup, from its stored navigation record. */
function rail_setup(database: Database, ticket_id: string): unknown {
  return database.read(
    (sql) =>
      JSON.parse(
        sql.get<{ value: string }>(
          "SELECT value FROM navigation_records WHERE kind='ticket' AND id=?",
          [ticket_id],
        )!.value,
      ).worker_setup ?? null,
  );
}
async function agent_state(database: Database, ticket_id: string): Promise<unknown> {
  const rows: Record<string, unknown>[] = [{ id: ticket_id }];
  await add_work_attention(database, rows);
  return rows[0]!.agent_state;
}

test('a finished remote start leaves no "Setting up" on the rail', async () => {
  const database = home();
  const db_path = fixture_path(database);
  configure_conversation_start(database, { db_path, workspace_root: dirname(db_path) });
  const registry = new HomeExecutorRegistry(
    database,
    new TestClock(new Date(now * 1000).toISOString()),
    {
      db_path,
      changes: new ChangeSignal(),
      media_signal: new AbortController().signal,
      original_enabled: true,
    },
  );
  database.read((sql) => registry.load(sql));
  const machine = registry.get(ORIGINAL_MAC_MACHINE_ID)!;
  const identity = {
    protocol_version: PROTOCOL_VERSION,
    application_revision: 'synthetic',
    spool_format_version: SPOOL_FORMAT_VERSION,
    executor_incarnation: '11111111-1111-4111-8111-111111111111',
    connection_generation: 1,
  };
  await machine.presence.accept_lease({
    identity,
    process_id: 123,
    mac_wall_clock_ms: Date.now(),
    queue_depth: 0,
    oldest_item_age_ms: null,
    waiting_conversations: [],
    waiting_conversations_truncated: false,
    working_turns: [],
    admission_stopped: false,
    cleanup_uncertainties: [],
    driver_kinds: ['codex'],
  });
  const ticket = create(database, { machine_id: ORIGINAL_MAC_MACHINE_ID });

  // The home starts the Worker on the other machine.
  const values = worker_resolve(database, ticket);
  const start = { ...values, conversation_id: 'conv_remote' };
  database.write((tx) => {
    tx.run(
      "INSERT INTO conversations(conversation_id,backend_key,model,workspace_folder,workspace_path_policy,access,created_at) VALUES('conv_remote','codex','model','/','executor_default','full',?)",
      [now],
    );
    link_ticket_conversation(tx, ticket.id, 'conv_remote', now);
  });
  const child = machine.runs.create({
    resolved_start: start as never,
    event_sink: { async report() {} },
    message_files: null as never,
  });
  await child.start(start as never, { vendor_session_cursor: null });
  const { command_id, reference } = database.read((sql) => {
    const row = sql.get<{ command_id: string; command_json: string }>(
      "SELECT command_id,command_json FROM executor_commands WHERE conversation_id='conv_remote' AND operation='start'",
    )!;
    return {
      command_id: row.command_id,
      reference: (JSON.parse(row.command_json) as { child_command: { child: never } }).child_command
        .child,
    };
  });

  // Machine code prepares the workspace and launches the agent: the rail shows the setup.
  await machine.report_worker_setup(identity, { child: reference, step: 'preparing_workspace' });
  expect(rail_setup(database, ticket.id)).toMatchObject({ step: 'preparing_workspace' });
  await machine.report_worker_setup(identity, { child: reference, step: 'starting_worker' });
  expect(rail_setup(database, ticket.id)).toMatchObject({ step: 'starting_worker' });
  expect(await agent_state(database, ticket.id)).toBe('setting_up');

  // Machine code reports the start's outcome: the setup is over, on the rail too.
  await machine.record_outcomes(identity, {
    outcomes: [
      {
        command_id,
        child_outcome: { command_id, child: reference, disposition: 'refused', result: {} },
        model_list: null,
      },
    ],
  });
  expect(
    database.read((sql) =>
      sql.get('SELECT state FROM executor_commands WHERE command_id=?', [command_id]),
    ),
  ).toEqual({ state: 'finished' });
  expect(rail_setup(database, ticket.id)).toBeNull();
  expect(await agent_state(database, ticket.id)).not.toBe('setting_up');
});
