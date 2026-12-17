import { OneShotChildren } from '../lifecycle/one_shot_children.ts';
import { pathToFileURL } from 'node:url';
import * as workspace_git from './filesystem/shared.ts';
import * as child_git from '../environments/ticket_scratch/collect.ts';
import { inspect_work_move } from './filesystem/work_move.ts';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  lstatSync,
  existsSync,
  writeFileSync,
  readFileSync,
  symlinkSync,
  rmSync,
  renameSync,
  readdirSync,
  utimesSync,
  openSync,
  closeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { BackendCommands } from '../conversation/snapshot/commands.ts';
import {
  open_directory_descriptor,
  close_native_descriptor,
  stat_darwin_entry,
} from '../executor/machine/platform.ts';
import { basename, join, dirname, resolve, sep } from 'node:path';
import { path_is_within } from '../core/path_containment.ts';
import {
  retry_retired_workspaces,
  cleanup_ticket_folder,
  cleanup_local_workspaces,
  prepare_workspace_retirement,
  retire_workspace,
  read_workspace_identity,
  reason_to_keep,
  workspace_identity,
  prepare_workspace,
} from './filesystem.ts';
import { flock } from '../core/locks/flock.ts';
import { clean_mirrors, warm_mirror } from './filesystem/mirror.ts';
import { git, ticket_match } from './filesystem/shared.ts';
import { RETENTION_SECONDS } from './contracts.ts';
import type { WorkspaceOptions, WorkspaceCleanupOptions } from './contracts.ts';

const swap = vi.hoisted(() => ({
  mounted: undefined as ((name: string) => boolean) | undefined,
  before_open: undefined as ((path: string) => void) | undefined,
  before_native_open: undefined as ((name: string) => void) | undefined,
}));
vi.mock('../executor/machine/platform.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../executor/machine/platform.ts')>();
  return {
    ...actual,
    stat_darwin_entry: (parent: number, name: string) => {
      const entry = actual.stat_darwin_entry(parent, name);
      if (swap.mounted?.(name)) entry.dev++;
      return entry;
    },
    open_relative: (...args: Parameters<typeof actual.open_relative>) => {
      swap.before_native_open?.(args[1]);
      return actual.open_relative(...args);
    },
  };
});
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      const entry = await actual.lstat(...args);
      const path = String(args[0]);
      if (entry && path.startsWith('/proc/self/fd/') && swap.mounted?.(basename(path))) entry.dev++;
      return entry;
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      swap.before_open?.(String(args[0]));
      return actual.open(...args);
    },
  };
});
let root: string;
// A nested fixture belongs to its enclosing Ticket. The private root still
// bounds every filesystem operation, while product ownership checks remain intact.
const ticket =
  realpathSync(tmpdir())
    .split(sep)
    .reverse()
    .map((part) => ticket_match.exec(part)?.[1])
    .find((owner) => owner !== undefined) ?? 't_01234567';
// Every product entry and Git call is admitted against this test's fresh physical root.
function admit(path: string): string {
  path = resolve(path);
  if (!path_is_within(root, path)) throw new Error('outside synthetic root');
  let existing = path;
  while (!existsSync(existing)) existing = dirname(existing);
  if (!path_is_within(root, realpathSync(existing))) throw new Error('synthetic symlink escape');
  return path;
}
const options: WorkspaceOptions = {
  admit_path: admit,
  snapshot_ticket_scratch: () => [],
  prune_ticket_scratch: () => true,
};
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'panels-workspaces-proof-')));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});
function folder(name = ticket): string {
  const path = admit(join(root, 'files', 'tickets', name));
  mkdirSync(path, { recursive: true });
  return path;
}
async function command(path: string, args: string[], input?: string): Promise<string> {
  const result = await git(admit(path), args, options, input);
  expect(result.stderr, args.join(' ')).toBeDefined();
  expect(result.returncode, result.stderr).toBe(0);
  return result.stdout.trim();
}

/** A bare origin and a project whose one commit is pushed to it. */
async function published_project(files: Record<string, string>) {
  const remote = join(root, 'origin.git'),
    project = join(root, 'project');
  mkdirSync(remote);
  mkdirSync(project);
  await command(remote, ['init', '--bare']);
  await command(remote, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  await command(project, ['init', '-b', 'main']);
  await command(project, ['config', 'user.email', 'proof@example.test']);
  await command(project, ['config', 'user.name', 'Synthetic proof']);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(project, name), text);
  await command(project, ['add', '.']);
  await command(project, ['commit', '-m', 'published']);
  await command(project, ['remote', 'add', 'origin', remote]);
  await command(project, ['push', 'origin', 'main']);
  return { remote, project };
}

// Risk: the selected branch differs from the Project default, and later edits must not move existing work.
test('new checkout starts from the selected branch and an existing checkout stays put', async () => {
  const { remote, project } = await published_project({ 'tracked.txt': 'main' });
  await command(project, ['switch', '-c', 'feature/shared']);
  writeFileSync(join(project, 'tracked.txt'), 'feature');
  await command(project, ['commit', '-am', 'feature']);
  await command(project, ['push', 'origin', 'feature/shared']);
  const path = folder();
  const checkout = await prepare_workspace(
    path,
    ticket,
    { repository_url: remote, default_branch: 'main', starting_branch: 'feature/shared' },
    options,
  );
  expect(readFileSync(join(checkout, 'tracked.txt'), 'utf8')).toBe('feature');
  await prepare_workspace(
    path,
    ticket,
    { repository_url: remote, default_branch: 'main' },
    options,
  );
  expect(readFileSync(join(checkout, 'tracked.txt'), 'utf8')).toBe('feature');
  await expect(
    prepare_workspace(
      folder('t_missing'),
      't_missing',
      { repository_url: remote, default_branch: 'missing' },
      options,
    ),
  ).rejects.toThrow(/Cannot clone/);
});

test('the synthetic guard rejects outside paths and symlink escapes before product dispatch', () => {
  expect(() => admit('/home/vps/Deployments/Panels')).toThrow('outside synthetic root');
  expect(() => admit('/home/vps/Deployments/Panels/current/data/files/tickets/' + ticket)).toThrow(
    'outside synthetic root',
  );
  symlinkSync(dirname(root), join(root, 'escape'), 'dir');
  expect(() => admit(join(root, 'escape', 'missing'))).toThrow('synthetic symlink escape');
});

test('identity rejects replacement during retirement and preparation resumes the same artifact-only folder', async () => {
  const path = folder(),
    identity = workspace_identity(admit(path));
  expect(await prepare_workspace(path, ticket, null, options)).toBe(join(path, 'worktree'));
  expect(await prepare_workspace(path, ticket, null, options)).toBe(join(path, 'worktree'));
  await expect(
    prepare_workspace(
      path,
      ticket,
      { repository_url: 'https://example.invalid/repo.git' },
      options,
    ),
  ).rejects.toThrow('Ticket workspace repository or path changed');
  renameSync(path, join(root, 'older'));
  mkdirSync(path);
  const replacement = workspace_identity(admit(path));
  expect(replacement.workspace_id).not.toBe(identity.workspace_id);
  expect(
    await prepare_workspace_retirement(
      path,
      { ticket_id: ticket, ended_at: 0, deleted: false },
      { ...options, identity },
    ),
  ).toEqual({ reason: 'physical workspace identity changed' });
  expect(read_workspace_identity(admit(path))).toEqual(replacement);
});

