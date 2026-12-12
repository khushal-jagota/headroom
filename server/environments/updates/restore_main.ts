/** Installer-only entry, after confirmed stop; ordinary restore owns validation/rollback. */
import { restore_database_snapshot } from '../backup/restore.ts';
import { assert_test_database_path } from '../../core/test_paths.ts';
import { expand_path } from '../paths.ts';
import { restore_served_folders } from './installer/folder_moves.ts';
const args = process.argv.slice(2);
if (args.length !== 2 && args.length !== 3) {
  process.stderr.write('expected snapshot, destination database and optional update attempt\n');
  process.exitCode = 1;
} else {
  for (const path of args.slice(0, 2)) {
    assert_test_database_path(path);
    assert_test_database_path(expand_path(path));
  }
  if (args[2] !== undefined) restore_served_folders(expand_path(args[1]!), args[2]);
  await restore_database_snapshot(args[0]!, args[1]!, { live_stopped: true });
}
