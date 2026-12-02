/**
 * The npm dependency cache shares one `node_modules` tree between Ticket checkouts with the same
 * npm inputs. A Worker's `npm` runs a small wrapper that Panels puts first on the Worker's PATH.
 * The wrapper changes only `npm ci`: on a cache hit it hard-links the cached tree into the
 * checkout, and on a miss it runs the real `npm ci` and then links the result into the cache.
 * Cached files are read-only, so a tool that edits one in place fails instead of changing every
 * checkout that shares it. Each checkout holds its own links, so removing an entry never breaks one.
 */
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmod,
  link,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  stat,
  symlink,
  utimes,
} from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
// The wrapper runs outside the server for every `npm ci`, so it loads only Node built-ins.
import { NPM_DEPENDENCY_RETENTION_SECONDS } from './contracts.ts';

/** The cache folder beside the Project mirrors, in the machine's cache folder. */
export const npm_dependency_cache_root = (executor_root: string) =>
  join(executor_root, 'cache', 'npm-dependencies');

/** The wrapper's entry: CACHE_ROOT REAL_NPM NPM_ARGUMENTS... */
export const NPM_WRAPPER_MAIN = fileURLToPath(
  new URL('./npm_dependency_cache_main.ts', import.meta.url),
);
const CI_COMMANDS = new Set(['ci', 'clean-install']);
/** Flags that change only what npm prints, so they never split the cache. */
const OUTPUT_ONLY =
  /^(--(no-)?(audit|fund|progress|color|update-notifier)(=.*)?|--(loglevel|logs-max)=.*|--(silent|quiet|verbose)|-[sqd])$/;
/** Flags that stop npm from installing. The wrapper leaves them to npm. */
const NO_INSTALL = /^(--dry-run(=true)?|--help|-h|--usage|-\?)$/;
/** Settings that npm or common install scripts read from the environment. */
const INSTALL_SETTINGS =
  /^(npm_config_|ELECTRON_|PUPPETEER_|PLAYWRIGHT_|SHARP_|ESBUILD_)|^(NODE_ENV|PYTHON|CC|CXX)$/i;
const LOCKFILES = ['npm-shrinkwrap.json', 'package-lock.json'];
const LIFECYCLE_SCRIPTS = [
  'preinstall',
  'install',
  'postinstall',
  'preprepare',
  'prepare',
  'postprepare',
];
/** An orphaned partial entry older than this belongs to no live publication. */
const PARTIAL_ENTRY_SECONDS = 24 * 60 * 60;
const absent = (error: unknown) =>
  ['ENOENT', 'ENOTDIR'].includes(String((error as NodeJS.ErrnoException).code));
const token = () => randomUUID().replaceAll('-', '');

export interface NpmCiRequest {
  /** The package folder whose `node_modules` npm replaces. */
  readonly directory: string;
  /** Every argument except the folder choice, because each can change the installed tree. */
  readonly arguments: readonly string[];
}
/** Read a plain `npm ci [--prefix DIR] [--flag...]`. Anything else returns null and runs unchanged. */
export function npm_ci_request(argv: readonly string[], cwd: string): NpmCiRequest | null {
  let prefix: string | null = null,
    command: string | null = null;
  const rest: string[] = [];
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]!;
    if (argument === '--prefix') {
      const value = argv[++index];
      if (value === undefined) return null;
      prefix = value;
    } else if (argument.startsWith('--prefix=')) prefix = argument.slice('--prefix='.length);
    else if (NO_INSTALL.test(argument)) return null;
    else if (OUTPUT_ONLY.test(argument)) continue;
    else if (argument.startsWith('-')) rest.push(argument);
    else if (command === null && CI_COMMANDS.has(argument)) command = argument;
    // A bare value can belong to a flag (`--omit dev`) or be a package name. Leave it to npm.
    else return null;
  }
  if (command === null) return null;
  return { directory: resolve(cwd, prefix ?? '.'), arguments: rest };
}

