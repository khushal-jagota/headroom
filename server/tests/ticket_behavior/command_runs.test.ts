/** A command run between the home and a Ticket's machine.
 *
 * Distinct risk: a run crosses the real mailbox, the real ordered inbox and the home's one
 * receiver. A repeated delivery must reach the receiver once, a stop must end a run that never
 * left the home, and a machine on previous code must keep its agent work while it refuses runs.
 * The machine side has its own real-process test in `command_runs/machine.test.ts`; this case
 * stands in for machine code with its wire messages. */
import { dirname } from 'node:path';
import { expect, test } from 'vitest';
import { TestClock } from '../../core/clock.ts';
import { ChangeSignal } from '../../core/changes/index.ts';
import type { Database } from '../../core/database/contracts.ts';
import { CommandRunRefused } from '../../command_runs/contracts.ts';
import type { CommandRunEnded, CommandRunRequest } from '../../command_runs/contracts.ts';
import { HomeExecutorRegistry } from '../../executor/registry.ts';
import { PROTOCOL_VERSION, SPOOL_FORMAT_VERSION } from '../../execution_configuration.ts';
import { ORIGINAL_MAC_MACHINE_ID } from '../../execution_identity.ts';
import { configure_conversation_start, worker_resolve } from '../../runtime/conversation_start.ts';
import { link_ticket_conversation } from '../../tickets/testing/conversation_link.ts';
import { create, fixture, fixture_path, now } from '../ticket_fixture.ts';

const identity = {
  protocol_version: PROTOCOL_VERSION,
  application_revision: 'synthetic',
  spool_format_version: SPOOL_FORMAT_VERSION,
  executor_incarnation: '22222222-2222-4222-8222-222222222222',
  connection_generation: 1,
};
/** A home with one machine. `command_runs` is what that machine's code says it supports. */
async function home(command_runs: boolean) {
  const database: Database = fixture();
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
  await lease(machine, identity, command_runs);
  const ticket = create(database, { machine_id: ORIGINAL_MAC_MACHINE_ID });
  const received: CommandRunEnded[] = [];
  return { database, registry, machine, ticket, received };
}
/** A lease from one machine process. Previous machine code sends no `command_runs` field. */
async function lease(
  machine: NonNullable<ReturnType<HomeExecutorRegistry['get']>>,
  current: typeof identity,
  command_runs: boolean,
) {
  await machine.presence.accept_lease({
    identity: current,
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
    ...(command_runs ? { command_runs: true } : {}),
  });
}
function run_request(ticket_id: string, attempt_id: string): CommandRunRequest {
  return {
    attempt_id,
    ticket_id,
    command_text: 'npm test',
    time_limit_seconds: 600,
    context: { stage: 'checks' },
    workspace_repository: null,
  };
}
function result(ticket_id: string, attempt_id: string): CommandRunEnded {
  return {
    attempt_id,
    ticket_id,
    ending: 'exited',
    exit_status: 0,
    output: 'All checks pass.\n',
    output_too_large: false,
    checkout_changed: false,
    run_record: `command-runs/${attempt_id}`,
    detail: null,
    started_at_ms: 1,
    ended_at_ms: 2,
  };
}
/** What the machine takes from its mailbox, without the model list request that every lease adds. */
async function take(machine: ReturnType<HomeExecutorRegistry['get']>, after = 0) {
  const { commands } = await machine!.mailbox.poll(identity, after, 0);
  return commands.filter((command) => command.model_list_request == null);
}
/** Machine code's outbox delivers one result on the run's own stream. */
function deliver(machine: ReturnType<HomeExecutorRegistry['get']>, ended: CommandRunEnded) {
  const conversation_id = `command-run-${ended.attempt_id}`;
  return machine!.inbox.accept_batch(
    conversation_id,
    {
      sender_id: 'machine-sender',
      items: [
        {
          sender_refusal: null,
          envelope: {
            conversation_id,
            sender_id: 'machine-sender',
            sequence: 1,
            submission_id: `command_run_ended_${ended.attempt_id}`,
            kind: 'command_run_ended',
            payload: ended,
            file_dependencies: [],
          },
        },
      ],
    },
    identity,
  );
}

test('a run reaches its machine once, and its result reaches the receiver once', async () => {
  const { registry, machine, ticket, received } = await home(true);
  await registry.send_command_run(ORIGINAL_MAC_MACHINE_ID, run_request(ticket.id, 'a_run'));
  await expect(
    registry.send_command_run(ORIGINAL_MAC_MACHINE_ID, run_request(ticket.id, 'a_run')),
  ).rejects.toMatchObject({ code: 'already_running' });
  const commands = await take(machine);
  expect(commands).toHaveLength(1);
  expect(commands[0]!.command_run_request).toEqual(run_request(ticket.id, 'a_run'));

  // Until the core binds its receiver, the machine keeps the result and sends it again later.
  const early = await deliver(machine, result(ticket.id, 'a_run'));
  expect(early.stop).toMatchObject({ reason: 'retry_later' });
  registry.bind_command_run_receiver((_tx, ended) => received.push(ended));
  expect((await deliver(machine, result(ticket.id, 'a_run'))).stop).toBeNull();
  expect((await deliver(machine, result(ticket.id, 'a_run'))).stop).toBeNull();
  expect(received).toEqual([result(ticket.id, 'a_run')]);

  // A result for a run this machine never got is refused.
  const stranger = await deliver(machine, result(ticket.id, 'a_stranger'));
  expect(stranger.receipts).toMatchObject([{ disposition: 'refused' }]);
  expect(received).toHaveLength(1);
  // A stop after the end changes nothing.
  await registry.stop_command_run(ORIGINAL_MAC_MACHINE_ID, {
    attempt_id: 'a_run',
    ticket_id: ticket.id,
  });
  expect(await take(machine, commands[0]!.command_sequence)).toEqual([]);
});

