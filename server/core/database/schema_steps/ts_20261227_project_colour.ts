import type { SchemaStepBody } from './contracts.ts';

export const project_colour_step: SchemaStepBody = {
  revision: 'ts_20261227_project_colour',
  apply(tx) {
    tx.run('ALTER TABLE projects ADD COLUMN colour_override INTEGER');
  },
};
