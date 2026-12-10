/** The Python command journal, format one. */
export { COMMAND_JOURNAL_FORMAT_VERSION } from '../../wire.generated.ts';
export const JOURNAL_NAME = 'commands.sqlite3';
export const JOURNAL_REFUSAL =
  'unsupported command journal format; preserve the spool for compatible Panels';
export const JOURNAL_SCHEMA = [
  `CREATE TABLE commands (
    command_id TEXT PRIMARY KEY,
    command_sequence INTEGER NOT NULL,
    executor_incarnation TEXT NOT NULL,
    mailbox_command_json BLOB NOT NULL,
    phase TEXT NOT NULL CHECK(phase IN ('recorded','finished')),
    result_json BLOB,
    result_reported INTEGER NOT NULL DEFAULT 0 CHECK(result_reported IN (0,1)),
    outputs_published INTEGER NOT NULL DEFAULT 1 CHECK(outputs_published IN (0,1)),
    recorded_at_ms INTEGER NOT NULL)`,
  "CREATE INDEX unreported ON commands(command_sequence) WHERE phase='finished' AND result_reported=0",
] as const;

/** Additive metadata in format one. A rolled-back runtime still queues settlements. */
export const JOURNAL_COMPACTION_SCHEMA = [
  'CREATE TABLE IF NOT EXISTS command_compaction_queue (command_id TEXT PRIMARY KEY NOT NULL)',
  `CREATE TABLE IF NOT EXISTS command_compaction_scan (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    last_rowid INTEGER NOT NULL,
    through_rowid INTEGER NOT NULL)`,
  `INSERT OR IGNORE INTO command_compaction_scan
    VALUES(1,0,(SELECT COALESCE(MAX(rowid),0) FROM commands))`,
  `CREATE TRIGGER IF NOT EXISTS queue_command_compaction
    AFTER UPDATE OF phase,result_reported,outputs_published ON commands
    WHEN NEW.phase='finished' AND NEW.result_reported=1 AND NEW.outputs_published=1
      AND (OLD.phase='recorded' OR OLD.result_reported=0 OR OLD.outputs_published=0)
      AND length(NEW.mailbox_command_json)>0
    BEGIN
      INSERT INTO command_compaction_queue(command_id) VALUES(NEW.command_id)
        ON CONFLICT(command_id) DO NOTHING;
    END`,
] as const;