test('a stop before the machine takes the run ends it as stopped, and a later stop reaches the machine', async () => {
  const { registry, machine, ticket, received } = await home(true);
  registry.bind_command_run_receiver((_tx, ended) => received.push(ended));
  await registry.send_command_run(ORIGINAL_MAC_MACHINE_ID, run_request(ticket.id, 'a_early'));
  await registry.stop_command_run(ORIGINAL_MAC_MACHINE_ID, {
    attempt_id: 'a_early',
    ticket_id: ticket.id,
  });
  expect(received).toMatchObject([{ attempt_id: 'a_early', ending: 'stopped', exit_status: null }]);

  await registry.send_command_run(ORIGINAL_MAC_MACHINE_ID, run_request(ticket.id, 'a_taken'));
  const taken = { commands: await take(machine) };
  expect(taken.commands.map((command) => command.command_run_request?.attempt_id)).toEqual([
    'a_taken',
  ]);
  await registry.stop_command_run(ORIGINAL_MAC_MACHINE_ID, {
    attempt_id: 'a_taken',
    ticket_id: ticket.id,
  });
  const after = taken.commands[0]!.command_sequence;
  expect(await take(machine, after)).toMatchObject([
    { command_run_stop_request: { attempt_id: 'a_taken', ticket_id: ticket.id } },
  ]);
  expect(received).toHaveLength(1);
});

// Manager check: machine code from before command runs keeps its agent work.
test('a machine on previous code refuses only command runs and still gets agent work', async () => {
  const { database, registry, machine, ticket } = await home(false);
  const refused = await registry
    .send_command_run(ORIGINAL_MAC_MACHINE_ID, run_request(ticket.id, 'a_old'))
    .catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(CommandRunRefused);
  expect(refused).toMatchObject({ reason: 'update_machine_code' });
  await expect(
    registry.send_command_run('machine-that-never-joined', run_request(ticket.id, 'a_none')),
  ).rejects.toMatchObject({ reason: 'machine_unknown' });

  // A Worker start goes to the same machine as before.
  const start = { ...worker_resolve(database, ticket), conversation_id: 'conv_old' };
  database.write((tx) => {
    tx.run(
      "INSERT INTO conversations(conversation_id,backend_key,model,workspace_folder,workspace_path_policy,access,created_at) VALUES('conv_old','codex','model','/','executor_default','full',?)",
      [now],
    );
    link_ticket_conversation(tx, ticket.id, 'conv_old', now);
  });
  const child = machine!.runs.create({
    resolved_start: start as never,
    event_sink: { async report() {} },
    message_files: null as never,
  });
  await child.start(start as never, { vendor_session_cursor: null });
  const commands = await take(machine);
  expect(commands).toHaveLength(1);
  expect(commands[0]!.child_command?.operation).toBe('start');
  expect(commands[0]!.command_run_request ?? null).toBeNull();
});

// Risk: a new machine process that never journaled a run, or whose code cannot read one, would
// leave the run with no result for good. The home ends such runs itself.
test('a run that no machine process will report ends at the home as interrupted', async () => {
  const { registry, machine, ticket, received } = await home(true);
  registry.bind_command_run_receiver((_tx, ended) => received.push(ended));
  await registry.send_command_run(ORIGINAL_MAC_MACHINE_ID, run_request(ticket.id, 'a_lost'));
  expect((await take(machine)).map((command) => command.command_run_request?.attempt_id)).toEqual([
    'a_lost',
  ]);
  await registry.send_command_run(ORIGINAL_MAC_MACHINE_ID, run_request(ticket.id, 'a_waiting'));

  // The process that took "a_lost" died before its journal held it. Its successor runs code from
  // before command runs, so it cannot take "a_waiting" either.
  // A replacement drains the agent runs of the old process. This case has none to drain.
  machine!.runs.conversations = {} as never;
  const successor = { ...identity, executor_incarnation: '33333333-3333-4333-8333-333333333333' };
  await lease(machine!, successor, false);
  const { commands } = await machine!.mailbox.poll(successor, 0, 0);
  expect(commands.filter((command) => command.command_run_request != null)).toEqual([]);
  expect(received.map((ended) => [ended.attempt_id, ended.ending])).toEqual([
    ['a_waiting', 'interrupted'],
    ['a_lost', 'interrupted'],
  ]);
});

// Risk: a saved key leaves the home. Today only a command on the home's own machine may read
// one, so a run on any other machine is refused at the home with the reason, whatever it asks.
test('a run on another machine cannot read a key, because keys stay on the home', async () => {
  const { database, registry, machine, ticket } = await home(true);
  await registry.send_command_run(ORIGINAL_MAC_MACHINE_ID, run_request(ticket.id, 'a_run'));
  const read = { attempt_id: 'a_run', ticket_id: ticket.id, name: 'reviewer_api', field: null };
  const name = database.read(
    (sql) =>
      sql.get<{ name: string }>('SELECT name FROM machines WHERE machine_id=?', [
        ORIGINAL_MAC_MACHINE_ID,
      ])!.name,
  );
  await expect(
    machine.command_run_credential(identity, read, `${fixture_path(database)}.key`),
  ).rejects.toMatchObject({
    code: 'agent_forbidden',
    message: `Credentials stay on the home. This Ticket runs on "${name}", so its commands cannot read "reviewer_api".`,
  });
  await expect(
    machine.command_run_credential(
      identity,
      { ...read, attempt_id: 'a_stranger' },
      `${fixture_path(database)}.key`,
    ),
  ).rejects.toMatchObject({ message: 'This machine did not receive that command run.' });
});
