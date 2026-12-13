import { counter } from './logic/counters.ts';
/** Home file intake: async byte work, retained parents and bounded publication. */
import { constants, fstat, fsync, lstatSync, read, readFile, renameSync, write } from 'node:fs';
import type { BigIntStats } from 'node:fs';
import { link, lstat, mkdir, open, rename, rmdir, unlink } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import {
  close_native_descriptor,
  darwin_regular_file_version,
  directory_open_flags,
  link_relative,
  mkdir_relative,
  open_relative,
  rename_relative,
  rename_relative_async,
  rmdir_relative,
  unlink_relative_async,
} from './machine/platform.ts';
import { promisify } from 'node:util';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { is_shutdown_business_cancellation } from '../conversation/shutdown.ts';
import { ExecutorValidationError } from './protocol.ts';
import { FILE_CHUNK_BYTES } from './configuration.ts';
import { version, same_version } from './machine/file_metadata.ts';
import type { FileVersion } from './machine/file_metadata.ts';
import type {
  DirectoryHandle,
  HeldFileLocation,
  InputFileReader,
  FileOperationOptions,
  WireValue,
} from './contracts.ts';
export type { FileVersion } from './machine/file_metadata.ts';

/** Proven cleanup failures, distinct from an operation's ordinary refusal. */
export class FileCleanupError extends AggregateError {
  readonly cleanup_errors: readonly unknown[];
  constructor(errors: readonly unknown[], cleanup_errors: readonly unknown[]) {
    super(errors, 'Executor file cleanup failed');
    this.name = 'FileCleanupError';
    this.cleanup_errors = [...cleanup_errors];
  }
}

