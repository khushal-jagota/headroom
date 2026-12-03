/**
 * A backend card says when its machine last answered, and whether the last read failed.
 *
 * `read_at` is the time of the machine's last answer. `refresh_failure_json` holds the time and
 * the reason of the last failed read, until a later read succeeds. Cards saved before this step
 * have no read time, so the next read asks their machine again.
 */
import type { SchemaStepBody } from './contracts.ts';

export const backend_card_reads_step: SchemaStepBody = {
  revision: 'ts_0024_backend_card_reads',
  apply(tx) {
    tx.run('ALTER TABLE machine_backend_snapshots ADD COLUMN read_at TEXT');
    tx.run('ALTER TABLE machine_backend_snapshots ADD COLUMN refresh_failure_json TEXT');
  },
};
