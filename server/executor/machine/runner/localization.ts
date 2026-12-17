/** Resolve each child's native folder and replace only the VPS transport identity. */
import { BUILT_IN_MANIFESTS } from '../../../drivers/built_in_manifests.ts';
import { parse_backend_instance_id } from '../../../drivers/core/identity.ts';
import { stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { platform } from 'node:os';
import { prepare_xcode_compilation_cache } from './xcode_cache.ts';
import { path_is_within } from '../../../core/path_containment.ts';
import { resolve_path_sync } from '../../../core/path_resolution.ts';
import { inspect } from 'node:util';
import { ServerLifecycleError } from '../../../lifecycle/contracts.ts';
import { BackendSpawnFailed } from '../../../conversation/backends/contracts.ts';
import { RECORD_ROOT_ENV } from '../../../worker_supervision/config.ts';
import type { WorkspaceOptions } from '../../../ticket_workspaces/contracts.ts';
import { prepare_workspace } from '../../../ticket_workspaces/filesystem.ts';
import {
  ARTIFACTS_DIRECTORY,
  served_ticket_link,
  ticket_artifacts_folder,
  ticket_folder,
} from '../../../files/logic/ticket_folder.ts';
import {
  ConversationRoleMaterials,
  ResolvedConversationStart,
  WorkspacePathPolicy,
} from '../../../conversation/contracts.ts';
import type { ChildReference, StartRun } from '../../wire.generated.ts';
import { safe_component } from '../files.ts';
import {
  EXECUTOR_ROOT_ENV,
  EXECUTOR_CHILD_ID_ENV,
  EXECUTOR_CAPABILITY_ENV,
  NATIVE_SKILLS_DIR_ENV,
} from '../configuration.ts';
import type { MachineNativeChildrenOptions } from './contracts.ts';
import { prepare_agent_home } from '../../../agent_homes/agent_home.ts';
import { child_owner } from './logic/child_owner.ts';
import type { MachineChildOwner } from './logic/child_owner.ts';
const workspace_resolution = { strict: true, require_directory_traversal: true };
const removed_environment = [
  'HOME',
  'USERPROFILE',
  // A driver's home is the machine's own, never the start's.
  ...BUILT_IN_MANIFESTS.flatMap(({ manifest: { home } }) =>
    home ? [home.environment_name, ...(home.extra_environment_names ?? [])] : [],
  ),
  EXECUTOR_ROOT_ENV,
  EXECUTOR_CHILD_ID_ENV,
  EXECUTOR_CAPABILITY_ENV,
  'PLAN_TICKET_ARTIFACTS_DIR',
  NATIVE_SKILLS_DIR_ENV,
  'XCODE_XCCONFIG_FILE',
];
function safe_relative(value: string): string {
  if (
    value.includes('\\') ||
    isAbsolute(value) ||
    (value !== '' && value.split('/').some((part) => part === '' || part === '.' || part === '..'))
  )
    throw new Error('unsafe home-relative workspace');
  return value;
}
function within(root: string, path: string): void {
  if (!path_is_within(root, path))
    throw new Error(`${inspect(path)} is not in the subpath of ${inspect(root)}`);
}
async function create_directory(
  options: MachineNativeChildrenOptions,
  path: string,
  create = true,
): Promise<void> {
  const handle = await options.files.open_directory(path, { create });
  try {
    await options.files.close_directory(handle);
  } catch (error) {
    const failure = Object.assign(new ServerLifecycleError('Workspace directory cleanup failed.'), {
      cause: error,
    });
    options.on_failure(failure);
    throw failure;
  }
}
function workspace_failure(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return error.message;
}
/** A workspace that the start names: a home-relative mapping, an absolute path, or the executor's. */
async function mapped_workspace(
  input: StartRun,
  options: MachineNativeChildrenOptions,
): Promise<string> {
  const resolved = input.resolved_start;
  try {
    let home = options.workspace_home;
    let workspace: string;
    const subfolder =
      input.workspace_home_relative == null ? null : safe_relative(input.workspace_home_relative);
    if (resolved.workspace_path_policy === WorkspacePathPolicy.executor_default) {
      home = options.paths.workspace;
      await create_directory(options, join(home, subfolder ?? ''));
    }
    if (subfolder !== null) {
      home = resolve_path_sync(home, workspace_resolution);
      workspace = resolve_path_sync(join(home, subfolder), workspace_resolution);
      within(home, workspace);
    } else {
      const path =
        resolved.workspace_path_policy === WorkspacePathPolicy.executor_default
          ? options.paths.workspace
          : resolved.workspace_folder;
      if (!isAbsolute(path))
        throw new Error('workspace needs absolute native path or home mapping');
      workspace = resolve_path_sync(path, workspace_resolution);
    }
    if (!(await stat(workspace)).isDirectory())
      throw new Error('mapped workspace is not a directory');
    if (resolved.workspace_path_policy === WorkspacePathPolicy.executor_default)
      within(resolve_path_sync(options.paths.root, { strict: true }), workspace);
    return workspace;
  } catch (error) {
    if (error instanceof ServerLifecycleError) throw error;
    throw new BackendSpawnFailed(`Workspace unavailable: ${workspace_failure(error)}`);
  }
}
type LocalizationOptions = MachineNativeChildrenOptions & Pick<WorkspaceOptions, 'defer_clone'>;
interface LocalizedFolder {
  readonly workspace_folder: string;
  readonly role_text: string;
  /** A Ticket's `artifacts/` folder, named to its Worker as PLAN_TICKET_ARTIFACTS_DIR. */
  readonly ticket_artifacts: string | null;
  readonly managed_ticket_folder: string | null;
}
async function localize_ticket_folder(
  input: StartRun,
  ticket_id: string,
  identity: ReadonlyMap<string, string>,
  options: LocalizationOptions,
): Promise<LocalizedFolder> {
  const folder = ticket_folder(options.paths.ticket_folders, safe_component(ticket_id));
  const artifacts = ticket_artifacts_folder(folder);
  const managed = identity.get('PLAN_TICKET_WORKSPACE_MANAGED') === '1';
  let workspace = managed ? folder : await mapped_workspace(input, options);
  try {
    await create_directory(options, folder);
    if (managed) {
      let repository = input.workspace_repository ?? null;
      if (repository === null) {
        if (identity.get('PLAN_TICKET_PROJECT_ID'))
          throw new Error(
            'Home must supply the Project repository configuration before starting a managed Project workspace',
          );
        repository = { repository_url: null, default_branch: null };
      }
      workspace = await prepare_workspace(folder, ticket_id, repository, {
        ...(options.defer_clone ? { defer_clone: options.defer_clone } : {}),
        git_execution: options.workspace_git,
        mirror_root: join(options.paths.root, 'cache', 'git-mirrors'),
      });
    }
  } catch (error) {
    if (error instanceof ServerLifecycleError) throw error;
    throw new BackendSpawnFailed(`Ticket worktree unavailable: ${workspace_failure(error)}`);
  }
  const link = served_ticket_link(ticket_id, '<relative-path>');
  const role_text = managed
    ? `\n\nPanels starts you in the Ticket folder at ${folder}. ` +
      'Panels owns this Ticket workspace. ' +
      `Use the supplied worktree at ${workspace}. ` +
      'Do not create or remove worktrees. Keep scratch and dependencies inside it. ' +
      `Write reviewable artifacts and evidence under ${artifacts}, and link them as ${link}. ` +
      'Follow repository setup instructions. Workers commit, push, open PRs, and merge. ' +
      'Panels removes the complete Ticket folder seven days after the Ticket ends, ' +
      'unless unpublished or uncommitted work prevents safe removal.'
    : `\n\nThis existing conversation keeps its original workspace at ${workspace}. ` +
      'Continue the work there, including any unpublished changes. ' +
      `Write reviewable output under ${artifacts}, and link it as ${link}.`;
  return {
    workspace_folder: managed ? folder : workspace,
    role_text,
    ticket_artifacts: artifacts,
    managed_ticket_folder: managed ? folder : null,
  };
}
/**
 * Machine code prepares the Chief's or a Manager's own home, including on the local link.
 */
async function supervisor_home(
  input: StartRun,
  owner: Extract<MachineChildOwner, { kind: 'chief' | 'manager' }>,
  options: MachineNativeChildrenOptions,
): Promise<string> {
  try {
    if (owner.kind === 'manager' && input.previous_manager_id !== undefined)
      options.paths.manager_workspaces.handoff(
        options.paths.managers,
        owner.id,
        input.previous_manager_id,
        input.vendor_session_cursor != null,
        options.paths.former_manager_root,
      );
    const home =
      owner.kind === 'chief' ? options.paths.chief_home : options.paths.manager_home(owner.id);
    const new_home =
      owner.kind === 'chief' ||
      options.paths.manager_workspaces.existing_folder(owner.id) === undefined;
    await create_directory(options, home, new_home);
    // The file sync sends a Manager's artifacts/, and the owner sees it. The Chief has none.
    if (owner.kind === 'manager') await create_directory(options, join(home, ARTIFACTS_DIRECTORY));
    await prepare_agent_home(home, owner.kind);
    return home;
  } catch (error) {
    if (error instanceof ServerLifecycleError) throw error;
    throw new BackendSpawnFailed(
      `${owner.kind === 'chief' ? 'Chief' : 'Manager'} home unavailable: ${workspace_failure(error)}`,
    );
  }
}
async function child_folder(
  input: StartRun,
  owner: MachineChildOwner,
  identity: ReadonlyMap<string, string>,
  options: LocalizationOptions,
): Promise<LocalizedFolder> {
  const role_text = '';
  switch (owner.kind) {
    case 'ticket':
      return localize_ticket_folder(input, owner.id, identity, options);
    case 'chief':
    case 'manager':
      return {
        workspace_folder: await supervisor_home(input, owner, options),
        role_text: `\nThe repositories on this machine are under ${options.workspace_home}.`,
        ticket_artifacts: null,
        managed_ticket_folder: null,
      };
    case 'conversation':
      return {
        workspace_folder: await mapped_workspace(input, options),
        role_text,
        ticket_artifacts: null,
        managed_ticket_folder: null,
      };
  }
}
export async function localize_start(
  input: StartRun,
  reference: ChildReference,
  capability: string,
  generation: string,
  options: LocalizationOptions,
): Promise<ResolvedConversationStart> {
  const resolved = input.resolved_start;
  const identity = new Map(resolved.role_materials?.identity_environment_variables ?? []);
  const folder = await child_folder(input, child_owner(resolved), identity, options);
  for (const name of removed_environment) identity.delete(name);
  if (folder.managed_ticket_folder !== null && platform() === 'darwin') {
    identity.set(
      'XCODE_XCCONFIG_FILE',
      await prepare_xcode_compilation_cache(
        options.paths.root,
        folder.managed_ticket_folder,
        process.env.XCODE_XCCONFIG_FILE,
      ),
    );
  }
  identity.set(EXECUTOR_CHILD_ID_ENV, reference.child_id);
  identity.set(EXECUTOR_CAPABILITY_ENV, capability);
  identity.set(EXECUTOR_ROOT_ENV, options.paths.root);
  if (folder.ticket_artifacts !== null)
    identity.set('PLAN_TICKET_ARTIFACTS_DIR', folder.ticket_artifacts);
  identity.set(RECORD_ROOT_ENV, join(options.paths.run, 'worker-processes'));
  identity.set('PLAN_EXECUTOR_SOURCE_INCARNATION', reference.executor_incarnation);
  identity.set(NATIVE_SKILLS_DIR_ENV, join(generation, 'skills'));
  return new ResolvedConversationStart({
    ...resolved,
    backend_key: parse_backend_instance_id(resolved.backend_key),
    workspace_folder: folder.workspace_folder,
    workspace_path_policy: WorkspacePathPolicy.absolute,
    role_materials: new ConversationRoleMaterials({
      role_text:
        (resolved.role_materials?.role_text ?? '') +
        folder.role_text +
        (folder.managed_ticket_folder !== null && platform() === 'darwin'
          ? '\nFor a disposable simulator, use `panels simulator clone <SOURCE_UDID>`. Use the returned UDID only for this Ticket. Never share the clone. After the Ticket ends, Panels can shut down the clone and delete it on a later pass.'
          : ''),
      identity_environment_variables: [...identity],
    }),
  });
}