// A retry after a restart must be bound to the detached cache, even if the
// workspace marker survives. Existing workspace tests only swap the entire Ticket.
test.skipIf(!['linux', 'darwin'].includes(process.platform))(
  'cache cleanup rejects links and swaps, stops at a mount and retries only the partially removed cache',
  async () => {
    const path = folder(),
      cache = join(path, 'build-cache');
    const identity = workspace_identity(path);
    const shared = join(root, 'shared');
    mkdirSync(shared);
    writeFileSync(join(shared, 'sentinel'), 'shared');
    // On the default Mac volume the alternate spelling is the same directory entry.
    const spelling = process.platform === 'darwin' ? join(path, 'Build-Cache') : cache;
    symlinkSync(shared, spelling, 'dir');
    const states = new Map([[ticket, { ticket_id: ticket, ended_at: 0, deleted: false }]]);
    await cleanup_local_workspaces(dirname(path), states, 1, options);
    expect(lstatSync(cache).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(shared, 'sentinel'), 'utf8')).toBe('shared');
    rmSync(spelling);
    mkdirSync(spelling);
    const pass = (
      guard_retirement: NonNullable<WorkspaceCleanupOptions['guard_retirement']>,
      signal?: AbortSignal,
    ) =>
      cleanup_local_workspaces(dirname(path), states, 1, { ...options, guard_retirement, signal });
    // Live and backlogged Tickets have no end time. A reopen after the batch
    // read, uncertain activity and a timeout can all veto a stale Done result.
    await cleanup_local_workspaces(
      dirname(path),
      new Map([[ticket, { ticket_id: ticket, ended_at: null, deleted: false }]]),
      1,
      options,
    );
    await cleanup_local_workspaces(dirname(path), states, 1, {
      ...options,
      active_ticket_ids: new Set([ticket]),
    });
    await pass(() => 'reopened');
    await pass(() => {
      throw new Error('timeout');
    });
    expect(existsSync(cache)).toBe(true);
    const outcome = () =>
      JSON.parse(readFileSync(join(root, 'files', 'ticket-workspaces-cleanup.json'), 'utf8'))
        .folders[0].build_cache;
    expect(outcome()).toContain('timeout');
    const cancel = new AbortController();
    await pass((_path, _state, _identity, detach) => {
      cancel.abort();
      detach();
      return null;
    }, cancel.signal);
    expect(existsSync(cache)).toBe(true);
    await pass((_path, _state, _identity, detach) => {
      renameSync(cache, join(root, 'first'));
      mkdirSync(cache);
      detach();
      return null;
    });
    expect(outcome()).toContain('Build cache changed');
    expect(existsSync(cache)).toBe(true);
    // Simulate st_dev at the descriptor-relative lookup. No mount privileges
    // are needed. Whichever child comes second must survive with its contents.
    for (const name of ['volume-a', 'volume-b']) {
      mkdirSync(join(cache, name));
      writeFileSync(join(cache, name, 'sentinel'), 'mounted');
    }
    let first: string | undefined;
    swap.mounted = (name) => {
      if (!name.startsWith('volume-')) return false;
      first ??= name;
      return name !== first;
    };
    try {
      await cleanup_local_workspaces(dirname(path), states, 1, options);
    } finally {
      swap.mounted = undefined;
    }
    expect(existsSync(cache)).toBe(false);
    expect(outcome()).toContain('filesystem boundary');
    const retired = join(root, 'files', '.ticket-retired');
    const target = join(
      retired,
      readdirSync(retired).find((name) => !name.endsWith('.json'))!,
    );
    const mounted = first === 'volume-a' ? 'volume-b' : 'volume-a';
    expect(readdirSync(target)).toEqual([mounted]);
    expect(readFileSync(join(target, mounted, 'sentinel'), 'utf8')).toBe('mounted');
    mkdirSync(spelling);
    writeFileSync(join(spelling, 'new'), 'new build');
    renameSync(target, join(root, 'detached'));
    mkdirSync(target);
    expect((await retry_retired_workspaces(retired, options)).removed).toEqual([]);
    expect(existsSync(target)).toBe(true);
    renameSync(target, join(root, 'replacement'));
    renameSync(join(root, 'detached'), target);
    expect((await retry_retired_workspaces(retired, options)).removed).toEqual([target]);
    expect(readFileSync(join(cache, 'new'), 'utf8')).toBe('new build');
    expect(read_workspace_identity(path)).toEqual(identity);
  },
);

test.skipIf(!['linux', 'darwin'].includes(process.platform))(
  'inventory precedes detach and scratch deletion uses only the recorded snapshot',
  async () => {
    const path = folder();
    writeFileSync(join(path, 'artifact.txt'), 'saved');
    workspace_identity(admit(path));
    const states = new Map([[ticket, { ticket_id: ticket, ended_at: 0, deleted: false }]]);
    let before = false,
      snapshot = false,
      pruned: readonly string[] = [];
    const result = await cleanup_local_workspaces(admit(dirname(path)), states, RETENTION_SECONDS, {
      ...options,
      before_remove: () => {
        const manifest = JSON.parse(
          readFileSync(admit(join(root, 'files', 'ticket-workspaces-cleanup.json')), 'utf8'),
        );
        expect(manifest.folders[0].preservation_reason).toBeNull();
        expect(existsSync(path)).toBe(true);
        before = true;
        return null;
      },
      snapshot_ticket_scratch: () => {
        expect(before).toBe(true);
        snapshot = true;
        return [`${ticket}-123abc`];
      },
      prune_ticket_scratch: (id, names) => {
        expect(snapshot).toBe(true);
        expect(id).toBe(ticket);
        pruned = names;
        return true;
      },
    });
    expect(result).toEqual({ removed: [path], skipped: [] });
    expect(pruned).toEqual([`${ticket}-123abc`]);
    expect(existsSync(path)).toBe(false);
  },
);