async function optional_file(path: string): Promise<Buffer | null> {
  try {
    return await readFile(path);
  } catch (error) {
    if (absent(error) || (error as NodeJS.ErrnoException).code === 'EISDIR') return null;
    throw error;
  }
}
async function hash_folder(hash: ReturnType<typeof createHash>, root: string, folder = root) {
  let entries;
  try {
    entries = await readdir(folder, { withFileTypes: true });
  } catch (error) {
    if (absent(error)) return;
    throw error;
  }
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) await hash_folder(hash, root, path);
    else if (entry.isFile()) hash.update(`${relative(root, path)}\0`).update(await readFile(path));
  }
}
/**
 * The cache key: everything that shapes what `npm ci` installs. Returns null for a folder the
 * cache does not take: no lockfile, npm workspaces, or root install scripts other than
 * `patch-package`, whose whole effect is inside `node_modules`.
 */
export async function npm_ci_key(
  request: NpmCiRequest,
  environment: Readonly<NodeJS.ProcessEnv>,
  runtime: string,
): Promise<string | null> {
  const manifest = await optional_file(join(request.directory, 'package.json'));
  if (manifest === null) return null;
  let lockfile: Buffer | null = null;
  for (const name of LOCKFILES) {
    lockfile = await optional_file(join(request.directory, name));
    if (lockfile !== null) break;
  }
  if (lockfile === null) return null;
  const parsed = JSON.parse(manifest.toString('utf8')) as {
    workspaces?: unknown;
    scripts?: Record<string, unknown>;
  };
  if (parsed.workspaces !== undefined) return null;
  for (const name of LIFECYCLE_SCRIPTS) {
    const script = parsed.scripts?.[name];
    if (script !== undefined && !/^patch-package(\s|$)/.test(String(script))) return null;
  }
  const settings = Object.entries(environment)
    .filter(([name]) => INSTALL_SETTINGS.test(name))
    .sort(([a], [b]) => (a < b ? -1 : 1));
  const hash = createHash('sha256');
  hash.update(JSON.stringify({ format: 1, runtime, arguments: request.arguments, settings }));
  for (const content of [
    manifest,
    lockfile,
    await optional_file(join(request.directory, '.npmrc')),
    environment.HOME ? await optional_file(join(environment.HOME, '.npmrc')) : null,
  ])
    hash.update(`${content?.length ?? -1}\0`).update(content ?? '');
  await hash_folder(hash, join(request.directory, 'patches'));
  return hash.digest('hex').slice(0, 32);
}

/** Recreate `source` at `target`: new folders, the same files by hard link, the same symlinks. */
export async function link_tree(source: string, target: string): Promise<void> {
  await mkdir(target);
  await Promise.all(
    (await readdir(source, { withFileTypes: true })).map(async (entry) => {
      const from = join(source, entry.name),
        to = join(target, entry.name);
      if (entry.isDirectory()) await link_tree(from, to);
      else if (entry.isSymbolicLink()) await symlink(await readlink(from), to);
      else if (entry.isFile()) await link(from, to);
      else throw new Error(`Cannot share ${from}: not a file, folder or symlink`);
    }),
  );
}
/** Make every file read-only and refuse an absolute symlink, which would name one checkout. */
async function seal_tree(folder: string): Promise<void> {
  await Promise.all(
    (await readdir(folder, { withFileTypes: true })).map(async (entry) => {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) await seal_tree(path);
      else if (entry.isSymbolicLink()) {
        if (isAbsolute(await readlink(path)))
          throw new Error(`Cannot share ${path}: its symlink target is absolute`);
      } else if (entry.isFile()) await chmod(path, (await lstat(path)).mode & 0o555);
    }),
  );
}

/** Link a cached tree into the checkout. Returns false when there is no entry for the key. */
export async function link_cached_tree(cache_root: string, key: string, directory: string) {
  const entry = join(cache_root, key);
  if (!(await lstat(entry).catch(() => null))?.isDirectory()) return false;
  const target = join(directory, 'node_modules');
  await rm(target, { recursive: true, force: true });
  try {
    await link_tree(join(entry, 'node_modules'), target);
  } catch (error) {
    await rm(target, { recursive: true, force: true });
    throw error;
  }
  const now = new Date();
  await utimes(entry, now, now).catch(() => {});
  return true;
}
/**
 * Add a checkout's fresh `node_modules` to the cache. The entry appears whole, by one rename,
 * and a concurrent publication of the same key keeps the first entry.
 */
