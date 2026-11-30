/** Gap: a retained assignment can outlive its start journal and process record.
 * Prove stop-only evidence through the real journal and runner command door.
 * No provider, process, or HTTP listener is required for this boundary.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { ChildCommand, ChildReference } from '../../wire.generated.ts';
import { ExecutorPaths } from '../configuration.ts';
import {
  close_fixture_stores,
  fixture_cleanup_dependencies,
  native_fixture_options,
  open_fixture_stores,
  record_commands,
  unexpected_workspaces,
} from '../testing/runner_fixture.ts';
import { snapshot_cleanup } from '../cleanup_reconciliation.ts';
import { MachineRunner } from './index.ts';

const stop_options = () => ({ deadline: performance.now() / 1000 + 10 });

test('stop-only journal evidence releases only the exact source and uncertainty stays blocked', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stopped-cleanup-'));
  const failures: Error[] = [];
  const stores = await open_fixture_stores(
    join(root, 'spool'),
    100,
    (e) => failures.push(e),
    stop_options(),
  );
  const paths = new ExecutorPaths(join(root, 'executor'));
  const cleanup = fixture_cleanup_dependencies(stores.journal);
  const runner = new MachineRunner({
    ...unexpected_workspaces,
    incarnation: 'inc',
    journal: stores.journal,
    outbox: stores.store,
    cleanup,
    now_ms: () => 100,
    live: null,
    inputs: {
      async download_inputs() {
        throw new Error('No inputs belong to cleanup');
      },
    },
    native: native_fixture_options({
      paths,
      workspace_home: root,
      native_skill_home: () => ({ path: root, skills_directory: 'skills' }),
      snapshot_directory: root,
      on_failure: (error) => failures.push(error),
      factory: () => () => {
        throw new Error('No provider belongs to cleanup');
      },
    }),
  });
  let sequence = 0;
  const run = async (command: ChildCommand) => {
    await record_commands(stores.journal, [
      {
        command_id: command.command_id,
        command_sequence: ++sequence,
        created_at_vps_ms: 100,
        child_command: command,
      },
    ]);
    return runner.run(command, new AbortController().signal);
  };
  const source: ChildReference = {
    executor_incarnation: 'old-inc',
    child_id: 'old-child',
    conversation_id: 'old-conversation',
  };
  const recheck = (id: string, reference = source): ChildCommand => ({
    command_id: id,
    child: { executor_incarnation: 'inc', child_id: 'control', conversation_id: 'control' },
    turn: null,
    operation: 'recheck_cleanup',
    arguments: { kind: 'recheck_cleanup', source: reference, ticket_id: 't_one' },
  });
  try {
    expect((await snapshot_cleanup(paths, cleanup, { ticket_id: 't_one' })).sources).toEqual([]);
    expect(await run(recheck('before-stop'))).toMatchObject({
      disposition: 'uncertain',
      result: { complete: false },
    });
    // Stop reaches an empty native owner. The retained assignment still names its exact identity.
    expect(
      await run({
        command_id: 'stop',
        child: { ...source, executor_incarnation: 'inc' },
        turn: null,
        operation: 'stop',
        arguments: { kind: 'stop' },
      }),
    ).toMatchObject({ disposition: 'succeeded' });
    const stopped = { ...source, executor_incarnation: 'inc' };
    expect((await snapshot_cleanup(paths, cleanup, { ticket_id: 't_one' })).sources).toEqual([]);
    expect(await run(recheck('after-stop', stopped))).toMatchObject({
      disposition: 'succeeded',
      result: { complete: true },
    });
    for (const key of ['executor_incarnation', 'child_id', 'conversation_id'] as const) {
      expect(await run(recheck(`mismatch-${key}`, { ...stopped, [key]: 'other' }))).toMatchObject({
        disposition: 'uncertain',
        result: { complete: false },
      });
    }
    const unresolved: ChildCommand = {
      command_id: 'uncertain-stop',
      child: { executor_incarnation: 'inc', child_id: 'unresolved', conversation_id: 'unresolved' },
      turn: null,
      operation: 'stop',
      arguments: { kind: 'stop' },
    };
    await record_commands(stores.journal, [
      {
        command_id: unresolved.command_id,
        command_sequence: ++sequence,
        created_at_vps_ms: 100,
        child_command: unresolved,
      },
    ]);
    await stores.journal.finish(
      unresolved.command_id,
      JSON.stringify({
        command_id: unresolved.command_id,
        child_outcome: {
          command_id: unresolved.command_id,
          child: unresolved.child,
          disposition: 'uncertain',
          result: { reason: 'native cleanup unresolved' },
        },
      }),
      false,
    );
    expect(await run(recheck('after-uncertain-stop', unresolved.child))).toMatchObject({
      disposition: 'uncertain',
      result: { complete: false },
    });
    expect(failures).toEqual([]);
  } finally {
    await runner.stop(stop_options());
    await runner.settled();
    await close_fixture_stores(stores, stop_options());
    await rm(root, { recursive: true, force: true });
  }
});
