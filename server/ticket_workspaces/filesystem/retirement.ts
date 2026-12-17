import { constants, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { constants as os_constants } from 'node:os';
import { setTimeout } from 'node:timers/promises';
import { open, mkdir, readdir, rename, rmdir, unlink } from 'node:fs/promises';
import { LOGS_DIRECTORY } from '../../agent_homes/agent_home.ts';
import { basename, dirname, join } from 'node:path';
import { clean_mirrors } from './mirror.ts';
import { clean_npm_dependency_cache } from '../npm_dependency_cache.ts';
import { flock } from '../../core/locks/flock.ts';
import {
  snapshot_ticket_scratch,
  prune_ticket_scratch,
} from '../../conversation/worker_scratch.ts';
import { OWNERSHIP_FILE, RETENTION_SECONDS } from '../contracts.ts';
import {
  BUILD_CACHE_DIRECTORY,
  retired_ticket_folders,
  ticket_worktree,
} from '../../files/logic/ticket_folder.ts';
import type {
  CleanupResult,
  DirectoryIdentity,
  WorkspaceIdentity,
  MaybePromise,
  RetirementOptions,
  RetirementRecord,
  RetirementTarget,
  WorkspaceCleanupOptions,
  WorkspaceOptions,
  WorkspaceState,
  WorkspaceMarker,
} from '../contracts.ts';
import {
  admit,
  checkouts,
  entry_stat,
  git,
  json,
  read_workspace_identity,
  stat_sync,
  ticket_match,
  ticket_mentions,
  token,
  workspace_identity,
  write_json,
  write_json_sync,
} from './shared.ts';
import {
  cleanup_ticket_folder,
  clear_served_files,
  reason_to_keep,
  remove_throwaway_files,
  remove_anchored,
  unpublished_work,
  workspace_ticket_owners,
} from './safety.ts';

function clear_checkout(path: string): void {
  const marker_path = join(path, OWNERSHIP_FILE);
  const marker = JSON.parse(readFileSync(marker_path, 'utf8')) as WorkspaceMarker;
  for (const key of [
    'worktree',
    'repository',
    'branch',
    'preparing',
    'initial_commit',
    'checkout_kind',
    'temporary',
  ] as const)
    delete marker[key];
  write_json_sync(marker_path, { ...marker, workspace_id: token() });
}
export function detach_workspace(path: string, target: string, checkout_only: boolean): void {
  if (!checkout_only) {
    renameSync(path, target);
    return;
  }
  renameSync(ticket_worktree(path), ticket_worktree(target));
  try {
    clear_checkout(path);
  } catch (error) {
    renameSync(ticket_worktree(target), ticket_worktree(path));
    throw error;
  }
}
async function discard_preparation(target: string, checkout_only: boolean): Promise<void> {
  if (
    checkout_only &&
    (await entry_stat(target))?.isDirectory() &&
    !(await entry_stat(ticket_worktree(target)))
  ) {
    await unlink(join(target, OWNERSHIP_FILE)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    await rmdir(target);
  }
  const id = basename(target).split('-').at(-1)!;
  await unlink(join(dirname(target), id + '.json')).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
}

export async function prepare_workspace_retirement(
  path: string,
  state: WorkspaceState,
  options: RetirementOptions = {},
): Promise<RetirementTarget> {
  path = admit(path, options);
  if (
    (await entry_stat(path))?.isSymbolicLink() ||
    (await entry_stat(dirname(path)))?.isSymbolicLink()
  )
    return { reason: 'workspace path is a symlink' };
  const identity = options.identity ?? read_workspace_identity(path),
    actual = read_workspace_identity(path);
  if (actual.machine_id !== identity.machine_id || actual.workspace_id !== identity.workspace_id)
    return { reason: 'physical workspace identity changed' };
  const retired = admit(options.retired_root ?? retired_ticket_folders(dirname(path)), options);
  if ((await entry_stat(retired))?.isSymbolicLink())
    return { reason: 'retirement directory is a symlink' };
  await mkdir(retired, { recursive: true });
  const scratch_names = await (options.snapshot_ticket_scratch ?? snapshot_ticket_scratch)(
    state.ticket_id,
  );
  return {
    path: record_retirement(path, retired, state, identity, scratch_names, options.checkout_only),
  };
}

/** Write the recovery record only after admission, just before the move. */
function record_retirement(
  source: string,
  retired: string,
  state: WorkspaceState,
  identity: WorkspaceIdentity,
  scratch_names: readonly string[],
  checkout_only = false,
  build_cache?: DirectoryIdentity,
): string {
  const id = token();
  const target = join(
    retired,
    `${state.ticket_id}-${build_cache ? 'cache' : identity.workspace_id}-${id}`,
  );
  mkdirSync(retired, { recursive: true });
  if (!stat_sync(retired)?.isDirectory()) throw new Error('Invalid retirement directory');
  if (checkout_only) {
    mkdirSync(target);
    write_json_sync(
      join(target, OWNERSHIP_FILE),
      JSON.parse(readFileSync(join(source, OWNERSHIP_FILE), 'utf8')),
    );
  }
  write_json_sync(join(retired, id + '.json'), {
    source,
    target,
    ...state,
    ...identity,
    scratch_names,
    checkout_only,
    build_cache,
  } satisfies RetirementRecord);
  return target;
}
export async function retire_workspace(
  path: string,
  state: WorkspaceState,
  options: RetirementOptions = {},
): Promise<RetirementTarget> {
  const target = await prepare_workspace_retirement(path, state, options);
  if ('path' in target) {
    try {
      detach_workspace(path, target.path, options.checkout_only ?? false);
    } catch (error) {
      await discard_preparation(target.path, options.checkout_only ?? false);
      throw error;
    }
  }
  return target;
}
function same_directory(path: string, expected: DirectoryIdentity): boolean {
  const actual = stat_sync(path);
  return !!actual?.isDirectory() && actual.dev === expected.dev && actual.ino === expected.ino;
}

/** Only the moved directory is disposable. A retry never consults the live cache path. */
function detach_cache(
  source: string,
  retired: string,
  state: WorkspaceState,
  identity: WorkspaceIdentity,
  cache: DirectoryIdentity,
): string {
  const { dev, ino } = cache;
  const target = record_retirement(source, retired, state, identity, [], false, {
    dev,
    ino,
  });
  if (!same_directory(source, cache)) throw new Error('Build cache changed before removal');
  renameSync(source, target);
  return target;
}

async function remove_retired(path: string, options: WorkspaceOptions): Promise<string | null> {
  if (process.platform !== 'linux' && process.platform !== 'darwin')
    return 'safe removal is not supported on this platform yet';
  const id = basename(path).split('-').at(-1)!,
    record = await json<RetirementRecord>(join(dirname(path), id + '.json'));
  if (record.target !== path) return 'retirement target differs from its record';
  if (record.build_cache || basename(path).includes('-cache-')) {
    if (
      !record.build_cache ||
      basename(path) !== `${record.ticket_id}-cache-${id}` ||
      !same_directory(path, record.build_cache)
    )
      return 'Retired build cache changed before removal';
    await remove_anchored(path, options.signal, record.build_cache);
    return null;
  }
  for (const checkout of await checkouts(path))
    if ((await entry_stat(join(checkout, '.git')))?.isFile()) {
      const result = await git(checkout, ['worktree', 'repair', checkout], options);
      if (result.returncode) return `cannot repair retired worktree: ${result.stderr.trim()}`;
    }
  if (
    record.checkout_only &&
    (await entry_stat(record.source))?.isDirectory() &&
    !(await entry_stat(ticket_worktree(record.source)))
  ) {
    try {
      const identity = read_workspace_identity(record.source);
      if (
        identity.machine_id === record.machine_id &&
        identity.workspace_id === record.workspace_id
      )
        clear_checkout(record.source);
    } catch (error) {
      return `cannot recover retained Ticket folder ownership: ${String(error)}`;
    }
  }
  // The seven-day removal keeps the agent's logs in the Ticket folder. A retry
  // after an interruption returns them the same way. If a reopened Ticket has
  // a file with the same name, that newer file stays.
  const logs = join(path, LOGS_DIRECTORY);
  if (!record.checkout_only && (await entry_stat(logs))?.isDirectory()) {
    const kept = join(record.source, LOGS_DIRECTORY);
    await mkdir(kept, { recursive: true });
    for (const name of await readdir(logs))
      if (!(await entry_stat(join(kept, name)))) await rename(join(logs, name), join(kept, name));
  }
  const names = record.scratch_names ?? [];
  if (!Array.isArray(names) || names.some((name) => typeof name !== 'string'))
    return 'invalid retirement scratch snapshot';
  if (!(await (options.prune_ticket_scratch ?? prune_ticket_scratch)(record.ticket_id, names)))
    return 'Worker scratch is busy or not an owned real directory';
  return cleanup_ticket_folder(path, {
    signal: options.signal,
    admit_path: options.admit_path,
    git_execution: options.git_execution,
    // The pass decided before the folder moved. A retired copy goes without a second Git proof.
    own_work: 'discard',
  });
}
/**
 * Once a Ticket ends, its throwaway files go with no check of origin: build output,
 * dependencies, caches and scratch, including scratch clones that name other Tickets. The
 * clean waits while the checkout is on another Ticket's branch or holds a live Ticket's
 * worktree, and while a Worker of the Ticket is busy or uncertain. It is best effort: a
 * checkout that Git cannot clean fails the checks that follow.
 */
async function remove_own_throwaway_files(
  path: string,
  ticket_id: string,
  states: ReadonlyMap<string, WorkspaceState>,
  active: ReadonlySet<string>,
  options: WorkspaceCleanupOptions,
): Promise<void> {
  const checkout = ticket_worktree(path);
  if (options.apply === false || !(await entry_stat(join(checkout, '.git')))) return;
  try {
    const branch = await git(checkout, ['symbolic-ref', '--short', 'HEAD'], options);
    if ([...branch.stdout.matchAll(ticket_mentions)].some((match) => match[0] !== ticket_id))
      return;
    if (await reason_to_keep(checkout, states, active, options, 'discard')) return;
    await in_place(ticket_id, () => remove_throwaway_files(checkout, options), options);
  } catch (error) {
    options.signal?.throwIfAborted();
    console.warn('Ticket throwaway files could not be removed', checkout, error);
  }
}
function in_place(
  ticket_id: string,
  change: () => Promise<void>,
  options: WorkspaceCleanupOptions,
): MaybePromise<boolean> {
  return options.guard_in_place
    ? options.guard_in_place(ticket_id, change)
    : change().then(() => true);
}
/**
 * Within seven days of a Ticket's end, the checkout goes when origin holds its commits.
 * Otherwise its code and history wait for day seven.
 */
async function done_checkout_problem(
  path: string,
  ticket_id: string,
  states: ReadonlyMap<string, WorkspaceState>,
  active: ReadonlySet<string>,
  options: WorkspaceCleanupOptions,
): Promise<string | null> {
  const checkout = ticket_worktree(path);
  if (!(await entry_stat(join(checkout, '.git')))) return 'Ticket artifacts remain for seven days';
  if ((await workspace_ticket_owners(checkout, options)).some((owner) => owner !== ticket_id))
    return 'mixed Ticket ownership requires owner review';
  const kept = await reason_to_keep(checkout, states, active, options, 'discard');
  if (kept) return kept;
  const unpublished = await unpublished_work(path, options);
  return unpublished && `${unpublished}; the code waits for day seven`;
}
export async function retry_retired_workspaces(
  retired: string,
  options: WorkspaceOptions = {},
): Promise<CleanupResult> {
  retired = admit(retired, options);
  const result: CleanupResult = { removed: [], skipped: [] },
    info = await entry_stat(retired);
  if (!info?.isDirectory() || info.isSymbolicLink()) return result;
  for (const name of (await readdir(retired)).filter((name) => name.endsWith('.json')).sort()) {
    const record_path = join(retired, name);
    try {
      const record = await json<RetirementRecord>(record_path),
        target = admit(record.target, options);
      if (dirname(target) !== retired || (await entry_stat(target))?.isSymbolicLink())
        throw new Error('invalid retirement target');
      if (!(await entry_stat(target))) {
        await unlink(record_path);
        continue;
      }
      const reason = await remove_retired(target, options);
      if (reason === null) {
        result.removed.push(target);
        await unlink(record_path);
      } else result.skipped.push({ path: target, reason });
    } catch (error) {
      result.skipped.push({ path: record_path, reason: String(error) });
    }
  }
  return result;
}
/** The disk that removing `root` frees. A file with another hard link outside it frees nothing. */
async function allocated_bytes(root: string): Promise<number> {
  const info = await entry_stat(root);
  if (!info) return 0;
  if (!info.isDirectory()) return info.nlink > 1 ? 0 : info.blocks * 512;
  let total = 0;
  for (const name of await readdir(root))
    try {
      total += await allocated_bytes(join(root, name));
    } catch (error) {
      console.warn('retired workspace size could not be measured', join(root, name), error);
    }
  return total;
}
export async function cleanup_local_workspaces(
  tickets_root: string,
  states: ReadonlyMap<string, WorkspaceState>,
  now: number,
  options: WorkspaceCleanupOptions = {},
): Promise<CleanupResult> {
  tickets_root = admit(tickets_root, options);
  await mkdir(dirname(tickets_root), { recursive: true });
  const descriptor = await open(
    join(dirname(tickets_root), '.ticket-workspace-cleanup.lock'),
    constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    for (;;) {
      options.signal?.throwIfAborted();
      const error = flock(descriptor.fd, 'try-exclusive');
      if (!error) break;
      if (error !== os_constants.errno.EAGAIN && error !== os_constants.errno.EWOULDBLOCK)
        throw new Error('Cannot lock workspace cleanup');
      await setTimeout(20, undefined, { signal: options.signal });
    }
    const result = await cleanup_pass(tickets_root, states, now, options);
    if (options.apply !== false) {
      await clean_mirrors(now, options);
      if (options.npm_dependency_cache_root !== undefined)
        await clean_npm_dependency_cache(options.npm_dependency_cache_root, now).catch((error) => {
          options.signal?.throwIfAborted();
          console.warn('npm dependency cache cleanup failed', error);
        });
    }
    return result;
  } finally {
    await descriptor.close();
  }
}
async function cleanup_pass(
  tickets_root: string,
  states: ReadonlyMap<string, WorkspaceState>,
  now: number,
  options: WorkspaceCleanupOptions,
): Promise<CleanupResult> {
  const result: CleanupResult = { removed: [], skipped: [] },
    manifest: unknown[] = [],
    eligible: {
      path: string;
      served_files: boolean;
      checkout_only: boolean;
      workspace: DirectoryIdentity;
      identity?: WorkspaceIdentity;
      keep: boolean;
      cache?: DirectoryIdentity;
      report: { build_cache: string };
    }[] = [];
  const active = options.active_ticket_ids ?? new Set<string>();
  for (let root of [tickets_root, ...(options.extra_roots ?? [])]) {
    root = admit(root, options);
    const info = await entry_stat(root);
    if (!info?.isDirectory() || info.isSymbolicLink()) continue;
    for (const name of (await readdir(root)).sort()) {
      const path = admit(join(root, name), options);
      const entry = await entry_stat(path);
      if (entry?.isSymbolicLink()) continue;
      const ticket_id = ticket_match.exec(name)?.[1] ?? null,
        state = states.get(ticket_id ?? '');
      let cache: DirectoryIdentity | undefined;
      let identity: WorkspaceIdentity | undefined;
      let cache_outcome = 'absent';
      let reason: string | null,
        served_files = false;
      try {
        const output =
          root === tickets_root && entry?.isDirectory()
            ? await entry_stat(join(path, BUILD_CACHE_DIRECTORY))
            : null;
        if (output) cache_outcome = output.isDirectory() ? 'retained' : 'not a directory';
        if (root !== tickets_root)
          reason = 'legacy scratch outside Ticket files requires one-time owner review';
        else if (entry?.isDirectory() && (await readdir(path)).join('/') === LOGS_DIRECTORY)
          reason = 'only logs remain';
        else if (!state) reason = 'Ticket owner or end date is unknown; owner review required';
        else if (active.has(ticket_id!) || state.ended_at === null) reason = 'Ticket is active';
        // A folder without a workspace marker or a checkout holds only served files, such as the
        // home's copy of another machine's Ticket artifacts. It follows the same seven-day clock.
        else if (
          !(await entry_stat(join(path, OWNERSHIP_FILE))) &&
          !(await checkouts(path)).length
        ) {
          served_files = true;
          reason =
            state.deleted || now >= state.ended_at + RETENTION_SECONDS
              ? null
              : 'Ticket artifacts remain for seven days';
        }
        // Delete just deletes, and so does day seven: the whole folder goes now, without proof
        // that origin holds the work. Only the checks that protect other Tickets' work remain.
        else {
          if (output?.isDirectory()) {
            identity = read_workspace_identity(path, state.ticket_id);
            // A repository inside the cache can still own another Ticket's worktree.
            const cache_path = join(path, BUILD_CACHE_DIRECTORY);
            const hold = await reason_to_keep(cache_path, states, active, options, 'discard');
            if (hold) {
              cache_outcome = hold;
              result.skipped.push({ path: cache_path, reason: hold });
            } else {
              cache = output;
              cache_outcome = 'pending';
            }
          }
          await remove_own_throwaway_files(path, ticket_id!, states, active, options);
          reason =
            state.deleted || now >= state.ended_at + RETENTION_SECONDS
              ? await reason_to_keep(path, states, active, options, 'discard')
              : await done_checkout_problem(path, ticket_id!, states, active, options);
        }
      } catch (error) {
        options.signal?.throwIfAborted();
        reason = `cleanup inspection failed: ${String(error)}`;
      }
      const report = {
        build_cache: cache_outcome,
        path,
        ticket_id,
        ended_at: state?.ended_at ?? null,
        eligible_at:
          state?.ended_at == null ? null : state.ended_at + (state.deleted ? 0 : RETENTION_SECONDS),
        allocated_bytes: options.measure_size ? await allocated_bytes(path) : null,
        preservation_reason: reason,
      };
      manifest.push(report);
      if (reason) result.skipped.push({ path, reason });
      if ((!reason || cache) && entry?.isDirectory())
        eligible.push({
          workspace: entry,
          identity,
          keep: !!reason,
          cache,
          report,
          path,
          served_files,
          checkout_only: !state!.deleted && now < state!.ended_at! + RETENTION_SECONDS,
        });
    }
  }
  const write_report = () =>
    write_json(
      options.report_path ?? join(dirname(tickets_root), 'ticket-workspaces-cleanup.json'),
      {
        at: now,
        folders: manifest,
        ...(options.expired_simulator_records?.length
          ? { expired_simulator_records: options.expired_simulator_records }
          : {}),
      },
    );
  await write_report();
  if (options.apply === false) return result;
  const retired = admit(retired_ticket_folders(tickets_root), options);
  const retried = await retry_retired_workspaces(retired, options);
  result.removed.push(...retried.removed);
  result.skipped.push(...retried.skipped);
  for (const item of eligible) {
    const { path, served_files, checkout_only, keep, cache, report } = item;
    const cache_path = join(path, BUILD_CACHE_DIRECTORY);
    let detached_cache: string | undefined;
    try {
      const before = await options.before_remove?.(path);
      if (before) throw new Error(before);
      const state = states.get(ticket_match.exec(basename(path))![1]!)!;
      if (served_files) {
        let reason: string | null = null;
        const ran = await in_place(
          state.ticket_id,
          async () => {
            reason = await clear_served_files(path, options);
          },
          options,
        );
        if (!ran) reason = 'retirement authorization refused';
        if (reason) result.skipped.push({ path, reason });
        else result.removed.push(path);
        continue;
      }
      const identity = item.identity ?? workspace_identity(path, { create: false });
      const scratch = keep
        ? []
        : await (options.snapshot_ticket_scratch ?? snapshot_ticket_scratch)(state.ticket_id);
      let target: string | undefined;
      // Recheck the contents under the start lock after any Worker stop. The
      // same inode can gain a repository while the initial inventory waits.
      const inspect = async () => {
        if (!cache) return null;
        if (!same_directory(path, item.workspace)) return 'Ticket directory changed';
        if (!same_directory(cache_path, cache)) return 'Build cache changed before removal';
        return reason_to_keep(cache_path, states, active, options, 'discard');
      };
      // Finish the slow preparation before the final check. No await between
      // the locked identity checks and the renames, even when both can go.
      const detach = () => {
        options.signal?.throwIfAborted();
        if (!same_directory(path, item.workspace)) throw new Error('Ticket directory changed');
        const current = read_workspace_identity(path, state.ticket_id);
        if (
          current.machine_id !== identity.machine_id ||
          current.workspace_id !== identity.workspace_id
        )
          throw new Error('Workspace ownership changed');
        if (cache) {
          if (!same_directory(cache_path, cache))
            throw new Error('Build cache changed before removal');
          if (keep || checkout_only)
            detached_cache = detach_cache(cache_path, retired, state, identity, cache);
        }
        if (!keep) {
          target = record_retirement(path, retired, state, identity, scratch, checkout_only);
          detach_workspace(path, target, checkout_only);
        }
      };
      try {
        const hold = options.guard_retirement
          ? await options.guard_retirement(path, state, identity, detach, inspect)
          : await inspect();
        if (hold) throw new Error(hold);
        if (!options.guard_retirement) detach();
      } catch (error) {
        if (target) await discard_preparation(target, checkout_only);
        throw error;
      }
      if (target) {
        const reason = await remove_retired(target, options);
        if (reason) result.skipped.push({ path: target, reason });
        else result.removed.push(checkout_only ? ticket_worktree(path) : path);
        if (cache && !checkout_only)
          report.build_cache = reason ? 'detached: ' + reason : 'removed';
      }
    } catch (error) {
      const reason = `cleanup failed: ${String(error)}`;
      if (cache) report.build_cache = reason;
      result.skipped.push({ path: keep ? cache_path : path, reason });
    }
    if (detached_cache) {
      try {
        const reason = await remove_retired(detached_cache, options);
        if (reason) throw new Error(reason);
        report.build_cache = 'removed';
        result.removed.push(cache_path);
      } catch (error) {
        report.build_cache = `detached, retry pending: ${String(error)}`;
        result.skipped.push({ path: detached_cache, reason: report.build_cache });
      }
    }
  }
  if (eligible.some((item) => item.cache)) await write_report();
  return result;
}
