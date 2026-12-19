/** Shared synthetic native setup and real-store custody for the Mac direct proofs. */
import { mkdirSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { WorkerSupervisionRuntime } from '../../../worker_supervision/runtime.ts';
import { read_cleanup_commands } from '../cleanup_reconciliation.ts';
import type { CleanupReconciliationDependencies } from '../cleanup_contracts.ts';
import assert from 'node:assert/strict';
import type { StopOptions } from '../../../lifecycle/contracts.ts';
import type { ConversationMessageFiles } from '../../../conversation/message_files.ts';
import { decode_json, encode_value } from '../../protocol.ts';
import type { MailboxCommand, QueuedEnvelope } from '../../wire.generated.ts';
import type { MachineNativeChildrenOptions } from '../runner/contracts.ts';
import { OutboxStore } from '../storage/outbox.ts';
import { open_command_journal } from '../storage/journal.ts';
import type { AsyncCommandJournal } from '../storage/journal_contracts.ts';
import { read_canonical_body } from '../mailbox/poll.ts';
import { observe_shutdown } from '../../../conversation/shutdown.ts';
import { Deferred } from '../../../core/deferred.ts';
import { FifoLock } from '../../../conversation/runtime/state.ts';
import type { MachineRunnerOptions } from '../runner/lifecycle_contracts.ts';

const unexpected_workspace_operation = (): never => {
  throw new Error('Workspace operations are outside this fixture');
};
export const unexpected_workspaces: Pick<
  MachineRunnerOptions,
  | 'workspace_git'
  | 'register_workspace'
  | 'report_worker_setup'
  | 'retire_workspace'
  | 'check_workspace'
> = {
  workspace_git: {
    environment: {},
    children: {
      signal: new AbortController().signal,
      spawn: unexpected_workspace_operation,
      seal() {},
      async settled() {},
    },
  },
  register_workspace: async () => unexpected_workspace_operation(),
  // Every start reports its setup steps; this fixture discards them.
  report_worker_setup: async () => {},
  check_workspace: async () => unexpected_workspace_operation(),
  retire_workspace: async () => unexpected_workspace_operation(),
};

export const gate = () => new Deferred<void>();

export function native_fixture_options(
  input: Pick<
    MachineNativeChildrenOptions,
    'paths' | 'workspace_home' | 'factory' | 'on_failure' | 'native_skill_home'
  > & { snapshot_directory: string },
): Omit<MachineNativeChildrenOptions, 'event_sink'> {
  return {
    paths: input.paths,
    workspace_home: input.workspace_home,
    workspace_lock: new FifoLock(),
    workspace_git: unexpected_workspaces.workspace_git,
    register_workspace: unexpected_workspaces.register_workspace,
    report_worker_setup: unexpected_workspaces.report_worker_setup,
    factory: input.factory,
    on_failure: input.on_failure,
    native_skill_home: input.native_skill_home,
    message_files: null as unknown as ConversationMessageFiles,
    files: {
      async open_directory(path, options) {
        if (options?.create) mkdirSync(path, { recursive: true });
        else if (!statSync(path).isDirectory()) throw new Error('Expected a directory');
        return { id: 0 };
      },
      async close_directory() {},
    },
    skills: {
      async install_native_skill_snapshot() {
        return input.snapshot_directory;
      },
      async stop() {},
      async settled() {},
    },
    worker_cleanup: {
      async refresh() {},
      uncertain: () => false,
    },
  };
}

/** Synthetic natives grant no signal authority. The real journal still supplies source history. */
export function fixture_cleanup_dependencies(
  journal: AsyncCommandJournal,
): CleanupReconciliationDependencies {
  const unexpected = (): never => {
    throw new Error('Synthetic cleanup cannot inspect or signal a real process');
  };
  return {
    runtime: new WorkerSupervisionRuntime({
      primitives: {
        owns_isolated_session_members: false,
        requires_containment: false,
        host_boot: unexpected,
        snapshot: unexpected,
        is_absent: unexpected,
        signal: unexpected,
        prepare_launch: unexpected,
      },
    }),
    read_commands: read_cleanup_commands(journal),
    inspect_legacy: unexpected,
    files: {
      async read_runtime_record(path) {
        try {
          return await readFile(path, 'utf8');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
          throw error;
        }
      },
      atomic_runtime_record: unexpected,
      remove_runtime_record: unexpected,
    },
  };
}

export interface FixtureStores {
  store: OutboxStore;
  journal: AsyncCommandJournal;
}
type Cleanup = Pick<AsyncCommandJournal, 'stop' | 'settled'>;
export async function close_fixture_owners(
  owners: readonly Cleanup[],
  options: StopOptions,
  bounded_startup = false,
): Promise<void> {
  const errors: unknown[] = [];
  // The journal is first: its actual sidecar must join before the spool parent closes.
  for (const owner of owners) {
    let actually_joined = false;
    const actual = Promise.resolve()
      .then(() => owner.settled())
      .finally(() => {
        actually_joined = true;
      });
    const joined = await Promise.allSettled([
      Promise.resolve().then(() => owner.stop(options)),
      bounded_startup
        ? observe_shutdown(actual, options, 'Fixture startup cleanup remains unfinished.')
        : actual,
    ]);
    for (const result of joined) if (result.status === 'rejected') errors.push(result.reason);
    // A retained journal may need another stop attempt. Keep its parent open for that retry.
    if (!actually_joined) break;
  }
  if (errors.length) throw new AggregateError(errors, 'Fixture resource cleanup failed.');
}

export async function open_fixture_stores(
  spool_root: string,
  now_ms: number,
  on_failure: (error: Error) => void,
  options: StopOptions,
): Promise<FixtureStores> {
  let store: OutboxStore | undefined;
  try {
    store = await OutboxStore.open(
      spool_root,
      {
        monotonic: () => 100,
        now_ns: () => BigInt(now_ms) * 1_000_000n,
      },
      options,
      on_failure,
    );
    const journal = await open_command_journal(
      store,
      'inc',
      {
        outputs_module: new URL('../runner/logic/outcomes.ts', import.meta.url),
        now_ms: () => now_ms,
        on_failure,
      },
      options,
    );
    return { store, journal };
  } catch (error) {
    // The spool registers its journal before initialization and owns that join,
    // including failed opens. Keep its original cleanup and lock capabilities.
    const cleanup = store ?? (error as { cleanup?: Cleanup } | null)?.cleanup;
    if (!cleanup) throw error;
    try {
      await close_fixture_owners([cleanup], options, true);
    } catch (failure) {
      throw Object.assign(new AggregateError([error, failure], 'Fixture stores did not open.'), {
        cleanup,
      });
    }
    throw error;
  }
}

export function close_fixture_stores(stores: FixtureStores, options: StopOptions): Promise<void> {
  return close_fixture_owners([stores.store], options);
}

export async function record_commands(
  journal: AsyncCommandJournal,
  commands: readonly MailboxCommand[],
): Promise<void> {
  const cursor = await journal.record_poll_reply(
    JSON.stringify(encode_value({ commands }, 'MailboxPollReply')),
    'inc',
    0,
  );
  try {
    for await (const row of cursor) await read_canonical_body(row.command);
  } finally {
    await cursor.close();
  }
}

export function pending_envelopes(store: OutboxStore): QueuedEnvelope[] {
  const rows = store.pending();
  assert.match(store.sender_id, /^[a-f0-9]{32}$/);
  assert.equal(new Set(rows.map((row) => row.submission_id)).size, rows.length);
  return rows.map((row, index) => {
    const stored = decode_json(row.payload_json, 'JsonObject');
    const random_event = row.kind === 'backend_event' && /^[a-f0-9]{32}$/.test(row.submission_id);
    return decode_json(
      JSON.stringify({
        sender_id: '<sender>',
        sequence: row.sequence,
        conversation_id: row.conversation_id,
        submission_id: random_event ? 'event_' + index : row.submission_id,
        kind: row.kind,
        payload: stored.payload,
        file_dependencies: stored.files,
      }),
      'QueuedEnvelope',
    );
  });
}
