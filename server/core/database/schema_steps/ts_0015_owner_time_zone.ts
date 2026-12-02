import type { SchemaStepBody } from './contracts.ts';

export const owner_time_zone_step: SchemaStepBody = {
  revision: 'ts_0015_owner_time_zone',
  apply(tx) {
    tx.run('ALTER TABLE attention_history_metadata ADD COLUMN owner_time_zone TEXT');
  },
};
