import { ticket_folder } from '../../../files/logic/ticket_folder.ts';
import { inspect_work_move } from '../../../ticket_workspaces/filesystem/work_move.ts';
import { child_owner_start_key } from './logic/child_owner.ts';
import type { WorkMoveSourceRequest, WorkMoveSourceResult } from '../../wire.generated.ts';
/** The local runner composes existing owners before any native admission can begin. */
import type {
  BackendEventSink,
  BackendEventValue,
} from '../../../conversation/backends/contracts.ts';
import { ServerLifecycleError, ShutdownDeadlineExceeded } from '../../../lifecycle/contracts.ts';
import type { StopOptions } from '../../../lifecycle/contracts.ts';
import { observe_conversation_operation } from '../../../runtime/abort.ts';
import { FifoLock } from '../../../conversation/runtime/state.ts';
import type { WorkspaceState } from '../../../ticket_workspaces/contracts.ts';
import type {
  ChildCommand,
  ChildReference,
  CommandOutcome,
  TurnToken,
  WorkerCleanupUncertainty,
} from '../../wire.generated.ts';
import { same_reference } from '../../child_reference.ts';
import { snapshot_cleanup, stopped_sources } from '../cleanup_reconciliation.ts';
import type { ExecutorCleanupSnapshot } from '../cleanup_contracts.ts';
import type { CanonicalReader } from '../storage/journal_contracts.ts';
import { MailboxRunCancelled } from '../mailbox/contracts.ts';
import type { MachineNativeChildrenContract } from './contracts.ts';
import type { MachineCommandServiceContract } from './command_contracts.ts';
import type { MachineRunnerContract, MachineRunnerOptions } from './lifecycle_contracts.ts';
import { MachineChildState } from './state.ts';
import { MachineSourceWork } from './source_work.ts';
import { MachineNativeChildren } from './start_stop.ts';
import { MachineRunnerEvents } from './events.ts';
import { MachineRetirement } from './retirement.ts';
import { MachineCommandService } from './service.ts';
import { MachineMaintenance } from './maintenance.ts';
import { MachineRunnerLifetime } from './lifetime.ts';
import { create_machine_output_publication } from './publication.ts';
import { MachineWorkspaceCleanup } from './workspaces.ts';
import { join } from 'node:path';
import { MachineCommandRuns } from '../../../command_runs/machine.ts';

