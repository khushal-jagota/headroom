/** Physical workspace custody shares the native-start lock and exact-stop publication owner. */
import { retired_ticket_folders } from '../../../files/logic/ticket_folder.ts';
import { join } from 'node:path';
import type { FifoLock } from '../../../conversation/runtime/state.ts';
import type { WorkspaceIdentity, WorkspaceState } from '../../../ticket_workspaces/contracts.ts';
import {
  cleanup_local_workspaces,
  retire_workspace,
  workspace_identity,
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
  'workspace_git' | 'retire_workspace' | 'retirement_is_committed'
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

  private async authorize(
    state: WorkspaceState,
    workspace: WorkspaceIdentity,
    replay: boolean,
  ): Promise<boolean> {
    if (this.dependencies.cleanup_refused(state.ticket_id)) return false;
    const children = this.dependencies.native_children
      .retained_children()
      .filter(
        (child) =>
          child_ticket_id(child.owner) === state.ticket_id &&
          same_workspace(child.workspace, workspace),
      );
    if (children.some((child) => this.busy(child))) return false;
    const grant = replay
      ? this.dependencies.retirement_is_committed
      : this.dependencies.retire_workspace;
    let granted = await grant(state, workspace);
    if (replay && !granted) granted = await this.dependencies.retire_workspace(state, workspace);
    if (!granted) return false;
    if (children.some((child) => this.busy(child))) return false;
    for (const child of children) {
      const result = await this.dependencies.stop_and_publish({
        command_id: 'workspace_stop_' + child.reference.child_id,
        child: child.reference,
        operation: 'stop',
        turn: null,
        arguments: { kind: 'stop' },
      });
      if (result.disposition !== 'succeeded') return false;
    }
    return true;
  }

  async cleanup(states: readonly WorkspaceState[], now: number): Promise<void> {
    const { paths, workspace_home, workspace_lock, workspace_git, native_children } =
      this.dependencies;
    const result = await cleanup_local_workspaces(
      paths.ticket_folders,
      new Map(states.map((state) => [state.ticket_id, state])),
      now,
      {
        git_execution: workspace_git,
        mirror_root: join(paths.root, 'cache', 'git-mirrors'),
        npm_dependency_cache_root: npm_dependency_cache_root(paths.root),
        // The server's own Ticket folder can be shared with the server, which writes its own report.
        report_path: join(paths.root, 'ticket-workspaces-cleanup.json'),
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
            if (this.dependencies.cleanup_refused(ticket_id)) return false;
            if (
              native_children
                .retained_children()
                .some((child) => child_ticket_id(child.owner) === ticket_id && this.busy(child))
            )
              return false;
            await change();
            return true;
          }),
        retirement_is_committed: (state, workspace) =>
          workspace_lock.run(() => this.authorize(state, workspace, true)),
        retire: (path, state, workspace, checkout_only) =>
          workspace_lock.run(async () => {
            if (!same_workspace(workspace_identity(path), workspace))
              return { reason: 'workspace ownership changed' };
            if (!(await this.authorize(state, workspace, false)))
              return { reason: 'retirement authorization refused' };
            return retire_workspace(path, state, {
              git_execution: workspace_git,
              identity: workspace,
              retired_root: retired_ticket_folders(paths.ticket_folders),
              checkout_only,
            });
          }),
      },
    );
    this.reporter.report(result.skipped);
  }
}
