import type { SchemaStepBody } from './contracts.ts';

/** Keep every existing source, revision and owner while extending the ownership constraint. */
export const ticket_sources_step: SchemaStepBody = {
  revision: 'ts_20261221_ticket_sources',
  apply(tx) {
    tx.run(
      "ALTER TABLE measures ADD COLUMN manual_manager_id TEXT REFERENCES managers(id) ON DELETE SET NULL CHECK(manual_manager_id IS NULL OR origin='manual')",
    );
    // Only the owner could reserve browser uploads. CLI uploads already recorded their sender.
    tx.run(
      `ALTER TABLE conversation_video_uploads ADD COLUMN uploader TEXT NOT NULL DEFAULT '{"kind":"owner","id":"owner"}' CHECK(json_valid(uploader))`,
    );
    tx.run(`UPDATE conversation_video_uploads SET uploader=json_object(
      'kind',json_extract(json_extract(destination_json,'$.message_scope'),'$[0]'),
      'id',json_extract(json_extract(destination_json,'$.message_scope'),'$[1]'))
      WHERE json_extract(destination_json,'$.message_scope') IS NOT NULL`);
    tx.run(
      'ALTER TABLE measure_source_runs ADD COLUMN requested_by TEXT CHECK(requested_by IS NULL OR json_valid(requested_by))',
    );
    tx.run(`CREATE TABLE measure_sources_next (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, project_id TEXT NOT NULL REFERENCES projects(id),
      account TEXT NOT NULL,
      responsible_kind TEXT NOT NULL CHECK(responsible_kind IN ('chief','manager','ticket')),
      responsible_manager_id TEXT REFERENCES managers(id) ON DELETE RESTRICT,
      responsibility_revision INTEGER NOT NULL CHECK(responsibility_revision>0),
      enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)), local_time TEXT,
      source_revision INTEGER NOT NULL CHECK(source_revision>0),
      script_revision_counter INTEGER NOT NULL DEFAULT 0 CHECK(script_revision_counter>=0),
      active_script TEXT, active_script_revision INTEGER, active_script_sha256 TEXT,
      active_script_author_kind TEXT, active_script_author_id TEXT, active_script_created_at INTEGER,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      responsible_ticket_id TEXT REFERENCES tickets(id) ON DELETE RESTRICT,
      CHECK((responsible_kind='chief' AND responsible_manager_id IS NULL AND responsible_ticket_id IS NULL) OR
            (responsible_kind='manager' AND responsible_manager_id IS NOT NULL AND responsible_ticket_id IS NULL) OR
            (responsible_kind='ticket' AND responsible_ticket_id IS NOT NULL AND responsible_manager_id IS NULL)),
      CHECK((active_script IS NULL AND active_script_revision IS NULL AND active_script_sha256 IS NULL
             AND active_script_author_kind IS NULL AND active_script_author_id IS NULL AND active_script_created_at IS NULL) OR
            (active_script IS NOT NULL AND active_script_revision IS NOT NULL AND active_script_sha256 IS NOT NULL
             AND active_script_author_kind IS NOT NULL AND active_script_author_id IS NOT NULL AND active_script_created_at IS NOT NULL)),
      CHECK(enabled=0 OR (active_script IS NOT NULL AND local_time IS NOT NULL)))`);
    tx.run(`INSERT INTO measure_sources_next SELECT *, NULL FROM measure_sources`);
    tx.run(`DROP TABLE measure_sources`);
    tx.run(`ALTER TABLE measure_sources_next RENAME TO measure_sources`);
    tx.run(`CREATE INDEX idx_measure_sources_project ON measure_sources(project_id,id)`);
    tx.run(`CREATE INDEX idx_measure_sources_slot ON measure_sources(enabled,local_time,id)`);
    tx.run(
      `CREATE TRIGGER "resource_measures_measure_sources_delete" AFTER DELETE ON measure_sources BEGIN INSERT INTO resource_source_versions(source_kind,source_id,revision) VALUES ('automatic-measures','all',1) ON CONFLICT(source_kind,source_id) DO UPDATE SET revision=revision+1; END`,
    );
    tx.run(
      `CREATE TRIGGER "resource_measures_measure_sources_insert" AFTER INSERT ON measure_sources BEGIN INSERT INTO resource_source_versions(source_kind,source_id,revision) VALUES ('automatic-measures','all',1) ON CONFLICT(source_kind,source_id) DO UPDATE SET revision=revision+1; END`,
    );
    tx.run(
      `CREATE TRIGGER "resource_measures_measure_sources_update" AFTER UPDATE ON measure_sources BEGIN INSERT INTO resource_source_versions(source_kind,source_id,revision) VALUES ('automatic-measures','all',1) ON CONFLICT(source_kind,source_id) DO UPDATE SET revision=revision+1; END`,
    );
  },
};
