import type { SchemaStepBody } from './contracts.ts';

export const interrupted_resume_attempt_step: SchemaStepBody = {
  revision: 'ts_20261219_interrupted_resume_attempt',
  apply(tx) {
    tx.run('ALTER TABLE deploy_interruptions ADD COLUMN resume_attempt_id INTEGER');
  },
};
