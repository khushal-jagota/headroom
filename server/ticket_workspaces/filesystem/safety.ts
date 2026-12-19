import { constants } from 'node:fs';
import { unlink, open, lstat, readdir, rmdir, readFile } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { path_is_within } from '../../core/path_containment.ts';
import { OWNERSHIP_FILE } from '../contracts.ts';
import {
  BUILD_CACHE_DIRECTORY,
  WORKTREE_DIRECTORY,
  ticket_worktree,
} from '../../files/logic/ticket_folder.ts';
import type {
  WorkspaceMarker,
  WorkspaceOptions,
  WorkspaceState,
  WorkspaceSafetyInspection,
} from '../contracts.ts';
import { remove_darwin_workspace } from './darwin_removal.ts';
import { LOGS_DIRECTORY } from '../../agent_homes/agent_home.ts';
import {
  admit,
  checkouts,
  entry_stat,
  git,
  json,
  ticket_match,
  ticket_mentions,
} from './shared.ts';
export async function recorded_checkout_problem(
  root: string,
  options: WorkspaceOptions,
): Promise<string | null> {
  const marker_path = join(root, OWNERSHIP_FILE);
  const info = await entry_stat(marker_path);
  if (info === null) return null;
  try {
    if (info.isSymbolicLink() || !info.isFile()) return 'workspace ownership evidence is invalid';
    const marker = await json<WorkspaceMarker>(marker_path);
    if (
      (marker.checkout_kind !== 'clone' && marker.repository == null) ||
      marker.worktree === undefined
    )
      return null;
    const checkout = ticket_worktree(root),
      metadata = await entry_stat(join(checkout, '.git'));
    if ((await entry_stat(checkout))?.isSymbolicLink() || !metadata || metadata.isSymbolicLink())
      return 'recorded Git checkout or its metadata is missing or invalid';
    const top = await git(checkout, ['rev-parse', '--show-toplevel'], options);
    if (top.returncode || resolve(top.stdout.trim()) !== resolve(checkout))
      return 'recorded Git checkout or its metadata is missing or invalid';
  } catch (error) {
    return `cannot inspect recorded Git checkout ownership: ${String(error)}`;
  }
  return null;
}
export async function workspace_ticket_owners(
  root: string,
  options: WorkspaceOptions = {},
): Promise<string[]> {
  root = admit(root, options);
  const owners = new Set<string>();
  for (const checkout of await checkouts(root)) {
    for (const part of [basename(root), ...relative(root, checkout).split(sep)]) {
      const match = ticket_match.exec(part);
      if (match) owners.add(match[1]!);
    }
    const branch = await git(checkout, ['symbolic-ref', '--short', 'HEAD'], options);
    for (const match of branch.stdout.matchAll(ticket_mentions)) owners.add(match[0]);
  }
  return [...owners].sort();
}
/** `discard` is for a deleted Ticket: its own work goes without proof that origin holds it.
 * Only the checks that protect other Tickets' work remain: mixed ownership, a live Ticket's
 * checkout, and a worktree outside the folder. */
export type OwnWork = 'protect' | 'discard';
export async function reason_to_keep(
  root: string,
  states?: ReadonlyMap<string, WorkspaceState>,
  active_ticket_ids: ReadonlySet<string> = new Set(),
  options: WorkspaceOptions = {},
  own_work: OwnWork = 'protect',
): Promise<string | null> {
  return (await inspect_workspace_safety(root, states, active_ticket_ids, options, own_work))
    .reason;
}

/** Keep the remote evidence from the same safety check for a move's branch proof. */
export async function inspect_workspace_safety(
  root: string,
  states?: ReadonlyMap<string, WorkspaceState>,
  active_ticket_ids: ReadonlySet<string> = new Set(),
  options: WorkspaceOptions = {},
  own_work: OwnWork = 'protect',
): Promise<WorkspaceSafetyInspection> {
  const advertised_refs = new Map<string, ReadonlyMap<string, string>>();
  const reason = await workspace_safety_problem(
    root,
    states,
    active_ticket_ids,
    options,
    advertised_refs,
    own_work,
  );
  return { reason, advertised_refs };
}

