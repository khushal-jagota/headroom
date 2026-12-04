import type { SchemaStepBody } from './contracts.ts';

export const manager_order_step: SchemaStepBody = {
  revision: 'ts_20261203_manager_order',
  apply(tx) {
    tx.run('ALTER TABLE managers ADD COLUMN sidebar_position INTEGER NOT NULL DEFAULT 0');
    tx.run(`WITH positions AS (
      SELECT id, row_number() OVER (ORDER BY created_at,id) - 1 AS position FROM managers
    ) UPDATE managers SET sidebar_position=(SELECT position FROM positions WHERE positions.id=managers.id)`);
  },
};
