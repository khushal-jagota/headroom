import { createHash } from 'node:crypto';
import { closeSync, constants, futimesSync, openSync } from 'node:fs';
import { constants as os_constants } from 'node:os';
import { link, mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { flock } from '../../core/locks/flock.ts';
import { MIRROR_RETENTION_SECONDS } from '../contracts.ts';
import type { WorkspaceOptions } from '../contracts.ts';
import { entry_stat, git, token } from './shared.ts';

const REFSPEC = ['+refs/heads/*:refs/heads/*', '--prune'];

function mirror_name(repository_url: string): string {
  return createHash('sha256').update(repository_url).digest('hex').slice(0, 24);
}
function open_lock(path: string): number {
  return openSync(path, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
}
/** Only fill a missing cache. The launch still refreshes every ref under the same lock. */
export async function warm_mirror(url: string, options: WorkspaceOptions): Promise<void> {
  // Avoid speculative remote helpers, inline credentials and interactive SSH.
  if (!url.startsWith('file:///') && !/^https:\/\/[^/@?#]+\/[^?#]+$/.test(url)) return;
  if (!options.mirror_root) return;
  await mkdir(options.mirror_root, { recursive: true });
  const name = mirror_name(url);
  const descriptor = open_lock(join(options.mirror_root, `${name}.lock`));
  try {
    if (flock(descriptor, 'try-exclusive')) return;
    const path = join(options.mirror_root, `${name}.git`);
    if (await entry_stat(path)) return;
    // Leave credential prompts and helpers to the actual Ticket fetch.
    const flags = url.startsWith('https://')
      ? ['-c', 'credential.helper=', '-c', 'credential.interactive=false']
      : [];
    if (await fill(path, url, options, flags)) futimesSync(descriptor, new Date(), new Date());
  } finally {
    closeSync(descriptor);
  }
}
async function refresh(mirror: string, repository_url: string, options: WorkspaceOptions) {
  if (await entry_stat(mirror)) {
    const fetched = await git(mirror, ['fetch', '--no-tags', 'origin', ...REFSPEC], options);
    if (!fetched.returncode) return true;
    await rm(mirror, { recursive: true, force: true });
  }
  return fill(mirror, repository_url, options, []);
}
async function fill(
  mirror: string,
  repository_url: string,
  options: WorkspaceOptions,
  flags: string[],
) {
  const partial = `${mirror}.${token()}.tmp`;
  try {
    for (const args of [
      ['init', '--bare', '--', partial],
      ['-C', partial, 'remote', 'add', 'origin', repository_url],
    ]) {
      if ((await git(dirname(mirror), args, options)).returncode) return false;
    }
    if (
      (await git(partial, [...flags, 'fetch', '--no-tags', 'origin', ...REFSPEC], options))
        .returncode
    )
      return false;
    await rename(partial, mirror);
    return true;
  } finally {
    await rm(partial, { recursive: true, force: true });
  }
}
/**
 * Run `use` with a freshly fetched local mirror of the repository, or with null when the mirror
 * cannot be made. The mirror lock stays held while `use` runs, so cleanup cannot remove the mirror
 * under a clone. The mirror only saves network time, so every mirror failure means null.
 */
export async function with_mirror<T>(
  repository_url: string,
  options: WorkspaceOptions,
  use: (mirror: string | null) => Promise<T>,
): Promise<T> {
  if (options.mirror_root === undefined) return use(null);
  let descriptor: number | null = null;
  let mirror: string | null = null;
  try {
    await mkdir(options.mirror_root, { recursive: true });
    const name = mirror_name(repository_url);
    descriptor = open_lock(join(options.mirror_root, `${name}.lock`));
    while (flock(descriptor, 'try-exclusive')) {
      options.signal?.throwIfAborted();
      await sleep(500);
    }
    const path = join(options.mirror_root, `${name}.git`);
    if (await refresh(path, repository_url, options)) {
      mirror = path;
      futimesSync(descriptor, new Date(), new Date());
    }
  } catch {
    options.signal?.throwIfAborted();
    mirror = null;
  }
  try {
    return await use(mirror);
  } finally {
    if (descriptor !== null) closeSync(descriptor);
  }
}
/**
 * Make a clone that borrowed from `mirror` stand alone by hard-linking the mirror's packs into it.
 * A link is a second name for the same file, so the clone's history costs no disk. Each linked
 * pack is marked kept, so Git's tidy-up in the clone leaves it alone. Git 2.48 and later copy
 * history again on a fetch unless its pack is marked as from the promisor remote, so there each
 * pack also gets that mark, which is true. Git before 2.52 ignores the kept mark when `gc`
 * repacks promisor packs, so before 2.48, which needs no promisor mark, the clone gets none.
 * Run it while the mirror lock is held. It throws when a link fails, for example across disks.
 */
export async function link_mirror_packs(
  mirror: string,
  clone: string,
  options: WorkspaceOptions,
): Promise<void> {
  const version = await git(clone, ['version'], options);
  const [major = 0, minor = 0] = (/(\d+)\.(\d+)/.exec(version.stdout) ?? []).slice(1).map(Number);
  if (version.returncode || major === 0) throw new Error('Cannot read the Git version');
  const marks = major > 2 || minor >= 48 ? ['.promisor', '.keep'] : ['.keep'];
  // A large fetch already leaves packs. Only loose objects need a repack before we detach.
  const objects = join(mirror, 'objects');
  if ((await readdir(objects)).some((name) => /^[0-9a-f]{2}$/.test(name))) {
    if ((await git(mirror, ['repack', '-d', '-q'], options)).returncode)
      throw new Error('Cannot pack the Project mirror');
  }
  const source = join(objects, 'pack'),
    target = join(clone, '.git', 'objects', 'pack');
  const present = new Set(await readdir(target));
  for (const name of await readdir(source)) {
    if (!name.startsWith('pack-') || !name.endsWith('.pack') || present.has(name)) continue;
    const base = name.slice(0, -'.pack'.length);
    // The index goes last, because Git finds a pack by its index. A pack or index that vanished,
    // for example under the mirror's own background gc, throws, so the clone falls back.
    await link(join(source, `${base}.pack`), join(target, `${base}.pack`));
    if ((await entry_stat(join(source, `${base}.rev`)))?.isFile())
      await link(join(source, `${base}.rev`), join(target, `${base}.rev`));
    await link(join(source, `${base}.idx`), join(target, `${base}.idx`));
    for (const mark of marks) await writeFile(join(target, base + mark), '');
  }
  await rm(join(clone, '.git', 'objects', 'info', 'alternates'), { force: true });
}
/** Remove mirrors unused for 30 days and orphaned partial mirrors. Skip any mirror in use. */
export async function clean_mirrors(now: number, options: WorkspaceOptions): Promise<string[]> {
  const root = options.mirror_root;
  if (root === undefined || !(await entry_stat(root))) return [];
  const removed: string[] = [];
  const names = await readdir(root);
  for (const lock of names.filter((name) => name.endsWith('.lock'))) {
    const name = lock.slice(0, -'.lock'.length);
    const descriptor = open_lock(join(root, lock));
    try {
      const error = flock(descriptor, 'try-exclusive');
      if (error === os_constants.errno.EAGAIN || error === os_constants.errno.EWOULDBLOCK) continue;
      if (error) throw new Error('Cannot lock Project mirror');
      for (const entry of names.filter((entry) => entry.startsWith(`${name}.git.`)))
        if (entry.endsWith('.tmp')) await rm(join(root, entry), { recursive: true, force: true });
      const mirror = join(root, `${name}.git`);
      const used = (await stat(join(root, lock))).mtimeMs / 1000;
      if ((await entry_stat(mirror)) && now - used >= MIRROR_RETENTION_SECONDS) {
        await rm(mirror, { recursive: true, force: true });
        removed.push(mirror);
      }
    } finally {
      closeSync(descriptor);
    }
  }
  return removed;
}
