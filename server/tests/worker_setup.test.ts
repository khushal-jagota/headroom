// Risk: a Ticket whose Worker is setting up reads idle, so a supervisor restarts a healthy
// start (19 November). Gap: no test proves that setup opens, moves and closes on Home and on
// another machine, that every surface reads it, or that restart-worker refuses it.
// Reuses ticket_fixture, the bare-remote pattern from project_repository.test.ts and its
// standalone MachineRuns start; no provider process starts.
import { dirname } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { configure_conversation_start, worker_resolve } from '../runtime/conversation_start.ts';
import { OWNER, PlannerError } from '../core/contracts.ts';
import type { Database } from '../core/database/contracts.ts';
import { TestClock } from '../core/clock.ts';
import { ChangeSignal } from '../core/changes/index.ts';
import { HomeExecutorRegistry } from '../executor/registry.ts';
import { withdraw } from '../executor/data/mailbox.ts';
import { CommandSettlementReason } from '../executor/contracts.ts';
import { PROTOCOL_VERSION, SPOOL_FORMAT_VERSION } from '../execution_configuration.ts';
import { ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { require_restartable } from '../tickets/worker_restart.ts';
import { WORKER_SETUP_RESTART_REFUSAL_SECONDS } from '../ticket_workspaces/worker_setup.ts';
import { add_work_attention } from '../work_attention.ts';
import { SignalPublicationCoordinator } from '../conversation/publication/coordinator.ts';
import { createSignalNavigationRuntime } from '../navigation/index.ts';
import { create, fixture, fixture_path, manager, now } from './ticket_fixture.ts';

import { read_operations } from '../work_moves/operations.ts';
import type { WorkMoveOperation, WorkMoveOwner } from '../work_moves/contracts.ts';

// Risk: new move phases depend on authenticated executor reports, including supervisors.
// Reuse this connected executor fixture instead of a second host.
function seed_move(database: Database, owner: WorkMoveOwner, conversation_id: string): void {
  const operation: WorkMoveOperation = {
    operation_id: conversation_id,
    machine_id: ORIGINAL_MAC_MACHINE_ID,
    everything: false,
    started_at_ms: now * 1000,
    finished_at_ms: null,
    items: [
      {
        owner,
        title: 'Move proof',
        conversation_id,
        phase: 'queued',
        phases: [{ phase: 'queued', started_at_ms: now * 1000, finished_at_ms: null }],
        result: null,
      },
    ],
  };
  database.write((tx) =>
    tx.run('INSERT OR REPLACE INTO work_move_operations VALUES(?,?,?,?)', [
      operation.operation_id,
      operation.started_at_ms,
      null,
      JSON.stringify(operation),
    ]),
  );
}
function move_phase(database: Database, conversation_id: string) {
  return database.read(
    (sql) =>
      read_operations(sql).find((operation) => operation.operation_id === conversation_id)!
        .items[0]!.phase,
  );
}

/** The Ticket fixture with the real producer and navigation commit steps, as in navigation_totals. */
function navigated_fixture(): Database {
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

const setup_row = (database: Database, ticket_id: string) =>
  database.read((sql) =>
    sql.get<Record<string, unknown>>('SELECT * FROM ticket_worker_setups WHERE ticket_id=?', [
      ticket_id,
    ]),
  ) ?? null;
const navigation_setup = (database: Database, ticket_id: string) =>
  database.read((sql) => {
    const row = sql.get<{ value: string }>(
      "SELECT value FROM navigation_records WHERE kind='ticket' AND id=?",
      [ticket_id],
    );
    return (JSON.parse(row!.value) as { worker_setup?: unknown }).worker_setup;
  });
async function attention(database: Database, ticket_id: string) {
  const rows: Record<string, unknown>[] = [{ id: ticket_id }];
  await add_work_attention(database, rows);
  return { agent_state: rows[0]!.agent_state, worker_setup: rows[0]!.worker_setup };
}
// Restart Worker reads the wall clock: one minute after the fixture's setups began.
afterEach(() => vi.restoreAllMocks());
const one_minute_into_setup = () => vi.spyOn(Date, 'now').mockReturnValue((now + 60) * 1000);
function restart_refusal(database: Database, ticket_id: string): string | null {
  try {
    database.read((sql) => require_restartable(sql, OWNER, ticket_id));
    return null;
  } catch (error) {
    if (!(error instanceof PlannerError)) throw error;
    return error.message;
  }
}
test('Restart Worker refuses a setup only within its bound, so a stuck setup cannot block it', async () => {
  const database = navigated_fixture();
  const ticket = create(database);
  database.write((tx) =>
    tx.run("INSERT INTO ticket_worker_setups VALUES(?,'conv_stuck',?,'preparing_workspace',?)", [
      ticket.id,
      ORIGINAL_MAC_MACHINE_ID,
      now,
    ]),
  );
  vi.spyOn(Date, 'now').mockReturnValue((now + WORKER_SETUP_RESTART_REFUSAL_SECONDS - 1) * 1000);
  expect(restart_refusal(database, ticket.id)).toMatch(/^Still setting up since/);
  vi.spyOn(Date, 'now').mockReturnValue((now + WORKER_SETUP_RESTART_REFUSAL_SECONDS) * 1000);
  expect(restart_refusal(database, ticket.id) ?? '').not.toMatch(/Still setting up/);
});

test('Another machine declares its setup while its start is open, and a withdrawn start closes it', async () => {
  const database = navigated_fixture();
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
  const endpoint = registry.get(ORIGINAL_MAC_MACHINE_ID)!;
  const identity = {
    protocol_version: PROTOCOL_VERSION,
    application_revision: 'synthetic',
    spool_format_version: SPOOL_FORMAT_VERSION,
    executor_incarnation: '11111111-1111-4111-8111-111111111111',
    connection_generation: 1,
  };
  await endpoint.presence.accept_lease({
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
    manager_workspace_handoff: true,
  });
  const ticket = create(database, { machine_id: ORIGINAL_MAC_MACHINE_ID });
  one_minute_into_setup();
  try {
    // The home withdraws each start. Every settlement path of the mailbox closes the setup the
    // same way; the behavior case `remote_setup` follows a finished start onto the rail.
    for (const index of [0, 1]) {
      const conversation_id = `conv_remote_${index}`;
      const values = worker_resolve(database, ticket);
      const start = {
        conversation_id,
        backend_key: values.backend_key,
        model: values.model,
        reasoning_effort: values.reasoning_effort,
        role_materials: values.role_materials,
        workspace_folder: values.workspace_folder,
        workspace_path_policy: values.workspace_path_policy,
        access: values.access,
      };
      database.write((tx) => {
        tx.run(
          "INSERT INTO conversations(conversation_id,backend_key,model,workspace_folder,workspace_path_policy,access,created_at) VALUES(?,'codex','model','/','executor_default','full',?)",
          [conversation_id, now],
        );
        tx.run('UPDATE tickets SET conversation_id=? WHERE id=?', [conversation_id, ticket.id]);
      });
      const child = endpoint.runs.create({
        resolved_start: start as never,
        event_sink: { async report() {} },
        message_files: null as never,
      });
      await child.start(start as never, { vendor_session_cursor: null });
      const reference = database.read((sql) => {
        const row = sql.get<{ command_json: string }>(
          "SELECT command_json FROM executor_commands WHERE conversation_id=? AND operation='start'",
          [conversation_id],
        )!;
        return (JSON.parse(row.command_json) as { child_command: { child: never } }).child_command
          .child;
      });

      seed_move(database, { kind: 'ticket', id: ticket.id }, conversation_id);
      await endpoint.report_worker_setup(identity, {
        child: reference,
        step: 'preparing_workspace',
      });
      expect(move_phase(database, conversation_id)).toBe('recovering');
      expect(setup_row(database, ticket.id)).toMatchObject({
        conversation_id,
        machine_id: ORIGINAL_MAC_MACHINE_ID,
        step: 'preparing_workspace',
      });
      expect((await attention(database, ticket.id)).agent_state).toBe('setting_up');
      expect(restart_refusal(database, ticket.id)).toMatch(/^Still setting up since .* UTC$/);
      await endpoint.report_worker_setup(identity, { child: reference, step: 'starting_worker' });
      expect(navigation_setup(database, ticket.id)).toMatchObject({ step: 'starting_worker' });
      expect(move_phase(database, conversation_id)).toBe('starting');
      // Even an open command cannot advance a move after its conversation is replaced.
      seed_move(database, { kind: 'ticket', id: ticket.id }, conversation_id);
      database.write((tx) =>
        tx.run('UPDATE tickets SET conversation_id=NULL WHERE id=?', [ticket.id]),
      );
      await endpoint.report_worker_setup(identity, { child: reference, step: 'starting_worker' });
      expect(move_phase(database, conversation_id)).toBe('queued');
      database.write((tx) =>
        tx.run('UPDATE tickets SET conversation_id=? WHERE id=?', [conversation_id, ticket.id]),
      );

      const command_id = database.read(
        (sql) =>
          sql.get<{ command_id: string }>(
            "SELECT command_id FROM executor_commands WHERE conversation_id=? AND operation='start'",
            [conversation_id],
          )!.command_id,
      );
      database.write((tx) =>
        withdraw(tx, command_id, CommandSettlementReason.delivery_withdrawn, Date.now()),
      );
      expect(
        database.read((sql) =>
          sql.get('SELECT state FROM executor_commands WHERE command_id=?', [command_id]),
        ),
      ).toEqual({ state: 'withdrawn' });
      expect(setup_row(database, ticket.id)).toBeNull();
      expect(navigation_setup(database, ticket.id)).toBeNull();
      // A report that arrives after the start settled declares nothing.
      await endpoint.report_worker_setup(identity, { child: reference, step: 'starting_worker' });
      expect(setup_row(database, ticket.id)).toBeNull();
      expect(move_phase(database, conversation_id)).toBe('queued');
    }
    const manager_id = manager(database, 'Move setup proof');
    for (const owner of [
      { kind: 'chief' as const },
      { kind: 'manager' as const, id: manager_id },
    ]) {
      const conversation_id = `conv_move_${owner.kind}`;
      const key = owner.kind === 'chief' ? 'chief_of_staff' : `manager_${owner.id}`;
      database.write((tx) => {
        tx.run(
          "INSERT INTO conversations(conversation_id,backend_key,model,workspace_folder,workspace_path_policy,access,created_at) VALUES(?,'codex','model','/','executor_default','full',?)",
          [conversation_id, now],
        );
        tx.run(
          'INSERT INTO agents(agent_key,conversation_id,machine_id) VALUES(?,?,?) ON CONFLICT(agent_key) DO UPDATE SET conversation_id=excluded.conversation_id,machine_id=excluded.machine_id',
          [key, conversation_id, ORIGINAL_MAC_MACHINE_ID],
        );
      });
      const values = worker_resolve(database, ticket);
      const start = {
        ...values,
        conversation_id,
        role_materials: {
          ...values.role_materials,
          identity_environment_variables: [
            ['PLAN_ACTOR', owner.kind],
            ...(owner.kind === 'manager' ? [['PLAN_MANAGER_ID', owner.id]] : []),
          ],
        },
      };
      const child = endpoint.runs.create({
        resolved_start: start as never,
        event_sink: { async report() {} },
        message_files: null as never,
      });
      await child.start(start as never, { vendor_session_cursor: null });
      const reference = database.read(
        (sql) =>
          JSON.parse(
            sql.get<{ command_json: string }>(
              "SELECT command_json FROM executor_commands WHERE conversation_id=? AND operation='start'",
              [conversation_id],
            )!.command_json,
          ).child_command.child,
      );
      seed_move(database, owner, conversation_id);
      await endpoint.report_worker_setup(identity, {
        child: reference,
        step: 'preparing_workspace',
      });
      expect(move_phase(database, conversation_id)).toBe('recovering');
      await endpoint.report_worker_setup(identity, { child: reference, step: 'starting_worker' });
      expect(move_phase(database, conversation_id)).toBe('starting');
      expect(database.read((sql) => sql.all('SELECT * FROM ticket_worker_setups'))).toEqual([]);
      seed_move(database, owner, conversation_id);
      database.write((tx) =>
        tx.run('UPDATE agents SET conversation_id=NULL WHERE agent_key=?', [key]),
      );
      await endpoint.report_worker_setup(identity, { child: reference, step: 'starting_worker' });
      expect(move_phase(database, conversation_id)).toBe('queued');
    }
  } finally {
    await registry.stop({ deadline: performance.now() / 1000 + 2 });
  }
});
