/** Recoverable managed-file quarantine for Manager deletion. */
import { existsSync, mkdirSync, renameSync, rmSync, lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { filesRoot, symlink } from './logic/paths.ts';
export interface QuarantinedFiles {
  original: string;
  quarantine: string;
}
export function quarantine_manager_files(db: string, owner: string): QuarantinedFiles | null {
  if (!db) throw new Error('managed file lifecycle needs a file-backed database');
  const root = filesRoot(db, 'manager');
  if (symlink(root)) throw new Error('managed Manager file root is a symlink');
  const original = join(root, owner);
  if (!existsSync(original) && !symlink(original)) return null;
  const quarantines = join(dirname(root), '.sprint-item-quarantine');
  mkdirSync(quarantines, { recursive: true });
  const target = join(quarantines, owner + '.' + randomUUID().replaceAll('-', ''));
  renameSync(original, target);
  return { original, quarantine: target };
}
export function restore_quarantined_files(files: QuarantinedFiles | null): void {
  if (files) renameSync(files.quarantine, files.original);
}
export function purge_quarantined_files(files: QuarantinedFiles | null): void {
  if (!files) return;
  try {
    const info = lstatSync(files.quarantine);
    rmSync(files.quarantine, {
      recursive: info.isDirectory() && !info.isSymbolicLink(),
      force: true,
    });
  } catch (error) {
    /* Canonical deletion already committed. The quarantined path is unreachable. */
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      console.warn('quarantined file purge failed', files.quarantine, error);
  }
}
