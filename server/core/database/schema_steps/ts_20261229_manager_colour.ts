import type { SchemaStepBody } from './contracts.ts';

/** Freeze the previous project assignment, including ties and overrides from the longer palette. */
export const manager_colour_step: SchemaStepBody = {
  revision: 'ts_20261229_manager_colour',
  apply(tx) {
    tx.run('ALTER TABLE managers ADD COLUMN colour_default TEXT');
    tx.run('ALTER TABLE managers ADD COLUMN colour TEXT');
    tx.run('ALTER TABLE chief_settings ADD COLUMN colour TEXT');
    tx.run(`UPDATE managers SET colour_default = 'colour-' || p.number
      FROM (SELECT id, COALESCE((colour_override - 1) % 13 + 1,
        (ROW_NUMBER() OVER (ORDER BY created_at, id) - 1) % 13 + 1) AS number
        FROM projects) AS p WHERE managers.project_id = p.id`);
    tx.run('ALTER TABLE projects DROP COLUMN colour_override');
  },
};
