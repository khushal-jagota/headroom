/** Physical workspace custody shares the native-start lock and exact-stop publication owner. */
import { join } from 'node:path';
import type { FifoLock } from '../../../conversation/runtime/state.ts';
import type { WorkspaceIdentity, WorkspaceState } from '../../../ticket_workspaces/contracts.ts';
import {
  cleanup_local_workspaces,
  read_workspace_identity,
} from '../../../ticket_workspaces/filesystem.ts';
import type { ExecutorPaths } from '../configuration.ts';
import type { MachineCommandWork } from './command_contracts.ts';
import type { MachineNativeChildrenContract, MachineRunningChild } from './contracts.ts';
import type { MachineRunnerContract, MachineRunnerOptions } from './lifecycle_contracts.ts';
import type { MachineSourceWorkContract } from './retirement_contracts.ts';
import { RetainedWorkspaceReporter } from '../../../ticket_workspaces/reporting.ts';
import { npm_dependency_cache_root } from '../../../ticket_workspaces/npm_dependency_cache.ts';
import { child_ticket_id } from './logic/child_owner.ts';

export function same_workspace(
  left: WorkspaceIdentity | null,
  right: WorkspaceIdentity | null,
): boolean {
  return (
    left !== null &&
    right !== null &&
    left.machine_id === right.machine_id &&
    left.workspace_id === right.workspace_id
  );
}

export interface MachineWorkspaceCleanupDependencies extends Pick<
  MachineRunnerOptions,
  'workspace_git' | 'retire_workspace' | 'check_workspace' | 'simulators'
> {
  readonly paths: ExecutorPaths;
  readonly workspace_home: string;
  readonly workspace_lock: FifoLock;
  readonly native_children: Pick<MachineNativeChildrenContract, 'retained_children'>;
  readonly sources: Pick<MachineSourceWorkContract, 'count' | 'failed'>;
  readonly commands: Pick<MachineCommandWork, 'records'>;
  readonly stop_and_publish: MachineRunnerContract['stop_and_publish'];
  readonly cleanup_refused: (ticket_id: string) => boolean;
}

export class MachineWorkspaceCleanup {
  private readonly dependencies: MachineWorkspaceCleanupDependencies;
  private readonly reporter = new RetainedWorkspaceReporter();
  constructor(dependencies: MachineWorkspaceCleanupDependencies) {
    this.dependencies = dependencies;
  }

  private busy(child: MachineRunningChild): boolean {
    const { sources, commands } = this.dependencies;
    return (
      child.active_turn !== null ||
      child.pending_agent_turn != null ||
      child.background_task_ids.size !== 0 ||
      child.open_tool_calls.size !== 0 ||
      sources.count(child.reference) !== 0 ||
      sources.failed(child.reference) ||
      commands
        .records(child.reference)
        .some(
          (record) => record.outcome === null || (record.has_outputs && !record.outputs_published),
        )
    );
  }

  private local_hold(ticket_id: string): string | null {
    if (this.dependencies.cleanup_refused(ticket_id)) return 'Worker cleanup is uncertain';
    if (
      this.dependencies.native_children
        .retained_children()
        .some((child) => child_ticket_id(child.owner) === ticket_id && this.busy(child))
    )
      return 'Worker is busy';
    return null;
  }

  private async prepare_cleanup(
    state: WorkspaceState,
    workspace: WorkspaceIdentity,
    inspect: () => Promise<string | null>,
  ): Promise<string | null> {
    const hold = this.local_hold(state.ticket_id);
    if (hold) return hold;
    const children = this.dependencies.native_children
      .retained_children()
      .filter(
        (child) =>
          child_ticket_id(child.owner) === state.ticket_id &&
          same_workspace(child.workspace, workspace),
      );
    if (children.length && !(await this.dependencies.retire_workspace(state, workspace)))
      return 'home refused workspace cleanup';
    for (const child of children) {
      const hold = this.local_hold(state.ticket_id);
      if (hold) return hold;
      const result = await this.dependencies.stop_and_publish({
        command_id: 'workspace_stop_' + child.reference.child_id,
        child: child.reference,
        operation: 'stop',
        turn: null,
        arguments: { kind: 'stop' },
      });
      if (result.disposition !== 'succeeded') return 'Worker stop failed';
    }
    const problem = await inspect();
    if (problem) return problem;
    if (!(await this.dependencies.retire_workspace(state, workspace)))
      return children.length
        ? 'home refused workspace cleanup after Worker stop'
        : 'home refused workspace cleanup';
    return null;
  }

  async cleanup(states: readonly WorkspaceState[], now: number): Promise<void> {
    const { paths, workspace_home, workspace_lock, workspace_git, native_children } =
      this.dependencies;
    const by_ticket = new Map(states.map((state) => [state.ticket_id, state]));
    // Acquire and release the start lock for one verified clone at a time.
    const expired_simulator_records = await this.dependencies.simulators?.cleanup(
      by_ticket,
      now,
      (state, workspace, act) =>
        workspace_lock.run(async () => {
          if (await this.prepare_cleanup(state, workspace, async () => null)) return;
          await act(() => !this.local_hold(state.ticket_id));
        }),
    );
    const result = await cleanup_local_workspaces(paths.ticket_folders, by_ticket, now, {
      git_execution: workspace_git,
      mirror_root: join(paths.root, 'cache', 'git-mirrors'),
      npm_dependency_cache_root: npm_dependency_cache_root(paths.root),
      // The server's own Ticket folder can be shared with the server, which writes its own report.
      report_path: join(paths.root, 'ticket-workspaces-cleanup.json'),
      expired_simulator_records,
      extra_roots: [join(workspace_home, 'panels-session-evidence')],
      active_ticket_ids: new Set(
        native_children
          .retained_children()
          .filter((child) => this.busy(child))
          .flatMap((child) => {
            const ticket_id = child_ticket_id(child.owner);
            return ticket_id === null ? [] : [ticket_id];
          }),
      ),
      guard_in_place: (ticket_id, change) =>
        workspace_lock.run(async () => {
          // A served copy has no checkout identity. Ask the home again under
          // the start lock so remote activity can veto a stale batch result.
          const state = by_ticket.get(ticket_id);
          if (
            !state ||
            this.local_hold(ticket_id) ||
            !(await this.dependencies.check_workspace(state)) ||
            this.local_hold(ticket_id)
          )
            return false;
          await change();
          return true;
        }),
      guard_retirement: (path, state, workspace, detach, inspect) =>
        workspace_lock.run(async () => {
          if (!same_workspace(read_workspace_identity(path), workspace))
            return 'workspace ownership changed';
          const hold =
            (await this.prepare_cleanup(state, workspace, inspect)) ??
            this.local_hold(state.ticket_id);
          if (hold) return hold;
          detach();
          return null;
        }),
    });
    this.reporter.report(result.skipped);
  }
}
