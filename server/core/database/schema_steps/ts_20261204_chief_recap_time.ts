import type { SchemaStepBody } from './contracts.ts';

export const chief_recap_time_step: SchemaStepBody = {
  revision: 'ts_20261204_chief_recap_time',
  apply(tx) {
    tx.run('ALTER TABLE chief_settings ADD COLUMN recap_updated_at INTEGER');
    tx.run('DROP TRIGGER resource_chief_settings_update');
    tx.run(`CREATE TRIGGER resource_chief_settings_update AFTER UPDATE ON chief_settings
      WHEN OLD.label IS NOT NEW.label OR OLD.recap IS NOT NEW.recap
        OR OLD.recap_updated_at IS NOT NEW.recap_updated_at
        OR OLD.employee_backend IS NOT NEW.employee_backend
        OR OLD.employee_launch_model IS NOT NEW.employee_launch_model
        OR OLD.employee_launch_reasoning_effort IS NOT NEW.employee_launch_reasoning_effort
      BEGIN INSERT INTO resource_source_versions(source_kind,source_id,revision)
        VALUES ('chief-settings',NEW.employee_id,1)
        ON CONFLICT(source_kind,source_id) DO UPDATE SET revision=revision+1; END`);
  },
};