async function workspace_safety_problem(
  root: string,
  states: ReadonlyMap<string, WorkspaceState> | undefined,
  active_ticket_ids: ReadonlySet<string>,
  options: WorkspaceOptions,
  advertised_refs: Map<string, ReadonlyMap<string, string>>,
  own_work: OwnWork,
): Promise<string | null> {
  const protect = own_work === 'protect';
  root = admit(root, options);
  if (process.platform !== 'linux' && process.platform !== 'darwin')
    return 'safe removal is not supported on this platform yet';
  if (
    (await entry_stat(root))?.isSymbolicLink() ||
    (await entry_stat(dirname(root)))?.isSymbolicLink()
  )
    return 'workspace path is a symlink';
  const recorded = protect ? await recorded_checkout_problem(root, options) : null;
  if (recorded) return recorded;
  let found: string[];
  try {
    found = await checkouts(root);
  } catch (error) {
    return `cannot inspect workspace: ${String(error)}`;
  }
  const owner_root = basename(root) === BUILD_CACHE_DIRECTORY ? dirname(root) : root;
  const match = ticket_match.exec(basename(owner_root));
  // A checkout that names another Ticket can be that Ticket's work, live on another machine.
  if (match)
    try {
      if ((await workspace_ticket_owners(root, options)).some((owner) => owner !== match[1]))
        return 'mixed Ticket ownership requires owner review';
    } catch (error) {
      return `cannot inspect workspace ownership: ${String(error)}`;
    }
  for (const checkout of found)
    try {
      if (protect) {
        const tracked = await git(checkout, ['ls-files', '--stage'], options);
        if (tracked.returncode) return `Git cannot inspect tracked work in ${checkout}`;
        if (tracked.stdout.split('\n').some((line) => line.startsWith('160000 ')))
          return `submodules require owner review before cleanup: ${checkout}`;
      }
      if (states) {
        const owners: string[] = [];
        for (const part of [basename(root), ...relative(root, checkout).split(sep)]) {
          const match = ticket_match.exec(part);
          if (match) owners.push(match[1]!);
        }
        const branch = await git(checkout, ['symbolic-ref', '--short', 'HEAD'], options);
        owners.push(...[...branch.stdout.matchAll(ticket_mentions)].map((match) => match[0]));
        if (
          owners.some((owner) => {
            const state = states.get(owner);
            return active_ticket_ids.has(owner) || (state?.done_at === null && !state.deleted);
          })
        )
          return `holds a live Ticket worktree in ${checkout}`;
      }
      if (protect) {
        const status = await git(
          checkout,
          ['status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none'],
          options,
        );
        if (status.returncode) return `Git cannot read ${checkout}`;
        if (status.stdout.trim()) return `uncommitted work in ${checkout}`;
      }
      const main = (await entry_stat(checkout + '/.git'))?.isDirectory();
      if (main) {
        const linked = await git(checkout, ['worktree', 'list', '--porcelain'], options);
        if (linked.returncode) return `Git cannot inspect linked worktrees for ${checkout}`;
        for (const line of linked.stdout.split('\n'))
          if (line.startsWith('worktree ') && !path_is_within(root, line.slice(9)))
            return `repository still owns an external worktree: ${line.slice(9)}`;
      }
      if (!protect) continue;
      const remotes = await git(checkout, ['remote'], options);
      if (remotes.returncode || !remotes.stdout.trim().split('\n').includes('origin'))
        return `no origin copy can be verified for ${checkout}`;
      const advertised = await git(checkout, ['ls-remote', '--heads', '--tags', 'origin'], options);
      if (advertised.returncode) return `remote verification failed for ${checkout}`;
      const advertisement = new Map<string, string>();
      advertised_refs.set(checkout, advertisement);
      for (const line of advertised.stdout.trim().split('\n').filter(Boolean)) {
        const [revision, ref] = line.split(/\s+/);
        if (revision && ref) advertisement.set(ref, revision);
      }
      const hashes = await remote_commits(checkout, [...new Set(advertisement.values())], options);
      if (typeof hashes === 'string') return hashes;
      if (!hashes.size) return `no remote copy can be verified for ${checkout}`;
      const refs = ['HEAD'];
      const marker_root = basename(root) === WORKTREE_DIRECTORY ? dirname(root) : root;
      const marker_path = join(marker_root, OWNERSHIP_FILE);
      if (checkout === ticket_worktree(marker_root) && (await entry_stat(marker_path))?.isFile()) {
        const marker = await json<WorkspaceMarker>(marker_path);
        if (marker.branch) refs.push(`refs/heads/${marker.branch}`);
      }
      const unpublished = await git(
        checkout,
        ['rev-list', '-n', '1', ...refs, '--not', ...[...hashes].sort()],
        options,
      );
      if (unpublished.returncode) return `Git cannot compare remote work for ${checkout}`;
      if (unpublished.stdout.trim()) return `unpushed work in ${checkout}`;
    } catch (error) {
      return `Git inspection failed for ${checkout}: ${String(error)}`;
    }
  return null;
}

