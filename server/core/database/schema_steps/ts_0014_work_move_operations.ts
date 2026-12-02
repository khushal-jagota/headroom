/** Move progress survives browser navigation and server interruption. */
import type { SchemaStepBody } from './contracts.ts';
export const work_move_operations_step: SchemaStepBody = {
  revision: 'ts_0014_work_move_operations',
  apply(tx) {
    tx.run(
      'CREATE TABLE work_move_operations (operation_id TEXT PRIMARY KEY, started_at_ms INTEGER NOT NULL, finished_at_ms INTEGER, operation_json TEXT NOT NULL)',
    );
  },
};