test.skipIf(!['linux', 'darwin'].includes(process.platform))(
  'remote advertisements, rather than stale tracking refs, prove the last remote copy',
  async () => {
    const remote = admit(join(root, 'remote.git'));
    mkdirSync(remote);
    await command(remote, ['init', '--bare']);
    const path = folder(),
      checkout = admit(join(path, 'repository'));
    mkdirSync(checkout);
    await command(checkout, ['init']);
    await command(checkout, ['config', 'user.email', 'proof@example.test']);
    await command(checkout, ['config', 'user.name', 'Synthetic proof']);
    writeFileSync(join(checkout, 'tracked.txt'), 'published');
    await command(checkout, ['add', '.']);
    await command(checkout, ['commit', '-m', 'published']);
    await command(checkout, ['remote', 'add', 'origin', remote]);
    await command(checkout, ['push', 'origin', 'HEAD:refs/heads/published']);
    const revision = await command(checkout, ['rev-parse', 'HEAD']);
    const advertised = Array.from({ length: 80 }, (_, index) => `refs/heads/advertised-${index}`);
    await command(
      remote,
      ['update-ref', '--stdin'],
      advertised.map((ref) => `create ${ref} ${revision}\n`).join(''),
    );
    // Risk: a batch must retain tag peeling and reject unavailable/non-commit objects.
    await command(checkout, ['tag', '-a', 'release-proof', '-m', 'Published tag']);
    const blob = await command(checkout, ['rev-parse', 'HEAD:tracked.txt']);
    await command(checkout, ['tag', 'blob-proof', blob]);
    await command(checkout, ['push', 'origin', '--tags']);
    const original_git = workspace_git.git;
    const git_calls = vi.spyOn(workspace_git, 'git');
    const began = performance.now();
    expect(await reason_to_keep(path, undefined, undefined, options)).toBeNull();
    console.info(
      `Many-ref source proof: ${git_calls.mock.calls.length} Git calls, ${git_calls.mock.calls.filter((call) => call[1][0] === 'cat-file').length} object checks, ${(performance.now() - began).toFixed(1)} ms`,
    );
    expect(git_calls.mock.calls.filter((call) => call[1][0] === 'cat-file')).toHaveLength(1);
    git_calls.mockRestore();
    // If an advertised object cannot be fetched, retain the workspace conservatively.
    const unavailable = vi
      .spyOn(workspace_git, 'git')
      .mockImplementation(async (directory, args, supplied_options, input) => {
        const result = await original_git(directory, args, supplied_options, input);
        return args[0] === 'ls-remote'
          ? { ...result, stdout: result.stdout + `${'f'.repeat(40)}\trefs/heads/unavailable\n` }
          : result;
      });
    expect(await reason_to_keep(path, undefined, undefined, options)).toBe(
      `remote object verification failed for ${checkout}`,
    );
    unavailable.mockRestore();
    // Git maintenance can pack refs. Delete through Git instead of assuming loose files.
    await command(remote, ['pack-refs', '--all', '--prune']);
    await command(
      remote,
      ['update-ref', '--stdin'],
      [...advertised, 'refs/heads/published'].map((ref) => `delete ${ref}\n`).join(''),
    );
    // An annotated tag alone still proves the published commit.
    expect(await reason_to_keep(path, undefined, undefined, options)).toBeNull();
    await command(remote, ['update-ref', '-d', 'refs/tags/release-proof']);
    // A tag that points to a blob cannot prove the commit.
    expect(await reason_to_keep(path, undefined, undefined, options)).toBe(
      `no remote copy can be verified for ${checkout}`,
    );
    await command(remote, ['update-ref', '-d', 'refs/tags/blob-proof']);
    expect(await reason_to_keep(path, undefined, undefined, options)).toBe(
      `no remote copy can be verified for ${checkout}`,
    );
    // The folder and its commit survive the failed proof.
    expect(readFileSync(join(checkout, 'tracked.txt'), 'utf8')).toBe('published');
    // Reuse this populated remote fixture to prove exact linked-worktree bookkeeping.
    const primary = admit(join(root, 'primary'));
    renameSync(checkout, primary);
    await command(primary, ['push', 'origin', 'HEAD:refs/heads/published']);
    // Retained linked worktrees still resume and remove their exact registration.
    const managed = join(path, 'worktree');
    await command(primary, ['worktree', 'add', '-b', `ticket/${ticket}`, managed]);
    writeFileSync(
      join(path, '.panels-workspace.json'),
      JSON.stringify({
        ...workspace_identity(path),
        ticket_id: ticket,
        repository: primary,
        branch: `ticket/${ticket}`,
        worktree: managed,
        preparing: false,
      }),
    );
    expect(await prepare_workspace(path, ticket, null, options)).toBe(managed);
    const other = admit(join(root, 'unrelated')),
      locked = admit(join(root, 'locked'));
    await command(primary, ['worktree', 'add', '-b', 'unrelated', other]);
    await command(primary, ['worktree', 'add', '-b', 'locked', locked]);
    await command(primary, ['worktree', 'lock', locked]);
    expect(await cleanup_ticket_folder(path, options)).toBeNull();
    const listing = await command(primary, ['worktree', 'list', '--porcelain']);
    expect(listing).not.toContain(`worktree ${managed}`);
    expect(listing).not.toContain('prunable');
    expect(listing).toContain(`worktree ${other}`);
    expect(listing).toContain(`worktree ${locked}`);
    expect(listing).toContain('locked');
    expect(readFileSync(join(other, 'tracked.txt'), 'utf8')).toBe('published');
    expect(readFileSync(join(locked, 'tracked.txt'), 'utf8')).toBe('published');
    await command(primary, ['fsck', '--no-dangling']);
  },
);

// Gap: linked-worktree safety does not prove independent clone custody or checkout-only detach.
test.skipIf(!['linux', 'darwin'].includes(process.platform))(
  'independent clones retire their checkout before artifacts and retain their original source',
  async () => {
    const { remote, project } = await published_project({ 'tracked.txt': 'published' });
    const path = folder(),
      checkout = await prepare_workspace(
        path,
        ticket,
        { repository_url: remote, default_branch: 'main' },
        options,
      );
    expect(lstatSync(join(checkout, '.git')).isDirectory()).toBe(true);
    expect(await command(checkout, ['remote', 'get-url', 'origin'])).toBe(remote);
    // Risk: a single-branch clone left origin/main and feature branches out of the checkout.
    expect(await command(checkout, ['config', '--get-all', 'remote.origin.fetch'])).toBe(
      '+refs/heads/*:refs/remotes/origin/*',
    );
    expect(
      await prepare_workspace(
        path,
        ticket,
        { repository_url: remote, default_branch: 'main' },
        options,
      ),
    ).toBe(checkout);
    expect(readFileSync(join(path, 'AGENTS.md'), 'utf8')).toContain('## logs/');
    expect(readFileSync(join(path, 'CLAUDE.md'), 'utf8')).toContain('## logs/');
    const marker = read_workspace_identity(path);
    writeFileSync(join(path, 'artifacts', 'keep.txt'), 'review evidence');
    const states = new Map([[ticket, { ticket_id: ticket, ended_at: 0, deleted: false }]]);
    const cache = join(path, 'build-cache');
    mkdirSync(cache);
    const guard = vi.fn((_path, _state, _identity, detach) => {
      detach();
      return null;
    });
    const retired = await cleanup_local_workspaces(dirname(path), states, 1, {
      ...options,
      guard_retirement: guard,
    });
    expect(guard).toHaveBeenCalledTimes(1);
    expect(retired.removed).toContain(checkout);
    expect(existsSync(cache)).toBe(false);
    expect(existsSync(checkout)).toBe(false);
    expect(readFileSync(join(path, 'artifacts', 'keep.txt'), 'utf8')).toBe('review evidence');
    expect(read_workspace_identity(path).workspace_id).not.toBe(marker.workspace_id);
    expect(readFileSync(join(project, 'tracked.txt'), 'utf8')).toBe('published');
    // An earlier pass can already have removed the checkout before the cache rule shipped.
    mkdirSync(cache);
    symlinkSync(project, join(cache, 'shared'), 'dir');
    const without_checkout = await cleanup_local_workspaces(dirname(path), states, 2, options);
    expect(without_checkout.removed).toEqual([cache]);
    expect(existsSync(cache)).toBe(false);
    expect(readFileSync(join(project, 'tracked.txt'), 'utf8')).toBe('published');
    expect(readFileSync(join(path, 'artifacts', 'keep.txt'), 'utf8')).toBe('review evidence');
    // A repository is shared if a worktree outside the cache depends on it.
    await command(root, ['clone', remote, cache]);
    const linked = join(root, 'external');
    const held = await cleanup_local_workspaces(dirname(path), states, 3, {
      ...options,
      // The repository gains a dependent worktree after the initial scan.
      async before_remove() {
        await command(cache, ['worktree', 'add', '--detach', linked]);
        return null;
      },
    });
    expect(held.skipped.some(({ reason }) => reason.includes('external worktree'))).toBe(true);
    expect(await command(linked, ['show', 'HEAD:tracked.txt'])).toBe('published');
    await command(cache, ['worktree', 'remove', linked]);
    const expired = await cleanup_local_workspaces(
      dirname(path),
      states,
      RETENTION_SECONDS,
      options,
    );
    expect(expired.removed).toContain(path);
    expect(readdirSync(path)).toEqual(['logs']);
  },
);