export class MachineRunner implements MachineRunnerContract {
  private readonly options: MachineRunnerOptions;
  private readonly workspace_lock: FifoLock;
  private uncertainties: readonly WorkerCleanupUncertainty[] = [];
  private cleanup_notice: string | null = null;
  private readonly cleanup_refresh_lock = new FifoLock();
  readonly native_children: MachineNativeChildrenContract;
  private readonly commands: MachineCommandServiceContract;
  private readonly state: MachineChildState;
  private readonly sources: MachineSourceWork;
  private readonly events: MachineRunnerEvents;
  private readonly maintenance: MachineMaintenance;
  private readonly lifetime: MachineRunnerLifetime;
  private readonly workspaces: MachineWorkspaceCleanup;
  private readonly retirement: MachineRetirement;
  readonly command_runs: MachineCommandRuns;
  constructor(options: MachineRunnerOptions) {
    this.options = options;
    const state = new MachineChildState();
    let lifetime!: MachineRunnerLifetime;
    let events!: MachineRunnerEvents;
    let reported = false;
    const failure = (error: Error) => {
      // A provider cleanup fault closes the complete runner before the host callback can reenter it.
      lifetime.seal();
      if (!reported) {
        reported = true;
        options.native.on_failure(error);
      }
    };
    const sources = new MachineSourceWork(state, () => lifetime.permanently_stopped);
    const workspace_lock = new FifoLock();
    this.workspace_lock = workspace_lock;
    const native = new MachineNativeChildren({
      ...options.native,
      workspace_lock,
      workspace_git: options.workspace_git,
      register_workspace: options.register_workspace,
      report_worker_setup: options.report_worker_setup,
      event_sink: (reference) => events.event_sink(reference),
      on_failure: failure,
      worker_cleanup: {
        refresh: (ticket_id) => this.refresh_worker_cleanup({ ticket_id }),
        uncertain: (ticket_id) => this.uncertainties.some((item) => item.ticket_id === ticket_id),
      },
    });
    const publication = create_machine_output_publication(options.outbox);
    const paths = options.native.paths;
    const command_runs = new MachineCommandRuns({
      ticket_folders: paths.ticket_folders,
      executor_root: paths.root,
      supervision_root: join(paths.run, 'worker-processes'),
      mirror_root: join(paths.root, 'cache', 'git-mirrors'),
      workspace_lock,
      workspace_git: options.workspace_git,
      supervision: options.cleanup.runtime,
      child_processes: options.child_processes,
      publication,
      mark_published: (command_id) => options.journal.mark_outputs_published(command_id),
      now_ms: options.now_ms,
    });
    this.command_runs = command_runs;
    events = new MachineRunnerEvents({
      native_children: native,
      state,
      sources,
      publication,
      supports_agent_turns: options.supports_agent_turns,
      confirm_agent_turn: options.confirm_agent_turn,
      live:
        options.live === null
          ? null
          : {
              send: (event) => {
                if (!lifetime.permanently_stopped) options.live!.send(event);
              },
            },
    });
    const retirement = new MachineRetirement({ native_children: native, state, sources });
    const commands = new MachineCommandService({
      incarnation: options.incarnation,
      native_children: native,
      journal: options.journal,
      publication,
      state,
      asks: state,
      inputs: options.inputs,
      now_ms: options.now_ms,
      stop_exact: (command, work, invoking) => retirement.stop_exact(command, work, invoking),
      recheck_cleanup: (source, ticket_id) => this.recheck_cleanup(source, ticket_id),
      command_runs,
    });
    const maintenance = new MachineMaintenance({
      native_children: native,
      state,
      sources,
      commands: () => commands,
      retirement,
      outbox: options.outbox,
      command_runs,
      permanently_stopped: () => lifetime.permanently_stopped,
    });
    lifetime = new MachineRunnerLifetime({
      native_children: native,
      state,
      sources,
      commands: () => commands,
      maintenance,
      retirement,
      on_failure: failure,
    });
    this.state = state;
    this.sources = sources;
    this.native_children = native;
    this.commands = commands;
    this.events = events;
    this.maintenance = maintenance;
    this.lifetime = lifetime;
    this.retirement = retirement;
    this.workspaces = new MachineWorkspaceCleanup({
      paths: options.native.paths,
      workspace_home: options.native.workspace_home,
      workspace_lock,
      workspace_git: options.workspace_git,
      retire_workspace: options.retire_workspace,
      cleanup_refused: (ticket_id) =>
        this.cleanup_notice !== null ||
        this.uncertainties.some((item) => item.ticket_id === ticket_id),
      native_children: native,
      sources,
      commands,
      stop_and_publish: (command) => this.stop_and_publish(command),
    });
  }
  async inspect_work_move(request: WorkMoveSourceRequest): Promise<WorkMoveSourceResult> {
    this.assert_admission();
    return this.workspace_lock.run(async () => {
      try {
        if (
          !/^(t_|si_)[0-9a-z]+$/.test(request.owner_id) &&
          !(request.owner_kind === 'chief' && request.owner_id === 'chief')
        )
          throw new Error('Invalid work owner.');
        const key =
          request.owner_kind === 'chief'
            ? 'chief'
            : request.owner_kind === 'ticket'
              ? request.owner_id
              : `manager:${request.owner_id}`;
        if (
          this.native_children
            .retained_children()
            .some((child) => child_owner_start_key(child.owner) === key)
        )
          throw new Error('The old agent has not stopped.');
        if (
          this.cleanup_notice !== null ||
          (request.owner_kind === 'ticket' &&
            this.uncertainties.some((item) => item.ticket_id === request.owner_id))
        )
          throw new Error('Worker cleanup is uncertain.');
        const paths = this.options.native.paths;
        const root =
          request.owner_kind === 'chief'
            ? paths.chief_home
            : request.owner_kind === 'manager'
              ? paths.manager_home(request.owner_id)
              : ticket_folder(paths.ticket_folders, request.owner_id);
        const proof = await inspect_work_move(root, request.owner_kind === 'ticket', {
          git_execution: this.options.workspace_git,
        });
        return { proof, error: null };
      } catch (error) {
        return { proof: null, error: error instanceof Error ? error.message : String(error) };
      }
    });
  }
  cleanup_workspaces(states: readonly WorkspaceState[], now: number): Promise<void> {
    return this.workspaces.cleanup(states, now);
  }
  stop_and_publish(command: ChildCommand): Promise<CommandOutcome> {
    this.assert_admission();
    return this.retirement.stop_and_publish(command, this.commands);
  }
  get cleanup_uncertainties(): WorkerCleanupUncertainty[] {
    return [...this.uncertainties];
  }
  get legacy_cleanup_notice(): string | null {
    return this.cleanup_notice;
  }
  private cache_cleanup(snapshot: ExecutorCleanupSnapshot, ticket_id?: string): void {
    this.uncertainties =
      ticket_id === undefined
        ? snapshot.uncertainties
        : [
            ...this.uncertainties.filter((item) => item.ticket_id !== ticket_id),
            ...snapshot.uncertainties,
          ];
    if (ticket_id === undefined) this.cleanup_notice = snapshot.notice;
  }
  async refresh_worker_cleanup(
    options: { ticket_id?: string; revoke_pending?: boolean } = {},
  ): Promise<void> {
    await this.cleanup_refresh_lock.run(async () => {
      const snapshot = await snapshot_cleanup(this.options.native.paths, this.options.cleanup, {
        ...options,
        healthy_sources: this.native_children.healthy_sources(),
        preparing_sources: this.commands
          .records()
          .filter(
            (record) =>
              record.command.arguments.kind === 'start' &&
              record.outcome === null &&
              record.task !== null &&
              !this.state.is_retiring(record.command.child.child_id) &&
              !this.native_children.is_retiring(record.command.child.child_id),
          )
          .map((record) => record.command.child),
      });
      this.cache_cleanup(snapshot, options.ticket_id);
    });
  }
  private async recheck_cleanup(source: ChildReference, ticket_id: string) {
    // Explicit historical rechecks carry no exemption for a healthy current child.
    const snapshot = await snapshot_cleanup(this.options.native.paths, this.options.cleanup, {
      ticket_id,
    });
    this.cache_cleanup(snapshot, ticket_id);
    if (
      !snapshot.sources.some(
        (item) => same_reference(item.source, source) && item.ticket_id === ticket_id,
      ) &&
      !(await stopped_sources(this.options.cleanup.read_commands)).some((item) =>
        same_reference(item, source),
      )
    )
      return {
        source_available: false,
        complete: false,
        reason: 'Exact Worker cleanup source is unavailable',
      };
    const remaining = snapshot.uncertainties.find(
      (item) => item.ticket_id === ticket_id && item.conversation_id === source.conversation_id,
    );
    return {
      source_available: true,
      complete: remaining === undefined,
      reason: remaining?.reason ?? 'Recorded Worker cleanup is complete',
    };
  }
  get admission_stopped(): boolean {
    return this.state.admission_stopped;
  }
  get permanently_stopped(): boolean {
    return this.lifetime.permanently_stopped;
  }
  get planned_update_replay(): boolean {
    return this.maintenance.planned_update_replay;
  }
  private assert_admission(): void {
    if (this.lifetime.permanently_stopped)
      throw new ServerLifecycleError('Mac runner is shutting down.');
  }
  async run(command: ChildCommand, signal: AbortSignal): Promise<CommandOutcome> {
    signal.throwIfAborted();
    this.assert_admission();
    let stopping: Promise<void> | undefined;
    const abort = () => {
      if (!(signal.reason instanceof MailboxRunCancelled)) return;
      this.commands.withdraw(command.command_id);
      stopping = this.finish_cancelled_run(signal.reason);
      void stopping.catch(() => {});
    };
    signal.addEventListener('abort', abort, { once: true });
    try {
      let operation: Promise<CommandOutcome>;
      try {
        operation = this.commands.run(command);
      } catch (error) {
        operation = Promise.reject(error);
      }
      try {
        return await observe_conversation_operation(() => operation, signal);
      } catch (error) {
        if (!signal.aborted) throw error;
        if (!(signal.reason instanceof MailboxRunCancelled))
          throw new ServerLifecycleError(
            'Mac command cancellation requires mailbox shutdown options.',
          );
        await stopping;
        throw signal.reason;
      }
    } finally {
      signal.removeEventListener('abort', abort);
    }
  }
  private async finish_cancelled_run(reason: MailboxRunCancelled): Promise<void> {
    const [observation, actual] = await Promise.allSettled([
      this.lifetime.stop(reason.stop_options),
      this.lifetime.settled(),
    ]);
    const failures: unknown[] = actual.status === 'rejected' ? [actual.reason] : [];
    if (
      observation.status === 'rejected' &&
      !(observation.reason instanceof ShutdownDeadlineExceeded) &&
      !(
        actual.status === 'rejected' &&
        (observation.reason === actual.reason ||
          (observation.reason instanceof Error && observation.reason.cause === actual.reason))
      )
    )
      failures.push(observation.reason);
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, 'Canceled Mac command cleanup failed.');
  }
  async publish_owed_outputs(command: CanonicalReader, result: CanonicalReader): Promise<void> {
    this.assert_admission();
    return this.commands.publish_owed_outputs(command, result);
  }
  authenticate(child_id: string | null, capability: string | null) {
    this.assert_admission();
    return this.native_children.authenticate(child_id, capability);
  }
  withdraw(command_id: string): boolean {
    return this.commands.withdraw(command_id);
  }
  source_work<T>(
    reference: ChildReference,
    work: () => Promise<T>,
    options?: { final_event?: boolean },
  ): Promise<T> {
    return this.sources.source_work(reference, work, options);
  }
  event_sink(reference: ChildReference): BackendEventSink {
    return this.events.event_sink(reference);
  }
  report_event(
    reference: ChildReference,
    turn: TurnToken | null,
    event: BackendEventValue,
  ): Promise<void> {
    return this.events.report_event(reference, turn, event);
  }
  working_turns() {
    return this.maintenance.working_turns();
  }
  quiesce(signal: AbortSignal) {
    return this.maintenance.quiesce(signal);
  }
  resume_after_cancelled_update(): void {
    this.maintenance.resume_after_cancelled_update();
  }
  begin_planned_replay(): void {
    this.maintenance.begin_planned_replay();
  }
  planned_replay_finished(signal: AbortSignal): Promise<void> {
    return this.maintenance.planned_replay_finished(signal);
  }
  finish_planned_replay(): void {
    this.maintenance.finish_planned_replay();
  }
  seal(): void {
    this.lifetime.seal();
    this.command_runs.seal();
  }
  seal_admission(): void {
    this.state.seal_admission();
  }
  stop(options: StopOptions): Promise<void> {
    return Promise.all([this.lifetime.stop(options), this.command_runs.stop_all(options)]).then(
      () => {},
    );
  }
  settled(): Promise<void> {
    return Promise.all([this.lifetime.settled(), this.command_runs.settled()]).then(() => {});
  }
}