/** Fetch advertised revisions and return those that are commits, or the reason the proof failed. */
async function remote_commits(
  checkout: string,
  revisions: readonly string[],
  options: WorkspaceOptions,
): Promise<Set<string> | string> {
  const hashes = new Set<string>();
  if (!revisions.length) return hashes;
  // Single-branch partial clones lack unrelated advertised commits. Fetch them together
  // before object inspection, so cat-file does not lazily fetch each missing ref.
  // This proof uses the current advertisement, never stale remote-tracking refs.
  const fetched = await git(
    checkout,
    ['fetch', '--filter=blob:none', '--no-tags', 'origin', ...revisions],
    options,
  );
  if (fetched.returncode) return `remote object verification failed for ${checkout}`;
  // Peeling tags and excluding unavailable objects retains the same ancestry proof.
  const checked = await git(
    checkout,
    ['cat-file', '--batch-check=%(objectname) %(objecttype)'],
    options,
    revisions.map((revision) => `${revision}^{commit}\n`).join(''),
  );
  const objects = checked.stdout.trim().split('\n');
  if (checked.returncode || objects.length !== revisions.length)
    return `remote object verification failed for ${checkout}`;
  for (const [index, line] of objects.entries())
    if (/^[0-9a-f]{40,64} commit$/.test(line)) hashes.add(revisions[index]!);
  return hashes;
}

/**
 * Why an ended Ticket's checkout still holds commits that origin lacks, or null when origin
 * has them all. A commit counts as on origin when an origin branch or tag holds it, or a pull
 * request: GitHub keeps `refs/pull/<n>/head` after it deletes a merged branch. Any doubt is a
 * reason too. The caller keeps only the code and its history, and only until day seven.
 */
export async function unpublished_work(
  root: string,
  options: WorkspaceOptions = {},
): Promise<string | null> {
  root = admit(root, options);
  const recorded = await recorded_checkout_problem(root, options);
  if (recorded) return recorded;
  const checkout = ticket_worktree(root);
  try {
    const tracked = await git(checkout, ['ls-files', '--stage'], options);
    if (tracked.returncode) return `Git cannot inspect tracked work in ${checkout}`;
    if (tracked.stdout.split('\n').some((line) => line.startsWith('160000 ')))
      return `submodules require owner review before cleanup: ${checkout}`;
    const remotes = await git(checkout, ['remote'], options);
    if (remotes.returncode || !remotes.stdout.trim().split('\n').includes('origin'))
      return `no origin copy can be verified for ${checkout}`;
    const advertised = await git(
      checkout,
      ['ls-remote', 'origin', 'refs/heads/*', 'refs/tags/*', 'refs/pull/*/head'],
      options,
    );
    if (advertised.returncode) return `remote verification failed for ${checkout}`;
    const pull_requests = new Set<string>(),
      branches_and_tags = new Set<string>();
    for (const line of advertised.stdout.trim().split('\n').filter(Boolean)) {
      const [revision, ref] = line.split(/\s+/);
      if (!revision || !ref) continue;
      (ref.startsWith('refs/pull/') ? pull_requests : branches_and_tags).add(revision);
    }
    // HEAD and every local branch. A commit on any of them that origin lacks is unpushed work.
    const head = await git(checkout, ['rev-parse', '--verify', 'HEAD^{commit}'], options);
    const branches = await git(
      checkout,
      ['for-each-ref', '--format=%(objectname)', 'refs/heads'],
      options,
    );
    if (head.returncode || branches.returncode) return `Git cannot read the commits in ${checkout}`;
    const tips = [
      ...new Set([head.stdout.trim(), ...branches.stdout.trim().split('\n')].filter(Boolean)),
    ];
    // A tip that origin advertises is published with all of its history. A pull request head
    // is checked only this way, so the check never downloads every pull request.
    const remaining = tips.filter((tip) => !pull_requests.has(tip) && !branches_and_tags.has(tip));
    if (!remaining.length) return null;
    const hashes = await remote_commits(checkout, [...branches_and_tags], options);
    if (typeof hashes === 'string') return hashes;
    if (!hashes.size) return `no remote copy can be verified for ${checkout}`;
    const unpublished = await git(
      checkout,
      ['rev-list', '-n', '1', ...remaining, '--not', ...[...hashes].sort()],
      options,
    );
    if (unpublished.returncode) return `Git cannot compare remote work for ${checkout}`;
    return unpublished.stdout.trim() ? `unpushed work in ${checkout}` : null;
  } catch (error) {
    return `Git inspection failed for ${checkout}: ${String(error)}`;
  }
}