// Risk: Xcode (DerivedData, or a named variant such as DerivedData-optimised) and SwiftPM
// (.build) keep package clones that borrow objects and origin from a sibling copy by absolute
// path. After the checkout moves into the retired folder Git cannot read them, and the retired
// copy stayed forever (13.5 GB on Mac 1). Gap: no fixture nests a shared clone in a retired
// checkout. Reuses the real-Git clone fixture of the test above.
test.skipIf(!['linux', 'darwin'].includes(process.platform))(
  'package clones in DerivedData folders and .build do not hold back a retired checkout',
  async () => {
    const { remote, project } = await published_project({
      '.gitignore': '.artifacts/\n.build/\n',
    });
    const path = folder(),
      checkout = await prepare_workspace(
        path,
        ticket,
        { repository_url: remote, default_branch: 'main' },
        options,
      );
    for (const packages of [
      join(checkout, '.artifacts', 'DerivedData-optimised', 'SourcePackages'),
      join(checkout, 'Packages', 'Library', '.build'),
    ]) {
      mkdirSync(join(packages, 'checkouts'), { recursive: true });
      await command(root, [
        'clone',
        '--mirror',
        project,
        join(packages, 'repositories', 'Package'),
      ]);
      await command(root, [
        'clone',
        '--shared',
        join(packages, 'repositories', 'Package'),
        join(packages, 'checkouts', 'Package'),
      ]);
    }
    const retired = join(dirname(dirname(path)), '.ticket-retired');
    const state = { ticket_id: ticket, ended_at: 0, deleted: false };
    const target = await retire_workspace(path, state, {
      ...options,
      retired_root: retired,
      checkout_only: true,
    });
    if ('reason' in target) throw new Error(target.reason);
    expect(await retry_retired_workspaces(retired, options)).toEqual({
      removed: [target.path],
      skipped: [],
    });
    expect(readdirSync(retired)).toEqual([]);
  },
);

// Risk: a done Ticket's checkout stays forever when its branch was squash-merged and deleted,
// or when it holds scratch. Unpushed commits may keep only the code, and only until day seven.
// Gap: the tests above prove only a clean checkout whose commit is on an origin branch.
// Reuses the real-Git clone fixture.
test.skipIf(!['linux', 'darwin'].includes(process.platform))(
  'at done throwaway files go, unpushed code waits for day seven, and a pull request counts as origin',
  async () => {
    const { remote, project } = await published_project({
      '.gitignore': 'node_modules/\n',
      'tracked.txt': 'published',
    });
    const path = folder(),
      checkout = await prepare_workspace(
        path,
        ticket,
        { repository_url: remote, default_branch: 'main' },
        options,
      );
    writeFileSync(join(checkout, 'tracked.txt'), 'squash-merged');
    await command(checkout, [
      '-c',
      'user.email=proof@example.test',
      '-c',
      'user.name=Synthetic proof',
      'commit',
      '-am',
      'work',
    ]);
    const scratch = () => {
      mkdirSync(join(checkout, 'node_modules', 'package'), { recursive: true });
      writeFileSync(join(checkout, 'node_modules', 'package', 'index.js'), '');
      mkdirSync(join(checkout, 'scratch-review'));
      writeFileSync(join(checkout, 'scratch-review', 'notes.md'), 'scratch');
    };
    scratch();
    // A scratch clone of the project is not the Ticket's work.
    await command(root, ['clone', project, join(checkout, '.ticket-replay', 'project')]);
    writeFileSync(join(path, 'logs', 'tools.md'), '- a problem');
    const states = new Map([[ticket, { ticket_id: ticket, ended_at: 0, deleted: false }]]);
    const cache = join(path, 'build-cache');
    mkdirSync(cache);
    const kept = await cleanup_local_workspaces(dirname(path), states, 1, options);
    expect(kept.removed).toEqual([cache]);
    expect(existsSync(cache)).toBe(false);
    expect(kept.skipped).toEqual([
      { path, reason: `unpushed work in ${checkout}; the code waits for day seven` },
    ]);
    expect(readFileSync(join(checkout, 'tracked.txt'), 'utf8')).toBe('squash-merged');
    for (const name of ['node_modules', 'scratch-review', '.ticket-replay'])
      expect(existsSync(join(checkout, name))).toBe(false);
    // GitHub merged the pull request as a squash and deleted its branch. Only the pull request
    // ref holds the commit.
    await command(checkout, ['push', 'origin', 'HEAD:refs/pull/1/head']);
    // A commit on another local branch is unpushed work too.
    const work_branch = await command(checkout, ['symbolic-ref', '--short', 'HEAD']);
    await command(checkout, ['switch', '-c', 'side']);
    writeFileSync(join(checkout, 'tracked.txt'), 'side');
    await command(checkout, [
      '-c',
      'user.email=proof@example.test',
      '-c',
      'user.name=Synthetic proof',
      'commit',
      '-am',
      'side',
    ]);
    await command(checkout, ['switch', work_branch]);
    expect((await cleanup_local_workspaces(dirname(path), states, 1, options)).skipped).toEqual([
      { path, reason: `unpushed work in ${checkout}; the code waits for day seven` },
    ]);
    await command(checkout, ['branch', '-D', 'side']);
    scratch();
    const done = await cleanup_local_workspaces(dirname(path), states, 1, options);
    expect(done).toEqual({ removed: [checkout], skipped: [] });
    // Unpushed work also goes at day seven, with everything else except logs.
    const again = await prepare_workspace(
      path,
      ticket,
      { repository_url: remote, default_branch: 'main' },
      options,
    );
    writeFileSync(join(again, 'tracked.txt'), 'unpushed');
    await command(again, [
      '-c',
      'user.email=proof@example.test',
      '-c',
      'user.name=Synthetic proof',
      'commit',
      '-am',
      'unpushed',
    ]);
    const expired = await cleanup_local_workspaces(
      dirname(path),
      states,
      RETENTION_SECONDS,
      options,
    );
    expect(expired).toEqual({ removed: [path], skipped: [] });
    expect(readdirSync(path)).toEqual(['logs']);
  },
);

// Risk: the home's copies of another machine's Ticket files have no workspace marker, so they
// stayed forever (244 folders on VPS 1). Gap: every test above uses a marked folder.
test.skipIf(!['linux', 'darwin'].includes(process.platform))(
  "a served copy of another machine's Ticket files goes seven days after the end, except logs",
  async () => {
    const path = folder();
    mkdirSync(join(path, 'artifacts'));
    writeFileSync(join(path, 'artifacts', 'evidence.txt'), 'review evidence');
    mkdirSync(join(path, 'logs'));
    writeFileSync(join(path, 'logs', 'tools.md'), '- a problem');
    const states = new Map([[ticket, { ticket_id: ticket, ended_at: 0, deleted: false }]]);
    expect(await cleanup_local_workspaces(dirname(path), states, 1, options)).toEqual({
      removed: [],
      skipped: [{ path, reason: 'Ticket artifacts remain for seven days' }],
    });
    expect(
      await cleanup_local_workspaces(dirname(path), states, RETENTION_SECONDS, options),
    ).toEqual({ removed: [path], skipped: [] });
    expect(readdirSync(path)).toEqual(['logs']);
    expect(readFileSync(join(path, 'logs', 'tools.md'), 'utf8')).toBe('- a problem');
  },
);