function check_aborted(signal?: AbortSignal): void {
  if (signal?.aborted)
    throw is_shutdown_business_cancellation(signal.reason)
      ? signal.reason
      : Object.assign(new DOMException('Executor file operation aborted.', 'AbortError'), {
          cause: signal.reason,
        });
}
function has_code(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}
/** Cleanup cannot hide either the operation failure or another cleanup failure. */
async function with_cleanup<T>(
  work: () => Promise<T>,
  cleanup: () => void | Promise<void>,
): Promise<T> {
  let value!: T;
  let failed = false;
  let failure: unknown;
  try {
    value = await work();
  } catch (error) {
    failed = true;
    failure = error;
  }
  try {
    await cleanup();
  } catch (error) {
    const previous = failed && failure instanceof FileCleanupError ? failure.cleanup_errors : [];
    const current = error instanceof FileCleanupError ? error.cleanup_errors : [error];
    throw new FileCleanupError(failed ? [failure, error] : [error], [...previous, ...current]);
  }
  if (failed) throw failure;
  return value;
}
function require_linux(): void {
  if (process.platform !== 'linux')
    throw new ExecutorValidationError('Executor file intake requires Linux procfs descriptors');
}
function component(leaf: string): string {
  if (!leaf || leaf === '.' || leaf === '..' || /[/\\\0]/.test(leaf))
    throw new ExecutorValidationError('unsafe directory component');
  return leaf;
}
function at(parent: DirectoryHandle, leaf: string): string {
  require_linux();
  if (parent.fd < 0) throw new ExecutorValidationError('directory descriptor is closed');
  return `/proc/self/fd/${parent.fd}/${component(leaf)}`;
}
/** Refuse before intake. This checks the actual capability namespace, without a fallback. */
export async function assert_file_support(): Promise<void> {
  if (process.platform === 'darwin') return;
  require_linux();
  const root = await open('/', constants.O_RDONLY | constants.O_DIRECTORY);
  await with_cleanup(
    async () => {
      let view: FileHandle;
      try {
        view = await open(`/proc/self/fd/${root.fd}/.`, constants.O_RDONLY | constants.O_DIRECTORY);
      } catch (error) {
        throw Object.assign(
          new ExecutorValidationError('Executor file intake requires Linux procfs descriptors'),
          { cause: error },
        );
      }
      await with_cleanup(
        async () => {
          const original = await root.stat({ bigint: true });
          const observed = await view.stat({ bigint: true });
          if (
            original.dev !== observed.dev ||
            original.ino !== observed.ino ||
            !observed.isDirectory()
          )
            throw new ExecutorValidationError('procfs does not retain directory descriptors');
        },
        () => view.close(),
      );
    },
    () => root.close(),
  );
}
export function safe_component(value: string): string {
  if (!value || /[^A-Za-z0-9_-]/.test(value))
    throw new ExecutorValidationError('unsafe executor identifier');
  return value;
}
async function is_symlink(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isSymbolicLink();
  } catch (error) {
    if (has_code(error, 'ENOENT') || has_code(error, 'ENOTDIR')) return false;
    if (has_code(error, 'ELOOP'))
      throw new ExecutorValidationError('artifact path contains symlink');
    throw error;
  }
}
/** Source-compatible preflight. Descriptor walks, rather than this path, authorize I/O. */
export async function contained_path(root: string, relative_path: string): Promise<string> {
  if (
    !relative_path ||
    isAbsolute(relative_path) ||
    relative_path.includes('\\') ||
    /%(25|2e|2f|5c)/i.test(relative_path) ||
    relative_path.split('/').some((part) => ['', '.', '..'].includes(part))
  )
    throw new ExecutorValidationError('unsafe relative artifact path');
  if (relative_path.includes('\0') || root.includes('\0'))
    throw new ExecutorValidationError('lstat: embedded null character in path');
  if (await is_symlink(root)) throw new ExecutorValidationError('artifact root is symlink');
  let current = root;
  for (const part of relative_path.split('/')) {
    current = join(current, part);
    if (await is_symlink(current))
      throw new ExecutorValidationError('artifact path contains symlink');
  }
  return current;
}
/** Walk raw components from /; never normalize a parent component before refusal. */
export async function directory_descriptor(
  path: string,
  options: { create?: boolean } = {},
): Promise<DirectoryHandle> {
  const absolute = isAbsolute(path) ? path : `${process.cwd()}/${path}`;
  const parts = absolute.split('/').filter((part) => part !== '');
  for (const part of parts) component(part);
  await assert_file_support();
  let held: DirectoryHandle = await open('/', constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    for (const part of parts) {
      if (options.create) {
        try {
          if (process.platform === 'darwin') mkdir_relative(held.fd, part);
          else await mkdir(at(held, part), { mode: 0o700 });
          await held.sync();
        } catch (error) {
          if (!has_code(error, 'EEXIST')) throw error;
        }
      }
      const child = await open_at(held, part, directory_open_flags);
      try {
        await held.close();
      } catch (error) {
        const failure =
          error instanceof FileCleanupError ? error : new FileCleanupError([error], [error]);
        await with_cleanup(
          async () => {
            throw failure;
          },
          () => child.close(),
        );
      }
      held = child;
    }
    return held;
  } catch (error) {
    return await with_cleanup(
      async () => {
        throw error;
      },
      () => held.close(),
    );
  }
}
async function with_location<T>(
  source: string | HeldFileLocation,
  work: (location: HeldFileLocation) => Promise<T>,
): Promise<T> {
  if (typeof source !== 'string') return await work(source);
  const parent_path = dirname(source);
  const parent = await directory_descriptor(parent_path === '.' ? process.cwd() : parent_path);
  return await with_cleanup(
    () => work({ parent, leaf: basename(source), path: source }),
    () => parent.close(),
  );
}
export interface ReadableFileHandle extends InputFileReader {
  readonly fd: number;
  stat(options: { bigint: true }): Promise<BigIntStats>;
  readFile(): Promise<Buffer>;
}
export type WritableFileHandle = Pick<FileHandle, 'close' | 'sync'> & {
  write(
    bytes: Uint8Array,
    offset?: number,
    length?: number,
    position?: number | null,
  ): Promise<{ bytesWritten: number }>;
};

const read_descriptor = promisify(read);
const write_descriptor = promisify(write);
const read_descriptor_file = promisify(readFile);
const sync_descriptor = promisify(fsync);
/** Libc owns the open and close. Node's async I/O borrows the descriptor for each call. */
class DarwinFileHandle implements DirectoryHandle, ReadableFileHandle, WritableFileHandle {
  fd: number;

  constructor(fd: number) {
    this.fd = fd;
  }

  read(buffer: Buffer, offset: number, length: number, position: number | null) {
    return read_descriptor(this.fd, buffer, offset, length, position);
  }

  write(
    bytes: Uint8Array,
    offset = 0,
    length = bytes.byteLength - offset,
    position: number | null = null,
  ) {
    return write_descriptor(this.fd, bytes, offset, length, position);
  }

  readFile() {
    return read_descriptor_file(this.fd);
  }

  stat(): Promise<BigIntStats> {
    return new Promise((resolve, reject) => {
      fstat(this.fd, { bigint: true }, (error, status) => {
        if (error) reject(error);
        else resolve(status);
      });
    });
  }

  sync() {
    return sync_descriptor(this.fd);
  }

  async close() {
    if (this.fd < 0) return;
    const fd = this.fd;
    this.fd = -1;
    close_native_descriptor(fd);
  }
}