/** Delete every untracked and ignored file: build output, dependencies, caches and scratch. */
export async function remove_throwaway_files(
  checkout: string,
  options: WorkspaceOptions = {},
): Promise<void> {
  await git(admit(checkout, options), ['clean', '-ffdxq'], options);
}

/**
 * A folder without a workspace marker holds only files that this machine serves, such as the
 * home's copy of another machine's Ticket artifacts. Remove everything in it except `logs/`.
 */
export async function clear_served_files(
  root: string,
  options: WorkspaceOptions = {},
): Promise<string | null> {
  root = admit(root, options);
  const root_identity = await lstat(root);
  if (!root_identity.isDirectory() || root_identity.isSymbolicLink())
    return 'Ticket folder is not a directory';
  if (await entry_stat(join(root, OWNERSHIP_FILE)))
    return 'the folder gained a workspace marker before removal';
  if ((await checkouts(root)).length)
    return 'a folder without a workspace marker holds a Git checkout';
  const names = await readdir(root);
  for (const name of names) {
    if (name === LOGS_DIRECTORY) continue;
    const path = join(root, name);
    await remove_anchored(path, options.signal, await lstat(path), root_identity);
  }
  // A folder with no logs goes too, so it is not reported again on every pass.
  if (!names.includes(LOGS_DIRECTORY))
    await remove_anchored(root, options.signal, root_identity, await lstat(dirname(root)));
  return null;
}

/** Linux procfs supplies fd-relative names without another native binding.
 * Every directory is opened without following its final component. Descendant
 * names resolve through that held descriptor even if an ancestor is replaced.
 */
