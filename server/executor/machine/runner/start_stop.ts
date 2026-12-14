/** Native starts and stops retain custody independently of command/result retries. */
import { start_session } from '../../../conversation/backends/session.ts';
import { ticket_folder } from '../../../files/logic/ticket_folder.ts';
import type { WorkerSetupReport } from '../../wire.generated.ts';
import { same_reference } from '../../child_reference.ts';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { dirname } from 'node:path';
import {
  BackendSpawnFailed,
  BackendInitializationTimeout,
} from '../../../conversation/backends/contracts.ts';
import { setTimeout as pause } from 'node:timers/promises';
import { BACKEND_START_RETRY_DELAY_SECONDS } from './configuration.ts';
import { FifoLock } from '../../../conversation/runtime/state.ts';
import { observe_shutdown } from '../../../conversation/shutdown.ts';
import { ServerLifecycleError, ShutdownDeadlineExceeded } from '../../../lifecycle/contracts.ts';
import type { StopOptions } from '../../../lifecycle/contracts.ts';
import type { ChildReference, StartRun } from '../../wire.generated.ts';
import { localize_start } from './localization.ts';
import type {
  MachineNativeChildrenContract,
  MachineNativeChildrenOptions,
  MachineRunningChild,
} from './contracts.ts';
import { MachineChildAdmissionRefused, MachinePermissionDenied } from './contracts.ts';
import { remember_model_catalog_failure } from '../../../conversation/backends/catalog_cleanup.ts';
import { workspace_identity } from '../../../ticket_workspaces/filesystem.ts';
import { same_workspace } from './workspaces.ts';
import { child_owner, child_owner_start_key, child_ticket_id } from './logic/child_owner.ts';
import type { MachineChildOwner } from './logic/child_owner.ts';
interface Entry {
  reference: ChildReference;
  owner: MachineChildOwner;
  retiring: boolean;
  stopped: boolean;
  started: boolean;
  checkout?: AbortController;
  child: MachineRunningChild | null;
  start: Promise<MachineRunningChild> | undefined;
  stop: Promise<void> | undefined;
  native_stop: Promise<void> | undefined;
}
export class MachineNativeChildren implements MachineNativeChildrenContract {
  private readonly options: MachineNativeChildrenOptions;
  private readonly entries = new Map<string, Entry>();
  /** Keyed by `child_owner_start_key`, so each Ticket, the Chief and each Manager start alone. */
  private readonly owner_start_locks = new Map<string, { lock: FifoLock; users: number }>();
  private readonly starts = new Set<Promise<MachineRunningChild>>();
  private closed = false;
  private cleanup: Promise<void> | undefined;
  private readonly logged_failures = new Set<unknown>();
  private readonly callback_failures = new Set<unknown>();
  private faulted = false;
  private actual = Promise.withResolvers<void>();
  private actual_failed = false;
  constructor(options: MachineNativeChildrenOptions) {
    this.options = options;
    void this.actual.promise.catch(() => {});
  }
  get admission_stopped(): boolean {
    return this.closed;
  }
  get(child_id: string): MachineRunningChild | null {
    return this.entries.get(child_id)?.child ?? null;
  }
  retained_children(): readonly MachineRunningChild[] {
    return [...this.entries.values()].flatMap((entry) =>
      entry.child === null ? [] : [entry.child],
    );
  }
  healthy_sources(): readonly ChildReference[] {
    return [...this.entries.values()]
      .filter((entry) => entry.started && !entry.retiring)
      .map((entry) => entry.reference);
  }
  is_retiring(child_id: string): boolean {
    return this.entries.get(child_id)?.retiring ?? false;
  }
  authenticate(child_id: string | null, capability: string | null): MachineRunningChild {
    const entry = this.entries.get(child_id ?? ''),
      child = entry?.child;
    const expected = Buffer.from(child?.capability ?? ''),
      supplied = Buffer.from(capability ?? '');
    if (
      !child ||
      entry!.checkout ||
      entry!.retiring ||
      capability === null ||
      supplied.length !== expected.length ||
      !timingSafeEqual(supplied, expected)
    )
      throw new MachinePermissionDenied('unknown executor child capability');
    return child;
  }
  start(
    reference: ChildReference,
    input: StartRun,
    invoking: () => void,
  ): Promise<MachineRunningChild> {
    if (this.closed)
      return Promise.reject(new MachineChildAdmissionRefused('executor is quiescing'));
    const owner = child_owner(input.resolved_start);
    const ticket_id = child_ticket_id(owner);
    const key = child_owner_start_key(owner);
    let holder = this.owner_start_locks.get(key);
    if (!holder) {
      holder = { lock: new FifoLock(), users: 0 };
      this.owner_start_locks.set(key, holder);
    }
    holder.users++;
    const acquired = holder;
    const task = acquired.lock
      .run(async () => {
        if (ticket_id !== null) await this.options.worker_cleanup.refresh(ticket_id);
        for (let attempt = 0; ; attempt++) {
          try {
            return await this.start_admitted(reference, input, invoking, owner);
          } catch (error) {
            if (!(error instanceof BackendInitializationTimeout) || attempt === 2) throw error;
            await pause(BACKEND_START_RETRY_DELAY_SECONDS * 1000);
          }
        }
      })
      .finally(() => {
        if (--acquired.users === 0 && this.owner_start_locks.get(key) === acquired)
          this.owner_start_locks.delete(key);
        this.starts.delete(task);
      });
    this.starts.add(task);
    return task;
  }
  private start_admitted(
    reference: ChildReference,
    input: StartRun,
    invoking: () => void,
    owner: MachineChildOwner,
  ): Promise<MachineRunningChild> {
    if (this.closed)
      return Promise.reject(new MachineChildAdmissionRefused('executor is quiescing'));
    if (this.entries.has(reference.child_id))
      return Promise.reject(new BackendSpawnFailed('child identity already has a native start'));
    if (input.resolved_start.conversation_id !== reference.conversation_id)
      return Promise.reject(new Error('child conversation mismatch'));
    const ticket_id = child_ticket_id(owner);
    if (
      ticket_id !== null &&
      [...this.entries.values()].some((entry) => child_ticket_id(entry.owner) === ticket_id)
    )
      return Promise.reject(new BackendSpawnFailed('Ticket already has a retained source child'));
    const entry: Entry = {
      reference,
      owner,
      retiring: false,
      stopped: false,
      started: false,
      child: null,
      start: undefined,
      stop: undefined,
      native_stop: undefined,
    };
    this.entries.set(reference.child_id, entry);
    const task = Promise.resolve().then(() => this.start_native(entry, input, invoking));
    entry.start = task;
    void task.catch(() => {});
    return task;
  }
  private async start_native(
    entry: Entry,
    input: StartRun,
    invoking: () => void,
  ): Promise<MachineRunningChild> {
    const capability = randomBytes(32).toString('base64url');
    const ticket_id = child_ticket_id(entry.owner);
    // This machine declares a Worker's setup to the home server. Reports go in order and never hold
    // the start back. The home server ignores a report after this start settles, and an
    // older home server refuses the route, so a failed report only costs the display.
    let reports = Promise.resolve();
    const report_setup = (step: WorkerSetupReport['step']) => {
      reports = reports
        .then(() => this.options.report_worker_setup(entry.reference, step))
        .catch((error: unknown) => console.warn(`Worker setup report (${step}) failed`, error));
    };
    try {
      this.assert_start(entry);
      report_setup('preparing_workspace');
      // Refuses a backend this machine does not run before anything is written.
      const native_home = this.options.native_skill_home(input.resolved_start.backend_key);
      let generation: string;
      try {
        generation = await this.options.skills.install_native_skill_snapshot(
          input.canonical_skill_snapshot,
          {
            root: this.options.paths.root,
            native_home: native_home.path,
            native_skills_directory: native_home.skills_directory,
            owner_kind: entry.owner.kind,
            ...(this.options.paths.server_folders === null
              ? {}
              : {
                  legacy_server_skill_parent: dirname(
                    dirname(this.options.paths.server_folders.tickets),
                  ),
                }),
          },
        );
      } catch (error) {
        throw new BackendSpawnFailed(
          `Canonical skill bootstrap failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      // Join a speculative fetch outside the machine-wide lock. Other workspaces stay available.
      const repository_url = input.workspace_repository?.repository_url;
      if (ticket_id && repository_url) {
        const pending = this.options.workspace_git.pending_mirror?.(repository_url);
        if (pending) await pending;
      }
      const pending: { clone?: (signal: AbortSignal) => Promise<void> } = {};
      const overlap =
        ticket_id &&
        repository_url &&
        input.vendor_session_cursor == null &&
        process.platform === 'linux';
      const prepared = await this.options.workspace_lock.run(async () => {
        this.assert_start(entry);
        if (ticket_id !== null && this.options.worker_cleanup.uncertain(ticket_id))
          throw new BackendSpawnFailed('Previous Worker cleanup is not proven for this Ticket');
        const localized_start = await localize_start(
          input,
          entry.reference,
          capability,
          generation,
          {
            ...this.options,
            ...(overlap
              ? {
                  defer_clone: (finish) => {
                    pending.clone = finish;
                  },
                }
              : {}),
            on_failure: (error) => this.record_failure(error),
          },
        );
        this.assert_start(entry);
        const managed =
          ticket_id !== null &&
          new Map(input.resolved_start.role_materials?.identity_environment_variables ?? []).get(
            'PLAN_TICKET_WORKSPACE_MANAGED',
          ) === '1';
        const workspace = managed
          ? workspace_identity(ticket_folder(this.options.paths.ticket_folders, ticket_id))
          : null;
        const factory = this.options.factory(localized_start);
        if (pending.clone && !factory.can_overlap_checkout) {
          await this.finish_checkout(entry, pending.clone);
          delete pending.clone;
        }
        return { localized_start, workspace, factory };
      });
      const register = async () => {
        this.assert_start(entry);
        if (prepared.workspace !== null) {
          try {
            await this.options.register_workspace(entry.reference, prepared.workspace);
          } catch (error) {
            throw new BackendSpawnFailed(
              `Workspace registration failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
        report_setup('starting_worker');
      };
      if (!pending.clone) await register();
      const child = await this.options.workspace_lock.run(() => {
        this.assert_start(entry);
        if (
          prepared.workspace !== null &&
          !same_workspace(
            workspace_identity(ticket_folder(this.options.paths.ticket_folders, ticket_id!)),
            prepared.workspace,
          )
        )
          throw new BackendSpawnFailed('Ticket workspace changed before native start');
        const localized_start = prepared.localized_start;
        const native = prepared.factory({
          resolved_start: localized_start,
          event_sink: this.options.event_sink(entry.reference),
          message_files: this.options.message_files,
        });
        const child: MachineRunningChild = {
          reference: entry.reference,
          capability,
          native,
          owner: entry.owner,
          launch_input: input,
          localized_start,
          workspace: prepared.workspace,
          lock: new FifoLock(),
          active_turn: null,
          pending_agent_turn: null,
          open_tool_calls: new Set(),
          background_task_ids: new Set(),
          model: localized_start.model,
          reasoning_effort: localized_start.reasoning_effort,
        };
        if (pending.clone) entry.checkout = new AbortController();
        entry.child = child;
        return child;
      });
      await child.lock.run(async () => {
        this.assert_start(entry);
        const clone = pending.clone;
        const cursor = input.vendor_session_cursor ?? null;
        if (!clone) {
          invoking();
          await start_session(child.native, child.localized_start, {
            vendor_session_cursor: cursor,
          });
        } else {
          const root = ticket_folder(this.options.paths.ticket_folders, ticket_id!);
          const verify = () => {
            this.assert_start(entry);
            if (!same_workspace(workspace_identity(root, { create: false }), prepared.workspace!))
              throw new BackendSpawnFailed('Ticket workspace changed during native start');
          };
          const checkout = this.options.workspace_lock.run(async () => {
            verify();
            await this.finish_checkout(entry, clone);
            verify();
          });
          // The transport can fail before it reaches the gate. Retain the checkout until
          // both operations settle, with no child capability or model thread before admission.
          void checkout.catch(() => {});
          try {
            await child.native.start(child.localized_start, {
              vendor_session_cursor: cursor,
              before_thread: async () => {
                await checkout;
                await register();
                verify();
                invoking();
                delete entry.checkout;
              },
            });
            if (entry.checkout) throw new BackendSpawnFailed('Backend skipped workspace admission');
          } finally {
            entry.checkout?.abort();
            await checkout.catch(() => {});
          }
        }
        entry.started = true;
      });
      return child;
    } catch (error) {
      if (entry.child !== null) {
        entry.retiring = true;
        entry.checkout?.abort();
        try {
          await this.stop_locked(entry);
        } catch (cleanup) {
          this.record_failure(cleanup);
          throw new AggregateError([error, cleanup], 'Native start and cleanup failed.');
        }
      }
      if (this.entries.get(entry.reference.child_id) === entry)
        this.entries.delete(entry.reference.child_id);
      throw error;
    }
  }
  private async finish_checkout(
    entry: Entry,
    clone: (signal: AbortSignal) => Promise<void>,
  ): Promise<void> {
    try {
      await clone(entry.checkout?.signal ?? new AbortController().signal);
    } catch (error) {
      this.assert_start(entry);
      if (error instanceof ServerLifecycleError) throw error;
      throw new BackendSpawnFailed(
        `Ticket worktree unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  private assert_start(entry: Entry): void {
    if (this.closed) throw new MachineChildAdmissionRefused('executor is quiescing');
    if (entry.retiring || entry.checkout?.signal.aborted)
      throw new MachineChildAdmissionRefused('source child identity is retiring');
  }
  begin_retirement(reference: ChildReference): void {
    const entry = this.entries.get(reference.child_id);
    if (entry && same_reference(entry.reference, reference)) {
      entry.retiring = true;
      entry.checkout?.abort();
      entry.child?.pending_agent_turn?.cancelled.abort();
    }
  }
  stop_child(reference: ChildReference, invoking: () => void): Promise<void> {
    const entry = this.entries.get(reference.child_id);
    if (!entry || !same_reference(entry.reference, reference)) return Promise.resolve();
    entry.retiring = true;
    entry.checkout?.abort();
    if (entry.stop) {
      const stopped = entry.stop;
      return Promise.resolve().then(() => {
        invoking();
        return stopped;
      });
    }
    const task = Promise.resolve().then(async () => {
      await entry.start?.catch(() => {});
      await this.stop_locked(entry, invoking);
    });
    entry.stop = task;
    void task.catch((error) => {
      if (!(error instanceof MachineChildAdmissionRefused)) this.record_failure(error);
      if (entry.stop === task) entry.stop = undefined;
    });
    return entry.stop;
  }
  private async stop_locked(entry: Entry, invoking?: () => void): Promise<void> {
    if (entry.stopped) {
      invoking?.();
      return;
    }
    if (entry.child) await entry.child.lock.run(() => this.stop_process(entry, invoking));
    else entry.stopped = true;
  }
  stop_native(reference: ChildReference): Promise<void> {
    const entry = this.entries.get(reference.child_id);
    if (!entry || !same_reference(entry.reference, reference)) return Promise.resolve();
    entry.checkout?.abort();
    return this.stop_process(entry).catch((error: unknown) => {
      if (error instanceof ServerLifecycleError) throw error;
      throw Object.assign(new ServerLifecycleError('Mac native cleanup failed.'), { cause: error });
    });
  }
  /** Host shutdown closes the process before a provider call can release its lock. */
  private stop_process(entry: Entry, invoking?: () => void): Promise<void> {
    if (entry.stopped || entry.child === null) {
      invoking?.();
      return Promise.resolve();
    }
    if (entry.native_stop) {
      invoking?.();
      return entry.native_stop;
    }
    const native = entry.child.native;
    const task = Promise.resolve()
      .then(() => {
        invoking?.();
        return native.stop();
      })
      .then(() => {
        entry.stopped = true;
      });
    entry.native_stop = task;
    void task.catch(() => {
      if (entry.native_stop === task) entry.native_stop = undefined;
    });
    return entry.native_stop;
  }
  retire(reference: ChildReference): void {
    const entry = this.entries.get(reference.child_id);
    if (!entry || !same_reference(entry.reference, reference)) return;
    if (!entry.stopped) throw new ServerLifecycleError('Native child has not stopped.');
    this.entries.delete(reference.child_id);
  }
  private record_failure(error: unknown, notify = true): void {
    const errors = new Set<unknown>();
    remember_model_catalog_failure(errors, error);
    for (const cause of errors)
      if (!this.logged_failures.has(cause)) {
        this.logged_failures.add(cause);
        console.warn('Mac native cleanup failed:', cause);
      }
    if (notify && !this.faulted) {
      this.faulted = true;
      this.closed = true;
      try {
        this.options.on_failure(error instanceof Error ? error : new Error(String(error)));
      } catch (callback) {
        remember_model_catalog_failure(this.callback_failures, callback);
        this.record_failure(callback, false);
      }
    }
  }
  stop(options: StopOptions): Promise<void> {
    if (!this.cleanup && this.actual_failed) {
      this.actual = Promise.withResolvers<void>();
      this.actual_failed = false;
      void this.actual.promise.catch(() => {});
    }
    const actual = this.actual;
    this.closed = true;
    const entries = [...this.entries.values()];
    for (const entry of entries) {
      entry.retiring = true;
      entry.checkout?.abort();
      entry.child?.pending_agent_turn?.cancelled.abort();
    }
    // Every call retries retained native/publisher close capabilities, even while
    // the original actual chain still joins a provider start that needs that stop.
    const observe = (operation: () => Promise<void>, bounded: boolean) =>
      Promise.resolve()
        .then(operation)
        .catch((error) => {
          if (!bounded || !(error instanceof ShutdownDeadlineExceeded)) this.record_failure(error);
          throw error;
        });
    const observations = [
      observe(() => this.options.skills.stop(options), true),
      ...entries.map((entry) => observe(() => this.stop_process(entry), false)),
    ];
    if (!this.cleanup) {
      const task = Promise.resolve().then(async () => {
        // Reentrant factory construction can publish a child after stop was called,
        // but before this chain starts. Fence and stop that actual handle too.
        const first_stops = await Promise.allSettled(
          entries.map((entry) => this.stop_process(entry)),
        );
        for (const result of first_stops)
          if (result.status === 'rejected') this.record_failure(result.reason, false);
        const skills_actual = this.options.skills.settled();
        void skills_actual.catch(() => {});
        await Promise.allSettled([...this.starts]);
        await Promise.allSettled(entries.map((entry) => entry.start));
        const children = await Promise.allSettled(entries.map((entry) => this.stop_process(entry)));
        const skills = await Promise.allSettled([skills_actual]);
        for (const result of skills)
          if (result.status === 'rejected') this.record_failure(result.reason, false);
        for (const result of children)
          if (result.status === 'rejected') this.record_failure(result.reason, false);
        const unfinished = [...children, ...skills].filter(
          (result) => result.status === 'rejected',
        );
        if (unfinished.length || this.callback_failures.size)
          throw new AggregateError(
            [...unfinished.map((result) => result.reason), ...this.callback_failures],
            'Native children did not stop.',
          );
        actual.resolve();
      });
      this.cleanup = task;
      void task.catch((error: unknown) => {
        if (this.cleanup === task) {
          this.cleanup = undefined;
          this.actual_failed = true;
          actual.reject(error);
        }
        this.record_failure(error);
      });
    }
    return observe_shutdown(
      Promise.all([this.cleanup, ...observations]).catch((error: unknown) => {
        if (error instanceof ServerLifecycleError) throw error;
        throw Object.assign(new ServerLifecycleError('Mac native cleanup failed.'), {
          cause: error,
        });
      }),
      options,
      'Mac native children remain unfinished at the shutdown deadline.',
    );
  }
  settled(): Promise<void> {
    return this.actual.promise;
  }
}