// Risk: delete must just delete. The ordinary rules keep a deleted Ticket's checkout until origin
// holds its work and keep its artifacts for seven days. Gap: every cleanup test above uses an
// ended Ticket. Reuses the real-Git clone fixture.
test.skipIf(!['linux', 'darwin'].includes(process.platform))(
  'a deleted Ticket loses its whole folder at once, unpushed work included, except logs',
  async () => {
    const { remote } = await published_project({ 'tracked.txt': 'published' });
    const path = folder(),
      checkout = await prepare_workspace(
        path,
        ticket,
        { repository_url: remote, default_branch: 'main' },
        options,
      );
    writeFileSync(join(checkout, 'tracked.txt'), 'unpushed');
    await command(checkout, [
      '-c',
      'user.email=proof@example.test',
      '-c',
      'user.name=Synthetic proof',
      'commit',
      '-am',
      'unpushed',
    ]);
    writeFileSync(join(checkout, 'uncommitted.txt'), 'uncommitted');
    writeFileSync(join(path, 'artifacts', 'evidence.txt'), 'review evidence');
    writeFileSync(join(path, 'logs', 'tools.md'), '- a problem');
    const states = new Map([[ticket, { ticket_id: ticket, ended_at: 0, deleted: true }]]);
    const result = await cleanup_local_workspaces(dirname(path), states, 1, options);
    expect(result.skipped).toEqual([]);
    expect(result.removed).toEqual([path]);
    expect(readdirSync(path)).toEqual(['logs']);
    expect(readFileSync(join(path, 'logs', 'tools.md'), 'utf8')).toBe('- a problem');
    expect(
      readdirSync(join(dirname(dirname(path)), '.ticket-retired')).filter(
        (name) => !name.endsWith('.json'),
      ),
    ).toEqual([]);
  },
);