export async function remove_anchored(
  root: string,
  signal?: AbortSignal,
  identity?: { dev: number; ino: number },
  parent_identity?: { dev: number; ino: number },
  ancestors?: ReadonlyMap<string, { dev: number; ino: number }>,
): Promise<void> {
  if (process.platform === 'darwin') {
    await remove_darwin_workspace(root, signal, identity, parent_identity, ancestors);
    return;
  }
  const flags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
  const fd_path = (handle: FileHandle) => `/proc/self/fd/${handle.fd}`;
  let parent = await open('/', flags);
  try {
    let cursor = '/';
    for (const part of dirname(resolve(root)).split('/').filter(Boolean)) {
      signal?.throwIfAborted();
      const next = await open(`${fd_path(parent)}/${part}`, flags);
      await parent.close();
      parent = next;
      cursor = join(cursor, part);
      const expected = ancestors?.get(cursor);
      if (expected) {
        const actual = await parent.stat();
        if (actual.dev !== expected.dev || actual.ino !== expected.ino)
          throw new Error('Workspace ancestor directory changed before removal');
      }
    }
    const attached_parent = await parent.stat();
    async function remove_entry(
      parent: FileHandle,
      name: string,
      identity?: { dev: number; ino: number },
    ): Promise<void> {
      signal?.throwIfAborted();
      const path = `${fd_path(parent)}/${name}`;
      const expected = await lstat(path);
      if (expected.dev !== attached_parent.dev)
        throw new Error('Workspace removal cannot cross a filesystem boundary');
      if (identity && (expected.dev !== identity.dev || expected.ino !== identity.ino))
        throw new Error('Workspace directory identity changed before removal');
      if (!expected.isDirectory()) {
        // unlink never follows the final component, including a replacement link.
        await unlink(path);
        return;
      }
      const directory = await open(path, flags);
      try {
        const opened = await directory.stat();
        if (opened.dev !== expected.dev || opened.ino !== expected.ino)
          throw new Error('Workspace directory changed before removal');
        for (const child of await readdir(fd_path(directory))) await remove_entry(directory, child);
        const attached = await lstat(path);
        if (!attached.isDirectory() || attached.dev !== opened.dev || attached.ino !== opened.ino)
          throw new Error('Workspace directory changed during removal');
        // rmdir does not follow a final symlink or recurse into a replacement.
        await rmdir(path);
      } finally {
        await directory.close();
      }
    }
    if (parent_identity) {
      if (
        attached_parent.dev !== parent_identity.dev ||
        attached_parent.ino !== parent_identity.ino
      )
        throw new Error('Workspace parent directory changed before removal');
    }
    await remove_entry(parent, basename(root), identity);
  } finally {
    await parent.close();
  }
}

export async function cleanup_ticket_folder(
  root: string,
  options: WorkspaceOptions & {
    states?: ReadonlyMap<string, WorkspaceState>;
    active_ticket_ids?: ReadonlySet<string>;
    before_remove?: (path: string) => string | null | Promise<string | null>;
    own_work?: OwnWork;
  } = {},
): Promise<string | null> {
  root = admit(root, options);
  const root_identity = await lstat(root),
    parent_identity = await lstat(dirname(root));
  const reason = await reason_to_keep(
    root,
    options.states,
    options.active_ticket_ids,
    options,
    options.own_work,
  );
  if (reason !== null) return reason;
  if (options.before_remove) {
    const reason = await options.before_remove(root);
    if (reason !== null) return reason;
  }
  const attached_root = await lstat(root),
    attached_parent = await lstat(dirname(root));
  if (
    attached_root.dev !== root_identity.dev ||
    attached_root.ino !== root_identity.ino ||
    attached_parent.dev !== parent_identity.dev ||
    attached_parent.ino !== parent_identity.ino
  )
    return 'Workspace directory changed before removal';
  const custody = new Map([
    [root, root_identity],
    [dirname(root), parent_identity],
  ]);
  for (const checkout of (await checkouts(root)).reverse())
    if ((await entry_stat(checkout + '/.git'))?.isFile()) {
      const common = await git(
        checkout,
        ['rev-parse', '--path-format=absolute', '--git-common-dir'],
        options,
      );
      if (common.returncode) return `Git cannot locate the repository for ${checkout}`;
      const metadata = await git(checkout, ['rev-parse', '--absolute-git-dir'], options);
      if (metadata.returncode) return `Git cannot locate worktree metadata for ${checkout}`;
      const admin = resolve(metadata.stdout.trim()),
        common_root = resolve(common.stdout.trim());
      if (dirname(admin) !== join(common_root, 'worktrees'))
        return `Git cannot verify worktree metadata for ${checkout}`;
      if (await entry_stat(join(admin, 'locked'))) return `Git worktree is locked: ${checkout}`;
      const admin_identity = await lstat(admin);
      const backlink = await readFile(join(admin, 'gitdir'), 'utf8');
      if (!admin_identity.isDirectory() || resolve(backlink.trim()) !== resolve(checkout, '.git'))
        return `Git cannot verify worktree metadata for ${checkout}`;
      const checkout_identity = await lstat(checkout);
      // Git's own worktree remove recursively deletes by pathname. Delete the
      // checkout and its exact validated registration through held descriptors.
      await remove_anchored(checkout, options.signal, checkout_identity, undefined, custody);
      await remove_anchored(admin, options.signal, admin_identity);
    }
  await remove_anchored(root, options.signal, root_identity, parent_identity);
  return null;
}
