import type { SchemaStepBody } from './contracts.ts';

export const ticket_starting_branch_step: SchemaStepBody = {
  revision: 'ts_20261202_ticket_starting_branch',
  apply(tx) {
    tx.run('ALTER TABLE tickets ADD COLUMN starting_branch TEXT');
  },
};
