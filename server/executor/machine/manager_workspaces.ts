/** A stopped machine can bind a Manager's new identity to its existing private workspace.
 * The provider still sees exactly the same working directory and session cursor.
 */
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { is_record } from '../../core/records.ts';
import { ExecutorValidationError } from '../protocol_errors.ts';
import { error_code, safe_component } from './file_metadata.ts';

export class ManagerWorkspaces {
  private readonly folders = new Map<string, string>();
  private readonly owners = new Map<string, string>();

  constructor(root: string) {
    const path = join(root, 'manager-workspaces.json');
    let stored: unknown;
    try {
      if (!lstatSync(path).isFile())
        throw new ExecutorValidationError('Manager workspace bindings must be a regular file');
      stored = JSON.parse(readFileSync(path, 'utf8'));
    } catch (error) {
      if (error_code(error) === 'ENOENT') return;
      throw error;
    }
    if (!is_record(stored))
      throw new ExecutorValidationError('Manager workspace bindings must be an object');
    for (const [owner, folder] of Object.entries(stored)) {
      safe_component(owner);
      if (typeof folder !== 'string')
        throw new ExecutorValidationError('Invalid Manager workspace folder');
      safe_component(folder);
      if (owner === folder) continue;
      if (this.owners.has(folder) || this.folders.has(folder) || this.owners.has(owner))
        throw new ExecutorValidationError('Manager workspace bindings overlap');
      this.folders.set(owner, folder);
      this.owners.set(folder, owner);
    }
  }

  existing_folder(owner: string): string | undefined {
    if (this.owners.has(owner))
      throw new ExecutorValidationError(
        'The Manager workspace belongs to its replacement identity',
      );
    return this.folders.get(owner);
  }

  owner_for_folder(folder: string): string {
    return this.owners.get(folder) ?? folder;
  }
}
