import { lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createReadAccess } from '../../core/database/index.ts';
import { move_served_folder } from './installer/folder_moves.ts';

const legacy_root = 'sprint-items';
const legacy_quarantine = '.sprint-item-quarantine';

/** The prepared installer invokes this candidate after its stopped database step. */
export function move_manager_folders(database: string, prepared: boolean): void {
  const data = dirname(database);
  const files = join(data, 'files');
  const present = (path: string) => lstatSync(join(files, path), { throwIfNoEntry: false });
  if (!present(legacy_root) && !present(legacy_quarantine)) return;
  if (!prepared) throw new Error('Install the Manager preparation release before moving files');
  const attempt = readFileSync(join(data, 'update-barrier.json'), 'utf8').trim();
  const move = (from: string, to: string) => move_served_folder(database, attempt, from, to);
  if (present(legacy_root)) {
    move(legacy_root, 'managers');
    const reader = createReadAccess(database);
    try {
      for (const { legacy_id, manager_id } of reader.read((sql) =>
        sql.all<{ legacy_id: string; manager_id: string }>(
          'SELECT legacy_id,manager_id FROM manager_id_replacements ORDER BY legacy_id',
        ),
      )) {
        const from = join('managers', legacy_id);
        if (present(from)) move(from, join('managers', manager_id));
      }
    } finally {
      reader.close();
    }
  }
  if (present(legacy_quarantine)) move(legacy_quarantine, '.manager-quarantine');
}
