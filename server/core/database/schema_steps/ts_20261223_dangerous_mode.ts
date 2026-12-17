/** The owner's Dangerous mode switch. No row means off. */
import type { SchemaStepBody } from './contracts.ts';

export const dangerous_mode_step: SchemaStepBody = {
  revision: 'ts_20261223_dangerous_mode',
  apply(tx) {
    tx.run(
      'CREATE TABLE dangerous_mode (id INTEGER PRIMARY KEY CHECK (id=1), enabled INTEGER NOT NULL CHECK (enabled IN (0,1)), changed_at INTEGER NOT NULL)',
    );
  },
};
