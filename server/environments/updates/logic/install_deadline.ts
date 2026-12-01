/** The expected end of the trial for the status screen. */
import {
  DATABASE_BACKUP_BYTES_PER_SECOND,
  DATABASE_BACKUP_FLOOR_SECONDS,
  UPDATE_INSTALL_DEADLINE_SECONDS,
  UPDATE_SEND_DRAIN_SECONDS,
} from '../configuration.ts';
import { SCHEMA_STEP_TIMEOUT_SECONDS } from '../installer/configuration.ts';

/** One copy of the database: a backup before the install, or a restore during a rollback. */
export function database_copy_seconds(database_bytes: number): number {
  return Math.max(DATABASE_BACKUP_FLOOR_SECONDS, database_bytes / DATABASE_BACKUP_BYTES_PER_SECOND);
}

export function install_deadline_seconds(input: {
  readonly backup: boolean;
  readonly steps: boolean;
  readonly database_bytes: number;
}): number {
  const copy = database_copy_seconds(input.database_bytes);
  return (
    UPDATE_INSTALL_DEADLINE_SECONDS +
    (input.backup ? copy : 0) +
    (input.steps ? SCHEMA_STEP_TIMEOUT_SECONDS + copy : 0)
  );
}

/**
 * The deadline from the press, before preparation knows whether a snapshot or steps run.
 * A page that loses the server while it prepares still shows the update until then.
 * Preparation copies a snapshot and drains sends, and the install can take the longest path.
 */
export function press_deadline_seconds(database_bytes: number): number {
  return (
    database_copy_seconds(database_bytes) +
    UPDATE_SEND_DRAIN_SECONDS +
    install_deadline_seconds({ backup: true, steps: true, database_bytes })
  );
}