export async function publish_tree(cache_root: string, key: string, directory: string) {
  const entry = join(cache_root, key);
  if (await lstat(entry).catch(() => null)) return;
  await mkdir(cache_root, { recursive: true, mode: 0o700 });
  const partial = join(cache_root, `${key}.${token()}.tmp`);
  try {
    await mkdir(partial);
    await link_tree(join(directory, 'node_modules'), join(partial, 'node_modules'));
    await seal_tree(join(partial, 'node_modules'));
    await rename(partial, entry);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'EEXIST' && code !== 'ENOTEMPTY') throw error;
  } finally {
    await rm(partial, { recursive: true, force: true });
  }
}

/** Remove entries unused for 30 days and orphaned partial entries. */
export async function clean_npm_dependency_cache(cache_root: string, now: number) {
  let names: string[];
  try {
    names = await readdir(cache_root);
  } catch (error) {
    if (absent(error)) return [];
    throw error;
  }
  const removed: string[] = [];
  for (const name of names) {
    const path = join(cache_root, name);
    const info = await stat(path).catch(() => null);
    if (!info) continue;
    const age = now - info.mtimeMs / 1000;
    if (
      name.endsWith('.tmp') ? age < PARTIAL_ENTRY_SECONDS : age < NPM_DEPENDENCY_RETENTION_SECONDS
    )
      continue;
    // Rename first, so a Worker never links from an entry that is half removed.
    const doomed = join(cache_root, `${name}.${token()}.removing.tmp`);
    if (name.endsWith('.tmp')) await rm(path, { recursive: true, force: true });
    else {
      await rename(path, doomed);
      await rm(doomed, { recursive: true, force: true });
    }
    removed.push(path);
  }
  return removed;
}

/** The facts outside the package folder that shape the tree: Node, its native ABI, and npm. */
export function npm_runtime(real_npm: string, environment: NodeJS.ProcessEnv): string {
  const node = execFileSync(
    'node',
    ['-p', 'process.version+" "+process.platform+" "+process.arch+" "+process.versions.modules'],
    { env: environment, encoding: 'utf8' },
  ).trim();
  const npm = execFileSync(real_npm, ['--version'], { env: environment, encoding: 'utf8' }).trim();
  return `${node} npm ${npm}`;
}

/** The wrapper's work for one `npm ci`. Returns the exit code. */
export async function run_npm_ci(
  cache_root: string,
  real_npm: string,
  argv: readonly string[],
  cwd: string,
  environment: NodeJS.ProcessEnv,
): Promise<number> {
  const run_real = () =>
    spawnSync(real_npm, argv, { stdio: 'inherit', cwd, env: environment }).status ?? 1;
  // A Worker that suspects a bad cache entry can install for itself.
  const request =
    environment.PANELS_NPM_DEPENDENCY_CACHE === 'off' ? null : npm_ci_request(argv, cwd);
  if (request === null) return run_real();
  let key: string | null = null;
  try {
    key = await npm_ci_key(request, environment, npm_runtime(real_npm, environment));
    if (key !== null && (await link_cached_tree(cache_root, key, request.directory))) {
      process.stderr.write(
        `Panels linked ${join(request.directory, 'node_modules')} from the shared npm dependency cache. ` +
          'Its files are read-only and shared with other checkouts.\n',
      );
      return 0;
    }
  } catch (error) {
    process.stderr.write(`Panels npm dependency cache skipped: ${String(error)}\n`);
  }
  const status = run_real();
  if (status !== 0 || key === null) return status;
  try {
    await publish_tree(cache_root, key, request.directory);
  } catch (error) {
    process.stderr.write(
      `Panels could not add node_modules to the npm dependency cache: ${String(error)}\n`,
    );
  }
  return status;
}
