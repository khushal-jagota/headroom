/** Publication and update constants. */
export const SUPPORTED_UPDATE_SCHEMA_FLOOR = 'video_upload_ledger';
export const UPDATE_ARTIFACT_RETENTION_DAYS = 30;
export const UPDATE_AVAILABILITY_REFRESH_SECONDS = 60;
export const UPDATE_SEND_DRAIN_SECONDS = 30;
export const UPDATE_HEALTH_TIMEOUT_SECONDS = 300;
export const UPDATE_INSTALL_DEADLINE_SECONDS = 900;
// More than twice the measured backup rate (2.7 GB in about 60 s).
export const DATABASE_BACKUP_BYTES_PER_SECOND = 20_000_000;
export const DATABASE_BACKUP_FLOOR_SECONDS = 120;
export const INSTALLER_LAUNCH_TIMEOUT_SECONDS = 30;
export const STAGED_APP_PREFIX = '.app-next-';
export const PREVIOUS_APP_PREFIX = '.app-previous-';
export const ATTEMPT_FILE_NAME = 'update-attempt.json';
// The installer adapter owns its executable language and copied filename.
export const ATTEMPT_OBSERVER_SECONDS = 0.25;
// One confirmation covers each Mac app for this long. A Mac that reconnects later stays as it is.
export const UPDATE_CONFIRMATION_SECONDS = 24 * 60 * 60;
