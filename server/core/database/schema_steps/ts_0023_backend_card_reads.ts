/**
 * A backend card says when its machine last answered, and whether the last read failed.
 *
 * `read_at` is the time of the machine's last answer. `refresh_failure_json` holds the time and
 * the reason of the last failed read, until a later read succeeds. Cards saved before this step
 * have no read time, so the next read asks their machine again.
 */
import type { SchemaStep } from './contracts.ts';

export const backend_card_reads_step: SchemaStep = {
  revision: 'ts_0023_backend_card_reads',
  previous_revision: 'ts_0022_cheap_readiness_scan',
  apply(tx) {
    tx.run('ALTER TABLE machine_backend_snapshots ADD COLUMN read_at TEXT');
    tx.run('ALTER TABLE machine_backend_snapshots ADD COLUMN refresh_failure_json TEXT');
  },
};
