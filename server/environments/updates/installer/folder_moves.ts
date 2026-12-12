/** A stopped update can move folders in the served tree without copying their contents. */
import { lstatSync, readFileSync, realpathSync, renameSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fsync_directory_sync } from '../../../core/fsync.ts';
import { is_record } from '../../../core/records.ts';
import { assert_test_database_path } from '../../../core/test_paths.ts';
import { attempt_path, missing, read_record_json, replace_existing_json } from '../attempts.ts';
import { installer_attempt_id } from './configuration.ts';

interface FolderMove {
  readonly from: string;
  readonly to: string;
  readonly device: string;
  readonly inode: string;
}

function paths(database: string, attempt: string) {
  const data = realpathSync(dirname(resolve(assert_test_database_path(database))));
  const root = join(data, 'files');
  const journal = join(
    data,
    'update-installer-' + installer_attempt_id(attempt),
    'folder-moves.json',
  );
  return { data, root, journal };
}

function served_path(root: string, name: string): string {
  if (
    name.split('/').some((part) => !part || part === '.' || part === '..') ||
    name.includes('\\') ||
    name.includes('\0')
  )
    throw new Error('Invalid served folder path');
  const path = join(root, name);
  if (realpathSync(dirname(path)) !== dirname(path))
    throw new Error('A served folder parent is a symbolic link');
  return path;
}

function directory(path: string) {
  const entry = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (entry && !entry.isDirectory()) throw new Error('Expected a real served folder');
  return entry;
}

function read_journal(journal: string): FolderMove[] {
  try {
    if (!lstatSync(journal).isFile() || realpathSync(journal) !== journal)
      throw new Error('Update folder journal is not a regular file');
    const stored = read_record_json(journal);
    if (!is_record(stored) || !Array.isArray(stored.moves))
      throw new Error('Invalid update folder journal');
    return stored.moves.map((move: unknown) => {
      if (
        !is_record(move) ||
        typeof move.from !== 'string' ||
        typeof move.to !== 'string' ||
        typeof move.device !== 'string' ||
        typeof move.inode !== 'string'
      )
        throw new Error('Invalid update folder move');
      return { from: move.from, to: move.to, device: move.device, inode: move.inode };
    });
  } catch (error) {
    if (missing(error)) return [];
    throw error;
  }
}

function rename_folder(from: string, to: string): void {
  renameSync(from, to);
  fsync_directory_sync(dirname(from));
  if (dirname(to) !== dirname(from)) fsync_directory_sync(dirname(to));
}

/** The candidate schema entry calls this while it holds the stopped installer's lock. */
export function move_served_folder(
  database: string,
  attempt: string,
  from: string,
  to: string,
): void {
  const { data, root, journal } = paths(database, attempt);
  if (readFileSync(join(data, 'update-barrier.json'), 'utf8').trim() !== attempt)
    throw new Error('Folder moves require the current stopped update');
  const record = read_record_json(attempt_path(data));
  if (
    !is_record(record) ||
    record.attempt_id !== attempt ||
    record.state !== 'installing' ||
    typeof record.backup !== 'string' ||
    record.backup.length === 0
  )
    throw new Error('Served folder moves require a recorded rollback snapshot');
  if (realpathSync(dirname(journal)) !== dirname(journal))
    throw new Error('Update folder journal parent is a symbolic link');
  const original = served_path(root, from);
  const target = served_path(root, to);
  const entry = directory(original);
  if (!entry || directory(target))
    throw new Error('Served folder move has a missing source or occupied destination');
  const moves = read_journal(journal);
  moves.push({ from, to, device: String(entry.dev), inode: String(entry.ino) });
  replace_existing_json(journal, { moves });
  rename_folder(original, target);
}

/** Undo in reverse order. A retry accepts the recorded inode only at its source or destination. */
export function restore_served_folders(database: string, attempt: string): void {
  const { root, journal } = paths(database, attempt);
  const moves = read_journal(journal);
  for (const move of moves.toReversed()) {
    const original = served_path(root, move.from);
    const target = served_path(root, move.to);
    const source = directory(original);
    const destination = directory(target);
    const entry = source ?? destination;
    if (
      (source && destination) ||
      !entry ||
      String(entry.dev) !== move.device ||
      String(entry.ino) !== move.inode
    )
      throw new Error('Cannot restore a served folder whose identity changed');
    if (destination) rename_folder(target, original);
    moves.pop();
    replace_existing_json(journal, { moves });
  }
}

export function forget_served_folder_moves(database: string, attempt: string): void {
  const { journal } = paths(database, attempt);
  try {
    if (realpathSync(dirname(journal)) !== dirname(journal))
      throw new Error('Update folder journal parent is a symbolic link');
    unlinkSync(journal);
    fsync_directory_sync(dirname(journal));
  } catch (error) {
    if (!missing(error)) throw error;
  }
}