// Gap: no test proves a second Ticket clone reads the local mirror yet stays an independent, current
// checkout whose history is the mirror's own files, linked rather than copied.
test.skipIf(!['linux', 'darwin'].includes(process.platform))(
  'a second Ticket clone links the Project mirror packs, sees new commits and outlives the mirror',
  async () => {
    const remote = join(root, 'origin.git'),
      project = join(root, 'project');
    mkdirSync(remote);
    mkdirSync(project);
    await command(remote, ['init', '--bare']);
    await command(remote, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
    await command(project, ['init', '-b', 'main']);
    await command(project, ['config', 'user.email', 'proof@example.test']);
    await command(project, ['config', 'user.name', 'Synthetic proof']);
    await command(project, ['remote', 'add', 'origin', remote]);
    const publish = async (text: string) => {
      writeFileSync(join(project, 'tracked.txt'), text);
      await command(project, ['add', '.']);
      await command(project, ['commit', '-m', text]);
      await command(project, ['push', 'origin', 'main']);
    };
    const repository = { repository_url: remote, default_branch: 'main' };
    const mirror_root = join(root, 'cache', 'git-mirrors');
    const mirrored = { ...options, mirror_root };
    await publish('first');
    // A cache fill must neither replace a populated mirror nor pin the Ticket to the old tip.
    const url = pathToFileURL(remote).href;
    const early = { ...options, mirror_root: join(root, 'early') };
    await warm_mirror(url, early);
    const cached = join(
      early.mirror_root,
      readdirSync(early.mirror_root).find((n) => n.endsWith('.git'))!,
    );
    const original_tip = await command(cached, ['rev-parse', 'main']);
    // Gap: successful small fetches never expose the one-minute cold-fetch deadline.
    // Inspect the deadline at the real child boundary, then retain the real Git reuse proof.
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const original_git = child_git.git;
    let cold_fetches = 0;
    const calls = vi.spyOn(child_git, 'git').mockImplementation(async (...args) => {
      if (args[1].includes('fetch') && args[0].startsWith(mirror_root)) {
        expect(timeout.mock.calls.at(-1)?.[0]).toBe(30 * 60 * 1000);
        cold_fetches++;
        // Keep the first fetch packed even with this tiny fixture. The second fetch uses Git defaults.
        return original_git(args[0], ['-c', 'fetch.unpackLimit=1', ...args[1]], args[2], args[3]);
      }
      return original_git(...args);
    });
    let one: string;
    try {
      one = await prepare_workspace(folder(), ticket, repository, mirrored);
      expect(cold_fetches).toBe(1);
      expect(calls.mock.calls.some((call) => call[1].includes('repack'))).toBe(false);
    } finally {
      calls.mockRestore();
      timeout.mockRestore();
    }
    expect(readdirSync(mirror_root).filter((name) => name.endsWith('.git'))).toHaveLength(1);
    await publish('second');
    await warm_mirror(url, early);
    expect(await command(cached, ['rev-parse', 'main'])).toBe(original_tip);
    const fresh = 't_23456789';
    const current = await prepare_workspace(
      folder(fresh),
      fresh,
      { ...repository, repository_url: url },
      early,
    );
    expect(readFileSync(join(current, 'tracked.txt'), 'utf8')).toBe('second');
    const other = 't_89abcdef';
    const retained_mirror = join(
      mirror_root,
      readdirSync(mirror_root).find((name) => name.endsWith('.git'))!,
    );
    const reused = vi.spyOn(child_git, 'git');
    let two: string;
    try {
      two = await prepare_workspace(folder(other), other, repository, mirrored);
      const clone = reused.mock.calls.find((call) => call[1].includes('clone'));
      expect(clone?.[1]).toEqual(expect.arrayContaining(['--reference', retained_mirror]));
      expect(clone?.[1]).not.toContain('--dissociate');
      expect(
        reused.mock.calls.some((call) => call[0] === retained_mirror && call[1].includes('fetch')),
      ).toBe(true);
    } finally {
      reused.mockRestore();
    }
    expect(readFileSync(join(one, 'tracked.txt'), 'utf8')).toBe('first');
    expect(readFileSync(join(two, 'tracked.txt'), 'utf8')).toBe('second');
    expect(existsSync(join(two, '.git', 'objects', 'info', 'alternates'))).toBe(false);
    const mirror_packs = join(retained_mirror, 'objects', 'pack'),
      copy_packs = join(two, '.git', 'objects', 'pack');
    const shared = readdirSync(mirror_packs).filter((name) => name.endsWith('.pack'));
    expect(shared.length).toBeGreaterThan(0);
    for (const name of shared) {
      expect(lstatSync(join(copy_packs, name)).ino).toBe(lstatSync(join(mirror_packs, name)).ino);
      expect(existsSync(join(copy_packs, `${name.slice(0, -'.pack'.length)}.keep`))).toBe(true);
    }
    expect(await command(two, ['remote', 'get-url', 'origin'])).toBe(remote);
    await command(two, ['fsck', '--no-dangling']);
    // Gap: mirror failure must not prevent a clone from the still-accessible origin.
    // Force a real Git error only for mirror fetches, using a missing remote name.
    let failed_fetches = 0;
    const failed = vi.spyOn(child_git, 'git').mockImplementation(async (...args) => {
      if (args[1].includes('fetch') && args[0].startsWith(mirror_root)) {
        const result = await original_git(args[0], ['fetch', 'missing-remote'], args[2]);
        expect(result.returncode).not.toBe(0);
        failed_fetches++;
        return result;
      }
      return original_git(...args);
    });
    try {
      const third = 't_abcdefgh';
      const fallback = await prepare_workspace(folder(third), third, repository, mirrored);
      expect(failed_fetches).toBe(2); // Warm refresh, then replacement cold mirror.
      expect(readFileSync(join(fallback, 'tracked.txt'), 'utf8')).toBe('second');
      expect(readdirSync(mirror_root).filter((name) => name.endsWith('.git'))).toEqual([]);
      expect(readdirSync(mirror_root).some((name) => name.endsWith('.tmp'))).toBe(false);
      // The failed refresh removed the mirror. The linked copy still holds every object of its
      // history locally: `--missing=print` lists an absent object instead of fetching it.
      await command(two, ['fsck', '--no-dangling']);
      const objects = await command(two, ['rev-list', '--objects', '--missing=print', '--all']);
      expect(objects.split('\n').filter((line) => line.startsWith('?'))).toEqual([]);
    } finally {
      failed.mockRestore();
    }
  },
);

// Gap: nothing proves mirror cleanup removes only expired or orphaned mirrors and skips one in use.
test.skipIf(!['linux', 'darwin'].includes(process.platform))(
  'mirror cleanup removes expired mirrors and orphaned partials but not fresh or locked ones',
  async () => {
    const mirror_root = join(root, 'cache', 'git-mirrors');
    mkdirSync(mirror_root, { recursive: true });
    const day = 24 * 60 * 60,
      now = 100 * day;
    const make = (name: string, age_days: number) => {
      mkdirSync(join(mirror_root, `${name}.git`));
      writeFileSync(join(mirror_root, `${name}.lock`), '');
      utimesSync(join(mirror_root, `${name}.lock`), now - age_days * day, now - age_days * day);
    };
    make('old', 31);
    make('fresh', 1);
    make('busy', 40);
    mkdirSync(join(mirror_root, 'old.git.abc.tmp'));
    const held = openSync(join(mirror_root, 'busy.lock'), 'r+');
    expect(flock(held, 'try-exclusive')).toBe(0);
    try {
      const removed = await clean_mirrors(now, { ...options, mirror_root });
      expect(removed).toEqual([join(mirror_root, 'old.git')]);
    } finally {
      closeSync(held);
    }
    expect(readdirSync(mirror_root).filter((name) => name.endsWith('.git'))).toEqual([
      'busy.git',
      'fresh.git',
    ]);
    expect(existsSync(join(mirror_root, 'old.git.abc.tmp'))).toBe(false);
  },
);

// Gap: successful clone tests do not prove clone failures refuse without creating an empty worktree.
test.skipIf(!['linux', 'darwin'].includes(process.platform))(
  'a failed clone stops with a clear error and never leaves an empty worktree',
  async () => {
    const path = folder();
    workspace_identity(admit(path));
    await expect(
      prepare_workspace(
        path,
        ticket,
        { repository_url: join(root, 'missing.git'), default_branch: 'main' },
        options,
      ),
    ).rejects.toThrow('Cannot clone the Project repository');
    expect(existsSync(join(path, 'worktree'))).toBe(false);
    expect(readdirSync(path).filter((name) => name.startsWith('.clone-'))).toEqual([]);
  },
);

test.skipIf(process.platform !== 'linux')(
  'a directory swapped for a symlink between inspection and open cannot redirect deletion',
  async () => {
    const path = folder(),
      nested = join(path, 'nested'),
      outside = join(root, 'preserved');
    mkdirSync(nested);
    mkdirSync(outside);
    writeFileSync(join(nested, 'local.txt'), 'local');
    writeFileSync(join(outside, 'sentinel.txt'), 'must survive');
    let injected = false;
    swap.before_open = (opened) => {
      if (injected || !opened.startsWith('/proc/self/fd/') || !opened.endsWith('/nested')) return;
      injected = true;
      renameSync(nested, join(root, 'detached-original'));
      symlinkSync(outside, nested, 'dir');
    };
    try {
      await expect(cleanup_ticket_folder(path, options)).rejects.toThrow(/ENOTDIR|ELOOP/);
      expect(injected).toBe(true);
      expect(readFileSync(join(outside, 'sentinel.txt'), 'utf8')).toBe('must survive');
      expect(readFileSync(join(root, 'detached-original', 'local.txt'), 'utf8')).toBe('local');
    } finally {
      swap.before_open = undefined;
    }
  },
);

test.skipIf(!['linux', 'darwin'].includes(process.platform))(
  'retry after an interrupted seven-day removal keeps logs and prunes the recorded scratch',
  async () => {
    const path = folder();
    workspace_identity(admit(path));
    mkdirSync(join(path, 'logs'));
    writeFileSync(join(path, 'logs', 'tools.md'), '- 17 Nov. The build failed.\n');
    writeFileSync(join(path, 'artifact.txt'), 'removed');
    const target = await prepare_workspace_retirement(
      path,
      { ticket_id: ticket, ended_at: 0, deleted: false },
      { ...options, snapshot_ticket_scratch: () => [`${ticket}-saved`] },
    );
    if ('reason' in target) throw new Error(target.reason);
    renameSync(path, target.path);
    const prune = vi.fn(() => true);
    expect(
      await retry_retired_workspaces(dirname(target.path), {
        ...options,
        prune_ticket_scratch: prune,
      }),
    ).toEqual({ removed: [target.path], skipped: [] });
    expect(prune).toHaveBeenCalledWith(ticket, [`${ticket}-saved`]);
    expect(existsSync(target.path)).toBe(false);
    expect(readFileSync(join(path, 'logs', 'tools.md'), 'utf8')).toBe(
      '- 17 Nov. The build failed.\n',
    );
    expect(existsSync(join(path, 'artifact.txt'))).toBe(false);
    const states = new Map([[ticket, { ticket_id: ticket, ended_at: 0, deleted: false }]]);
    expect(
      await cleanup_local_workspaces(dirname(path), states, RETENTION_SECONDS, options),
    ).toEqual({ removed: [], skipped: [{ path, reason: 'only logs remain' }] });
    expect(existsSync(join(path, 'logs', 'tools.md'))).toBe(true);
  },
);

test('unsupported platform removal stays in the inventory without detachment or scratch pruning', async () => {
  const path = folder();
  workspace_identity(admit(path));
  writeFileSync(join(path, 'artifact.txt'), 'preserved');
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
  const snapshot = vi.fn(() => []),
    prune = vi.fn(() => true);
  try {
    Object.defineProperty(process, 'platform', { value: 'freebsd', configurable: true });
    const result = await cleanup_local_workspaces(
      dirname(path),
      new Map([[ticket, { ticket_id: ticket, ended_at: 0, deleted: false }]]),
      RETENTION_SECONDS,
      {
        ...options,
        snapshot_ticket_scratch: snapshot,
        prune_ticket_scratch: prune,
      },
    );
    const reason = 'safe removal is not supported on this platform yet';
    expect(result).toEqual({ removed: [], skipped: [{ path, reason }] });
    const manifest = JSON.parse(
      readFileSync(join(root, 'files', 'ticket-workspaces-cleanup.json'), 'utf8'),
    );
    expect(manifest.folders[0].preservation_reason).toBe(reason);
    expect(readFileSync(join(path, 'artifact.txt'), 'utf8')).toBe('preserved');
    expect(snapshot).not.toHaveBeenCalled();
    expect(prune).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(process, 'platform', descriptor);
  }
});

test('an unsupported platform retry preserves an already detached workspace and its scratch snapshot', async () => {
  const path = folder();
  workspace_identity(admit(path));
  const target = await prepare_workspace_retirement(
    path,
    { ticket_id: ticket, ended_at: 0, deleted: false },
    options,
  );
  if ('reason' in target) throw new Error(target.reason);
  renameSync(path, target.path);
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
  const prune = vi.fn(() => true);
  try {
    Object.defineProperty(process, 'platform', { value: 'freebsd', configurable: true });
    expect(
      await retry_retired_workspaces(dirname(target.path), {
        ...options,
        prune_ticket_scratch: prune,
      }),
    ).toEqual({
      removed: [],
      skipped: [
        { path: target.path, reason: 'safe removal is not supported on this platform yet' },
      ],
    });
    expect(existsSync(target.path)).toBe(true);
    expect(prune).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(process, 'platform', descriptor);
  }
});

test.skipIf(!['linux', 'darwin'].includes(process.platform))(
  'a real directory replacement after safety proof is preserved',
  async () => {
    const path = folder();
    writeFileSync(join(path, 'original.txt'), 'original');
    const reason = await cleanup_ticket_folder(path, {
      ...options,
      before_remove: () => {
        renameSync(path, join(root, 'original-root'));
        mkdirSync(path);
        writeFileSync(join(path, 'replacement.txt'), 'replacement');
        return null;
      },
    });
    expect(reason).toBe('Workspace directory changed before removal');
    expect(readFileSync(join(path, 'replacement.txt'), 'utf8')).toBe('replacement');
    expect(readFileSync(join(root, 'original-root', 'original.txt'), 'utf8')).toBe('original');
  },
);

test.skipIf(process.platform !== 'darwin')(
  'native Mac no-follow removal preserves a replaced descendant and its symlink target',
  async () => {
    const path = folder(),
      nested = join(path, 'nested'),
      outside = join(root, 'preserved');
    mkdirSync(nested);
    mkdirSync(outside);
    writeFileSync(join(nested, 'original.txt'), 'original');
    writeFileSync(join(outside, 'sentinel.txt'), 'must survive');
    let injected = false;
    swap.before_native_open = (name) => {
      if (injected || name !== 'nested') return;
      injected = true;
      renameSync(nested, join(root, 'detached-original'));
      symlinkSync(outside, nested, 'dir');
    };
    try {
      await expect(cleanup_ticket_folder(path, options)).rejects.toThrow(/ENOTDIR|ELOOP/);
      expect(injected).toBe(true);
      expect(readFileSync(join(outside, 'sentinel.txt'), 'utf8')).toBe('must survive');
      expect(readFileSync(join(root, 'detached-original', 'original.txt'), 'utf8')).toBe(
        'original',
      );
    } finally {
      swap.before_native_open = undefined;
    }
  },
);

test.skipIf(process.platform !== 'darwin')(
  'native Mac removal refuses a replacement directory before unlinking its parent entry',
  async () => {
    const path = folder();
    writeFileSync(join(path, 'original.txt'), 'original');
    let opens = 0;
    swap.before_native_open = (name) => {
      if (name !== ticket || ++opens !== 2) return;
      renameSync(path, join(root, 'detached-original'));
      mkdirSync(path);
    };
    try {
      await expect(cleanup_ticket_folder(path, options)).rejects.toThrow(
        'Workspace directory changed before removal',
      );
      expect(opens).toBe(2);
      expect(existsSync(path)).toBe(true);
      expect(existsSync(join(root, 'detached-original'))).toBe(true);
    } finally {
      swap.before_native_open = undefined;
    }
  },
);

test.skipIf(process.platform !== 'darwin')(
  'native Mac removal yields to cancellation before it deletes held directory contents',
  async () => {
    const path = folder();
    writeFileSync(join(path, 'preserved.txt'), 'must survive');
    const cancellation = new AbortController();
    let scheduled = false;
    swap.before_native_open = (name) => {
      if (scheduled || name !== ticket) return;
      scheduled = true;
      setImmediate(() => cancellation.abort());
    };
    try {
      await expect(
        cleanup_ticket_folder(path, {
          ...options,
          signal: cancellation.signal,
        }),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(scheduled).toBe(true);
      expect(readFileSync(join(path, 'preserved.txt'), 'utf8')).toBe('must survive');
    } finally {
      swap.before_native_open = undefined;
    }
  },
);

test.skipIf(process.platform !== 'darwin')(
  'native Mac metadata classifies sockets and FIFOs without opening them before removal',
  async () => {
    const path = folder(),
      socket = join(path, 's'),
      fifo = join(path, 'pipe');
    const server = createServer(),
      commands = new BackendCommands();
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(socket, () => resolve());
      });
      const created = await commands.run(['/usr/bin/mkfifo', fifo], { timeout_seconds: 5 });
      expect(created.exit_code, created.standard_error).toBe(0);
      writeFileSync(join(path, 'regular'), 'saved');
      mkdirSync(join(path, 'directory'));
      symlinkSync('regular', join(path, 'link'));
      const descriptor = open_directory_descriptor(path);
      try {
        for (const name of ['s', 'pipe', 'regular', 'directory', 'link']) {
          const actual = lstatSync(join(path, name));
          expect(stat_darwin_entry(descriptor, name)).toEqual({
            dev: actual.dev,
            ino: actual.ino,
            mode: actual.mode,
          });
        }
      } finally {
        close_native_descriptor(descriptor);
      }
      expect(lstatSync(socket).isSocket()).toBe(true);
      expect(lstatSync(fifo).isFIFO()).toBe(true);
      expect(await cleanup_ticket_folder(path, options)).toBeNull();
      expect(existsSync(path)).toBe(false);
    } finally {
      try {
        await commands.shutdown();
      } finally {
        if (server.listening)
          await new Promise<void>((resolve, reject) => {
            server.close((error) => (error ? reject(error) : resolve()));
          });
      }
    }
  },
);