async function open_at(parent: DirectoryHandle, leaf: string, flags: number, mode?: number) {
  if (process.platform === 'darwin')
    return new DarwinFileHandle(open_relative(parent.fd, component(leaf), flags, mode));
  return await open(at(parent, leaf), flags, mode);
}
/** The returned file handle belongs to the caller. A path's parent can close after open. */
export async function regular_descriptor(
  source: string | HeldFileLocation,
): Promise<ReadableFileHandle> {
  let incoming: ReadableFileHandle | undefined;
  try {
    return await with_location(source, async (location) => {
      const handle = await open_at(
        location.parent,
        location.leaf,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        if (!(await handle.stat({ bigint: true })).isFile())
          throw new ExecutorValidationError('artifact is not regular file');
        incoming = handle;
        return handle;
      } catch (error) {
        return await with_cleanup(
          async () => {
            throw error;
          },
          () => handle.close(),
        );
      }
    });
  } catch (error) {
    // A parent close can fail after the regular file open succeeded.
    if (incoming)
      return await with_cleanup(
        async () => {
          throw error;
        },
        () => incoming!.close(),
      );
    throw error;
  }
}
export function command_input_reader(path: string): Promise<InputFileReader> {
  return regular_descriptor(path);
}
export function create_file_at(target: HeldFileLocation): Promise<WritableFileHandle> {
  return open_at(
    target.parent,
    target.leaf,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
}
/** Positional reads leave the descriptor ready for another operation starting at zero. */
export async function descriptor_hash(
  incoming: InputFileReader,
  options: FileOperationOptions = {},
): Promise<readonly [string, number]> {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(FILE_CHUNK_BYTES);
  let count = 0;
  for (;;) {
    check_aborted(options.signal);
    const { bytesRead } = await incoming.read(buffer, 0, buffer.length, count);
    check_aborted(options.signal);
    if (bytesRead === 0) return [hash.digest('hex'), count];
    hash.update(buffer.subarray(0, bytesRead));
    count = counter(count + bytesRead);
  }
}
/** Outgoing is a newly created inode at offset zero. Writes consume each block before reuse. */
export async function copy_hashed(
  incoming: ReadableFileHandle,
  outgoing: WritableFileHandle,
  options: FileOperationOptions & { byte_limit?: number } = {},
): Promise<readonly [string, number]> {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(FILE_CHUNK_BYTES);
  let count = 0;
  for (;;) {
    check_aborted(options.signal);
    const { bytesRead } = await incoming.read(buffer, 0, buffer.length, count);
    check_aborted(options.signal);
    if (bytesRead === 0) return [hash.digest('hex'), count];
    count = counter(count + bytesRead);
    if (options.byte_limit !== undefined && count > options.byte_limit)
      throw new ExecutorValidationError('file exceeds manifest length');
    hash.update(buffer.subarray(0, bytesRead));
    let offset = 0;
    while (offset < bytesRead) {
      check_aborted(options.signal);
      const { bytesWritten } = await outgoing.write(buffer, offset, bytesRead - offset, null);
      if (!bytesWritten)
        throw Object.assign(new Error('file write made no progress'), { code: 'EIO' });
      offset += bytesWritten;
    }
  }
}
/** Both parent capabilities are borrowed until all byte work and cleanup settle. */
export async function copy_verified(
  source: HeldFileLocation,
  target: HeldFileLocation,
  manifest: WireValue<'FileManifest'>,
  options: FileOperationOptions = {},
): Promise<void> {
  let created = false;
  try {
    const incoming = await regular_descriptor(source);
    await with_cleanup(
      async () => {
        check_aborted(options.signal);
        const outgoing = await create_file_at(target);
        created = true;
        await with_cleanup(
          async () => {
            const length = manifest.byte_count;
            const [digest, count] = await copy_hashed(incoming, outgoing, {
              ...options,
              byte_limit: length,
            });
            if (count !== length || digest !== manifest.sha256)
              throw new ExecutorValidationError('incomplete or corrupt file');
            await outgoing.sync();
          },
          () => outgoing.close(),
        );
      },
      () => incoming.close(),
    );
  } catch (error) {
    if (!created) throw error;
    await with_cleanup(
      async () => {
        throw error;
      },
      () => unlink_at(target.parent, target.leaf),
    );
  }
}
export async function install_verified(
  source: HeldFileLocation,
  target: HeldFileLocation,
  manifest: WireValue<'FileManifest'>,
  options: FileOperationOptions = {},
): Promise<void> {
  const temporary: HeldFileLocation = {
    parent: target.parent,
    leaf: '.tmp-' + randomUUID().replaceAll('-', ''),
    path: target.path,
  };
  let copied = false;
  await with_cleanup(
    async () => {
      await copy_verified(source, temporary, manifest, options);
      copied = true;
      check_aborted(options.signal);
      await rename_at(target.parent, temporary.leaf, target.parent, target.leaf);
      await fsync_directory(target.parent);
    },
    async () => {
      if (copied) await unlink_at(target.parent, temporary.leaf, { missing_ok: true });
    },
  );
}
export async function with_regular_descriptor<T>(
  source: string | HeldFileLocation,
  work: (incoming: ReadableFileHandle) => Promise<T>,
): Promise<T> {
  const incoming = await regular_descriptor(source);
  return await with_cleanup(
    () => work(incoming),
    () => incoming.close(),
  );
}
export function file_digest(
  source: string | HeldFileLocation,
  options: FileOperationOptions = {},
): Promise<readonly [string, number]> {
  return with_regular_descriptor(source, (incoming) => descriptor_hash(incoming, options));
}
export async function verified_version(
  source: string | HeldFileLocation,
  manifest: WireValue<'FileManifest'>,
  options: FileOperationOptions = {},
): Promise<FileVersion | null> {
  try {
    return await with_location(source, async (location) => {
      const incoming = await regular_descriptor(location);
      return await with_cleanup(
        async () => {
          const before = version(await incoming.stat({ bigint: true }));
          const [digest, count] = await descriptor_hash(incoming, options);
          const after = version(await incoming.stat({ bigint: true }));
          if (
            !same_version(before, after) ||
            digest !== manifest.sha256 ||
            count !== manifest.byte_count
          )
            return null;
          return same_version(file_version_at(location.parent, location.leaf), after)
            ? after
            : null;
        },
        () => incoming.close(),
      );
    });
  } catch (error) {
    if (has_code(error, 'ENOENT')) return null;
    throw error;
  }
}
/** Synchronous metadata only. Byte work stays outside writers. */
export function file_version_at(parent: DirectoryHandle, leaf: string): FileVersion | null {
  try {
    if (process.platform === 'darwin')
      return darwin_regular_file_version(parent.fd, component(leaf));
    const status = lstatSync(at(parent, leaf), { bigint: true });
    return status.isFile() ? version(status) : null;
  } catch (error) {
    if (has_code(error, 'ENOENT')) return null;
    throw error;
  }
}
export async function rename_at(
  from: DirectoryHandle,
  source_leaf: string,
  to: DirectoryHandle,
  target_leaf: string,
): Promise<void> {
  if (process.platform === 'darwin')
    await rename_relative_async(from.fd, component(source_leaf), to.fd, component(target_leaf));
  else await rename(at(from, source_leaf), at(to, target_leaf));
}
/** Publication only: caller retains parents and pins overwritten inodes before its writer. */
export function rename_at_sync(
  from: DirectoryHandle,
  source_leaf: string,
  to: DirectoryHandle,
  target_leaf: string,
): void {
  if (process.platform === 'darwin')
    rename_relative(from.fd, component(source_leaf), to.fd, component(target_leaf));
  else renameSync(at(from, source_leaf), at(to, target_leaf));
}
/** link() refuses an occupied hold name. No target bytes are copied or opened. */
export async function link_at(
  parent: DirectoryHandle,
  source_leaf: string,
  hold_leaf: string,
): Promise<void> {
  if (process.platform === 'darwin')
    await link_relative(parent.fd, component(source_leaf), component(hold_leaf));
  else await link(at(parent, source_leaf), at(parent, hold_leaf));
}
export async function unlink_at(
  parent: DirectoryHandle,
  leaf: string,
  options: { missing_ok?: boolean } = {},
): Promise<void> {
  try {
    if (process.platform === 'darwin') await unlink_relative_async(parent.fd, component(leaf));
    else await unlink(at(parent, leaf));
  } catch (error) {
    if (!options.missing_ok || !has_code(error, 'ENOENT')) throw error;
  }
}
/** Removes an empty folder and reports it. A folder with content, or an absent one, stays. */
export async function remove_empty_directory_at(
  parent: DirectoryHandle,
  leaf: string,
): Promise<boolean> {
  try {
    if (process.platform === 'darwin') rmdir_relative(parent.fd, component(leaf));
    else await rmdir(at(parent, leaf));
    return true;
  } catch (error) {
    if (['ENOTEMPTY', 'EEXIST', 'ENOENT'].some((code) => has_code(error, code))) return false;
    throw error;
  }
}
export function fsync_directory(parent: DirectoryHandle): Promise<void> {
  return parent.sync();
}
