// Risk: machine code adopts a Ticket folder that the server registered before the switch, and
// retires it while an old local process of that Ticket can still write in it. Gap: no test
// covers the server's answer to machine code's retirement request. Reuses ticket_fixture and
// the registry and lease of worker_setup.test.ts; no provider process starts.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { FifoLock } from '../conversation/runtime/state.ts';
import { RETENTION_SECONDS } from '../ticket_workspaces/contracts.ts';
import { ExecutorPaths } from './machine/configuration.ts';
import { MachineWorkspaceCleanup } from './machine/runner/workspaces.ts';
import { unexpected_workspaces } from './machine/testing/runner_fixture.ts';
import { tmpdir } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { TestClock } from '../core/clock.ts';
import { ChangeSignal } from '../core/changes/index.ts';
import { PROTOCOL_VERSION, SPOOL_FORMAT_VERSION } from '../execution_configuration.ts';
import { HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { OWNER } from '../core/contracts.ts';
import { apply } from '../tickets/core/apply.ts';
import {
  read_workspace_states_for_tickets,
  register_workspace,
} from '../ticket_workspaces/data.ts';
import {
  read_workspace_identity,
  retire_workspace,
  workspace_identity,
} from '../ticket_workspaces/filesystem.ts';
import { create, fixture, fixture_path, now } from '../tests/ticket_fixture.ts';
import { accept_lease_in_transaction } from './home_presence_store.ts';
import { HomeExecutorRegistry } from './registry.ts';

const identity = {
  protocol_version: PROTOCOL_VERSION,
  application_revision: 'synthetic',
  spool_format_version: SPOOL_FORMAT_VERSION,
  executor_incarnation: '11111111-1111-4111-8111-111111111111',
  connection_generation: 1,
};

async function machine_code_endpoint() {
  const database = fixture();
  const registry = new HomeExecutorRegistry(
    database,
    new TestClock(new Date(now * 1000).toISOString()),
    {
      db_path: fixture_path(database),
      changes: new ChangeSignal(),
      media_signal: new AbortController().signal,
      original_enabled: true,
    },
  );
  database.read((sql) => registry.load(sql));
  const endpoint = registry.get(ORIGINAL_MAC_MACHINE_ID)!;
  const lease = {
    simulator_public_key: 'first public key',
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
  };
  await endpoint.presence.accept_lease(lease);
  const ticket = create(database, { machine_id: ORIGINAL_MAC_MACHINE_ID });
  return { database, registry, endpoint, ticket, lease };
}

test('machine code retires an adopted workspace only after its old process record is retired', async () => {
  const { database, registry, endpoint, ticket, lease } = await machine_code_endpoint();
  const workspace = {
    machine_id: '22222222222242228222222222222222',
    workspace_id: '33333333333343338333333333333333',
  };
  try {
    // A failed trial with no assignments can yield its handoff to the fallback.
    const fallback = { ...lease, simulator_public_key: 'fallback' };
    await endpoint.presence.accept_lease(fallback);
    database.write((tx) => {
      tx.run('UPDATE tickets SET done_at=0 WHERE id=?', [ticket.id]);
      // The server ran this conversation before the switch, and machine code resumed it.
      tx.run(
        "INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,created_at) VALUES('resumed','codex','/','full',0)",
      );
      tx.run(
        "INSERT INTO conversation_child_custody(conversation_id,generation,state) VALUES('resumed','supervised-before-switch','started')",
      );
      tx.run('INSERT INTO ticket_workspace_conversations VALUES(?,?,?,?)', [
        'resumed',
        ticket.id,
        workspace.machine_id,
        workspace.workspace_id,
      ]);
      tx.run(
        "INSERT INTO executor_child_assignments(executor_incarnation,child_id,conversation_id,principal_kind,principal_id,created_at_ms) VALUES(?,'child','resumed','ticket',?,0)",
        [identity.executor_incarnation, ticket.id],
      );
    });
    // A later lease cannot replace the verification key for the original Worker assignment.
    await endpoint.presence.accept_lease({ ...lease, simulator_public_key: 'replacement' });
    const query = { ticket_ids: [ticket.id], simulator_issuer: identity.executor_incarnation };
    expect(
      (await endpoint.workspace_states(identity, { ...query, ticket_ids: ['t_aaaaaaaa'] }))
        .simulator_public_key,
    ).toBeUndefined();
    const state = database.read((sql) => read_workspace_states_for_tickets(sql, [ticket.id]))[0]!;
    expect(await endpoint.retire_workspace(identity, state, workspace)).toEqual({
      authorized: false,
    });
    database.write((tx) =>
      tx.run(
        "UPDATE conversation_child_custody SET state='retired' WHERE conversation_id='resumed'",
      ),
    );
    database.write((tx) =>
      tx.run("INSERT INTO conversation_background_tasks VALUES('resumed','job','Work')"),
    );
    expect(await endpoint.retire_workspace(identity, state, workspace)).toEqual({
      authorized: false,
    });
    database.write((tx) =>
      tx.run("DELETE FROM conversation_background_tasks WHERE conversation_id='resumed'"),
    );
    expect(await endpoint.retire_workspace(identity, state, workspace)).toEqual({
      authorized: true,
    });
    // The next process must recover the original key, even after the Worker has stopped.
    const restarted = { ...identity, executor_incarnation: crypto.randomUUID() };
    database.write((tx) =>
      accept_lease_in_transaction(tx, { ...lease, identity: restarted }, now * 1000),
    );
    expect((await endpoint.workspace_states(restarted, query)).simulator_public_key).toBe(
      fallback.simulator_public_key,
    );
  } finally {
    await registry.stop({ deadline: performance.now() / 1000 + 2 });
  }
});

// Risk: clearing the checkout gives the Ticket folder a new workspace id that the server never
// registered, so the seven-day removal of the rest of the folder is refused forever. Gap: the
// test above asks with the registered id only; nothing asks again after a real checkout-only
// retirement. Reuses its endpoint setup and the real filesystem retirement in a temporary
// directory.
test('the seven-day removal is authorized after clearing the checkout changed the workspace id', async () => {
  const { database, registry, endpoint, ticket } = await machine_code_endpoint();
  const files = mkdtempSync(join(tmpdir(), 'panels-retirement-proof-'));
  try {
    const folder = join(files, 'tickets', ticket.id);
    mkdirSync(join(folder, 'worktree'), { recursive: true });
    const registered = workspace_identity(folder);
    database.write((tx) => {
      tx.run('UPDATE tickets SET done_at=0 WHERE id=?', [ticket.id]);
      tx.run(
        "INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,created_at) VALUES('worker','codex','/','full',0)",
      );
      tx.run(
        "INSERT INTO conversation_child_custody(conversation_id,generation,state) VALUES('worker','first','retired')",
      );
      register_workspace(tx, ticket.id, 'worker', registered);
    });
    const state = database.read((sql) => read_workspace_states_for_tickets(sql, [ticket.id]))[0]!;
    // Until machine code of this machine registers a workspace in this data tree, nothing proves
    // that the folder is on this machine's disk.
    expect(
      await endpoint.retire_workspace(identity, state, {
        ...registered,
        workspace_id: '44444444444444448444444444444444',
      }),
    ).toEqual({ authorized: false });
    database.write((tx) =>
      tx.run(
        "INSERT INTO executor_child_assignments(executor_incarnation,child_id,conversation_id,principal_kind,principal_id,created_at_ms) VALUES(?,'child','worker','ticket',?,0)",
        [identity.executor_incarnation, ticket.id],
      ),
    );
    expect(await endpoint.retire_workspace(identity, state, registered)).toEqual({
      authorized: true,
    });
    const target = await retire_workspace(folder, state, {
      identity: registered,
      retired_root: join(files, '.ticket-retired'),
      checkout_only: true,
      snapshot_ticket_scratch: () => [],
    });
    expect(target).toHaveProperty('path');
    const cleared = read_workspace_identity(folder);
    expect(cleared.machine_id).toBe(registered.machine_id);
    expect(cleared.workspace_id).not.toBe(registered.workspace_id);
    // A process of the folder's earlier checkout still holds back the whole folder.
    database.write((tx) =>
      tx.run(
        "UPDATE conversation_child_custody SET state='started' WHERE conversation_id='worker'",
      ),
    );
    expect(await endpoint.retire_workspace(identity, state, cleared)).toEqual({
      authorized: false,
    });
    database.write((tx) =>
      tx.run(
        "UPDATE conversation_child_custody SET state='retired' WHERE conversation_id='worker'",
      ),
    );
    expect(await endpoint.retire_workspace(identity, state, cleared)).toEqual({
      authorized: true,
    });
  } finally {
    rmSync(files, { recursive: true, force: true });
    await registry.stop({ deadline: performance.now() / 1000 + 2 });
  }
});

// Risk: a Ticket that the server ran before the switch to machine code, and that was then
// deleted, has no owner left on this machine. Its refusal failed the whole state batch, so no
// Ticket folder on VPS 1 was cleaned from 24 Nov 2026, and the retire proof refused its folder
// too. Gap: no test asks for a deleted Ticket's state or retires a server-registered folder.
// Reuses the endpoint setup above.
test('a deleted server-era Ticket reads as deleted without stopping the batch, and its folder is retired', async () => {
  const { database, registry, endpoint, ticket } = await machine_code_endpoint();
  const server_era = create(database, { machine_id: ORIGINAL_MAC_MACHINE_ID });
  const foreign = create(database, { machine_id: HOME_MACHINE_ID });
  // Risk: the home's served copy of another machine's ended Ticket is never answered, so it
  // stays forever. Another machine's live Ticket stays unanswered.
  const foreign_ended = create(database, { machine_id: HOME_MACHINE_ID });
  const data_tree = '55555555555545558555555555555555';
  const paths = new ExecutorPaths(mkdtempSync(join(tmpdir(), 'served-copy-')));
  try {
    database.write((tx) => {
      for (const [conversation_id, ticket_id, workspace_id] of [
        ['machine', ticket.id, '66666666666646668666666666666666'],
        ['server', server_era.id, '88888888888848888888888888888888'],
      ] as const) {
        tx.run(
          "INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,created_at) VALUES(?,'codex','/','full',0)",
          [conversation_id],
        );
        tx.run(
          "INSERT INTO conversation_child_custody(conversation_id,generation,state) VALUES(?,'first','retired')",
          [conversation_id],
        );
        register_workspace(tx, ticket_id, conversation_id, { machine_id: data_tree, workspace_id });
      }
      // Only machine code's own conversation has an executor assignment.
      tx.run(
        "INSERT INTO executor_child_assignments(executor_incarnation,child_id,conversation_id,principal_kind,principal_id,created_at_ms) VALUES(?,'child','machine','ticket',?,0)",
        [identity.executor_incarnation, ticket.id],
      );
      apply(tx, 'delete', server_era.id, { principal: OWNER, now });
      tx.run('UPDATE tickets SET done_at=0 WHERE id=?', [foreign_ended.id]);
    });
    const reply = await endpoint.workspace_states(identity, {
      ticket_ids: [foreign.id, foreign_ended.id, server_era.id, ticket.id],
    });
    expect(reply.states.map(({ ticket_id, deleted }) => [ticket_id, deleted]).sort()).toEqual(
      [
        [foreign_ended.id, false],
        [server_era.id, true],
        [ticket.id, false],
      ].sort(),
    );
    // A served copy has no checkout to lock on the remote machine. Even
    // after the week expires, a fresh read must withhold it while work runs.
    database.write((tx) => {
      tx.run(
        `INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,created_at,identity_environment_variables)
        VALUES('remote','codex','/','full',0,?)`,
        [JSON.stringify([['PLAN_TICKET_ID', foreign_ended.id]])],
      );
      tx.run("INSERT INTO conversation_background_tasks VALUES('remote','job','Work')");
    });
    const check = () => endpoint.workspace_states(identity, { ticket_ids: [foreign_ended.id] });
    const folder = join(paths.ticket_folders, foreign_ended.id, 'artifacts');
    mkdirSync(folder, { recursive: true });
    const evidence = join(folder, 'proof.txt');
    writeFileSync(evidence, 'proof');
    const cleanup = new MachineWorkspaceCleanup({
      ...unexpected_workspaces,
      paths,
      workspace_home: paths.root,
      workspace_lock: new FifoLock(),
      cleanup_refused: () => false,
      check_workspace: async (expected) => isDeepStrictEqual((await check()).states, [expected]),
      native_children: { retained_children: () => [] },
      sources: { count: () => 0, failed: () => false },
      commands: { records: () => [] },
      stop_and_publish: async () => {
        throw new Error('No local Worker owns the served copy');
      },
    });
    expect((await check()).states).toEqual([]);
    await cleanup.cleanup(reply.states, RETENTION_SECONDS);
    expect(readFileSync(evidence, 'utf8')).toBe('proof');
    database.write((tx) =>
      tx.run("DELETE FROM conversation_background_tasks WHERE conversation_id='remote'"),
    );
    expect((await check()).states).toEqual([
      { ticket_id: foreign_ended.id, done_at: 0, deleted: false },
    ]);
    await cleanup.cleanup(reply.states, RETENTION_SECONDS);
    expect(() => readFileSync(evidence)).toThrow(/ENOENT/);
    const state = reply.states.find((item) => item.ticket_id === server_era.id)!;
    expect(state.done_at).toBeNull();
    expect(
      await endpoint.retire_workspace(identity, state, {
        machine_id: data_tree,
        workspace_id: '77777777777747778777777777777777',
      }),
    ).toEqual({ authorized: true });
  } finally {
    rmSync(paths.root, { recursive: true, force: true });
    await registry.stop({ deadline: performance.now() / 1000 + 2 });
  }
});