// Gap: cleanup coverage does not prove exact move recovery when a Ticket branch is absent
// on origin or publication uses another ref. Reuse the real-Git fixture and both destinations.
test('a move recovers untouched and published work but refuses unpublished work', async () => {
  const case_started = performance.now();
  const remote = join(root, 'origin.git'),
    project = join(root, 'project');
  mkdirSync(remote);
  mkdirSync(project);
  await command(remote, ['init', '--bare']);
  await command(remote, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  await command(project, ['init', '-b', 'main']);
  await command(project, ['config', 'user.email', 'proof@example.test']);
  await command(project, ['config', 'user.name', 'Move proof']);
  writeFileSync(join(project, 'work.txt'), 'base');
  await command(project, ['add', '.']);
  await command(project, ['commit', '-m', 'base']);
  await command(project, ['remote', 'add', 'origin', remote]);
  await command(project, ['push', 'origin', 'main']);
  const repository = { repository_url: remote, default_branch: 'main' };
  const source = folder();
  const checkout = await prepare_workspace(source, ticket, repository, options);
  const untouched = await inspect_work_move(source, true, options);
  const current_branch = await command(checkout, ['symbolic-ref', '--short', 'HEAD']);
  expect(untouched.published_branch).toBe(current_branch);
  expect(await command(remote, ['for-each-ref', `refs/heads/${current_branch}`])).toBe('');
  // Origin advances after verification. A fresh destination must retain the exact base.
  writeFileSync(join(project, 'later.txt'), 'new default-branch work');
  await command(project, ['add', '.']);
  await command(project, ['commit', '-m', 'advance origin after source proof']);
  await command(project, ['push', 'origin', 'main']);
  const target = join(root, 'other-machine', ticket);
  const moved = await prepare_workspace(
    target,
    ticket,
    { ...repository, starting_branch: 'deleted-feature', ...untouched },
    options,
  );
  expect(await command(moved, ['rev-parse', 'HEAD'])).toBe(untouched.published_revision);
  expect(await command(moved, ['symbolic-ref', '--short', 'HEAD'])).toBe(current_branch);
  expect(existsSync(join(moved, 'later.txt'))).toBe(false);
  await command(checkout, ['config', 'user.email', 'proof@example.test']);
  await command(checkout, ['config', 'user.name', 'Move proof']);
  writeFileSync(join(checkout, 'work.txt'), 'work');
  await expect(inspect_work_move(source, true, options)).rejects.toThrow('uncommitted work');
  await command(checkout, ['add', '.']);
  await command(checkout, ['commit', '-m', 'work']);
  await expect(inspect_work_move(source, true, options)).rejects.toThrow('unpushed work');
  await command(checkout, ['push', 'origin', 'HEAD:refs/heads/published-elsewhere']);
  const git_calls = vi.spyOn(workspace_git, 'git');
  const began = performance.now();
  const proof = await inspect_work_move(source, true, options);
  const remote_reads = git_calls.mock.calls.filter((call) => call[1][0] === 'ls-remote').length;
  console.info(
    `Move source proof: ${git_calls.mock.calls.length} Git calls, ${remote_reads} advertisements, ${(performance.now() - began).toFixed(1)} ms`,
  );
  git_calls.mockRestore();
  expect(remote_reads).toBe(1);
  await prepare_workspace(target, ticket, { ...repository, ...proof }, options);
  expect(await command(moved, ['rev-parse', 'HEAD'])).toBe(proof.published_revision);
  expect(readFileSync(join(moved, 'work.txt'), 'utf8')).toBe('work');
  writeFileSync(join(moved, 'work.txt'), 'normal in-progress work');
  await prepare_workspace(target, ticket, { ...repository, ...proof }, options);
  expect(readFileSync(join(moved, 'work.txt'), 'utf8')).toBe('normal in-progress work');
  await command(moved, ['restore', 'work.txt']);
  await command(moved, ['config', 'user.email', 'proof@example.test']);
  await command(moved, ['config', 'user.name', 'Move proof']);
  writeFileSync(join(moved, 'work.txt'), 'return');
  await command(moved, ['add', '.']);
  await command(moved, ['commit', '-m', 'return']);
  await command(moved, ['push', 'origin', 'HEAD']);
  const returning = await inspect_work_move(target, true, options);
  writeFileSync(join(checkout, 'work.txt'), 'unpublished local work');
  await expect(
    prepare_workspace(source, ticket, { ...repository, ...returning }, options),
  ).rejects.toThrow('uncommitted');
  expect(readFileSync(join(checkout, 'work.txt'), 'utf8')).toBe('unpublished local work');
  await command(checkout, ['restore', 'work.txt']);
  // A previous destination can contain other work that origin already holds.
  // Recovery must not confuse that published divergence with unpushed work.
  writeFileSync(join(checkout, 'elsewhere.txt'), 'published divergence');
  await command(checkout, ['add', '.']);
  await command(checkout, ['commit', '-m', 'published divergence at previous destination']);
  await command(checkout, ['push', 'origin', 'HEAD:refs/heads/other-published']);
  await prepare_workspace(source, ticket, { ...repository, ...returning }, options);
  expect(await command(checkout, ['rev-parse', 'HEAD'])).toBe(returning.published_revision);
  expect(readFileSync(join(checkout, 'work.txt'), 'utf8')).toBe('return');
  // The captured HEAD must still be published if it changes after the safety proof.
  const original_git = workspace_git.git;
  let advance_head = true;
  const raced_git = vi.spyOn(workspace_git, 'git').mockImplementation(async (...args) => {
    if (advance_head && args[0] === checkout && args[1].join(' ') === 'rev-parse HEAD') {
      advance_head = false;
      writeFileSync(join(checkout, 'race.txt'), 'new unpublished commit');
      await command(checkout, ['add', '.']);
      await command(checkout, ['commit', '-m', 'commit after safety proof']);
    }
    return original_git(...args);
  });
  try {
    await expect(inspect_work_move(source, true, options)).rejects.toThrow(
      'Push the current Ticket branch before the move.',
    );
    expect(advance_head).toBe(false);
  } finally {
    raced_git.mockRestore();
  }
  console.info(`Exact move recovery fixture: ${(performance.now() - case_started).toFixed(1)} ms`);
});

// Risk: cat-file in a cold single-branch partial clone can fetch each advertised ref.
// Existing populated clones cannot prove this network boundary. Reuse the local bare-origin
// fixture and inspect Git trace events instead of a new browser or backend host.
test('a cold partial clone downloads advertised commits once before source proof', async () => {
  const remote = join(root, 'cold-origin.git'),
    project = join(root, 'author');
  mkdirSync(remote);
  mkdirSync(project);
  await command(remote, ['init', '--bare']);
  await command(remote, ['config', 'uploadpack.allowFilter', 'true']);
  await command(remote, ['config', 'uploadpack.allowAnySHA1InWant', 'true']);
  await command(project, ['init', '-b', 'main']);
  await command(project, ['config', 'user.email', 'proof@example.test']);
  await command(project, ['config', 'user.name', 'Cold proof']);
  writeFileSync(join(project, 'work.txt'), 'main');
  await command(project, ['add', '.']);
  await command(project, ['commit', '-m', 'main']);
  await command(project, ['remote', 'add', 'origin', remote]);
  await command(project, ['push', 'origin', 'main']);
  await command(project, ['switch', '-c', 'unrelated']);
  writeFileSync(join(project, 'work.txt'), 'unrelated');
  await command(project, ['commit', '-am', 'unrelated']);
  await command(project, ['push', 'origin', 'unrelated']);
  const unrelated = await command(project, ['rev-parse', 'HEAD']);
  const source = folder(),
    checkout = join(source, 'worktree');
  await command(root, [
    'clone',
    '--filter=blob:none',
    '--single-branch',
    '--branch',
    'main',
    pathToFileURL(remote).href,
    checkout,
  ]);
  expect(await command(checkout, ['config', 'remote.origin.promisor'])).toBe('true');
  // Enumerate local objects without requesting the absent commit (which triggers a fetch).
  expect(
    await command(checkout, ['cat-file', '--batch-all-objects', '--batch-check=%(objectname)']),
  ).not.toContain(unrelated);
  const trace = join(root, 'git-proof-trace.jsonl');
  // Trace2 initializes before repository and command-line configuration is read.
  const trace_home = join(root, 'trace-home');
  mkdirSync(trace_home);
  writeFileSync(join(trace_home, '.gitconfig'), `[trace2]\n eventTarget = ${trace}\n`);
  const children = new OneShotChildren();
  const traced_options = {
    ...options,
    git_execution: { children, environment: { ...process.env, HOME: trace_home } },
  };
  const calls = vi.spyOn(workspace_git, 'git');
  const began = performance.now();
  try {
    expect(await inspect_work_move(source, true, traced_options)).toMatchObject({
      published_branch: 'main',
    });
    const fetches = calls.mock.calls.filter((call) => call[1][0] === 'fetch');
    expect(fetches).toHaveLength(1);
    expect(fetches[0]![1]).toContain('--filter=blob:none');
    expect(fetches[0]![1]).toContain(unrelated);
    const events = readFileSync(trace, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { event: string; argv?: string[] });
    // Includes Git processes that Git itself spawns, not just adapter invocations.
    expect(
      events.filter((event) => event.event === 'start' && event.argv?.includes('fetch')),
    ).toHaveLength(1);
    console.info(
      `Cold partial-clone proof: ${calls.mock.calls.length} Git calls, one fetch, ${(performance.now() - began).toFixed(1)} ms`,
    );
  } finally {
    calls.mockRestore();
    children.seal();
    await children.settled();
  }
  expect(
    await command(checkout, ['cat-file', '--batch-all-objects', '--batch-check=%(objectname)']),
  ).toContain(unrelated);
});
