import type { SchemaStepBody } from './contracts.ts';

export const review_activity_lifecycle_step: SchemaStepBody = {
  revision: 'ts_20261203_review_activity_lifecycle',
  apply(tx) {
    tx.run(
      'ALTER TABLE notification_live_activities ADD COLUMN generation INTEGER NOT NULL DEFAULT 0',
    );
    tx.run(
      'ALTER TABLE notification_live_activities ADD COLUMN state_version INTEGER NOT NULL DEFAULT 0',
    );
    tx.run(
      "ALTER TABLE notification_live_activities ADD COLUMN phase TEXT NOT NULL DEFAULT 'unknown'",
    );
    tx.run(
      'ALTER TABLE notification_live_activities ADD COLUMN report_registration_version INTEGER NOT NULL DEFAULT 0',
    );
    tx.run(
      'ALTER TABLE notification_live_activities ADD COLUMN report_revision INTEGER NOT NULL DEFAULT 0',
    );
    tx.run('ALTER TABLE notification_live_activities ADD COLUMN selected_activity_id TEXT');
    tx.run('ALTER TABLE notification_live_activities ADD COLUMN inventory_json TEXT');
    tx.run('ALTER TABLE notification_live_activities ADD COLUMN pending_attempt_id INTEGER');
    tx.run('ALTER TABLE notification_live_activities ADD COLUMN last_attempt_at INTEGER');
    tx.run(`CREATE TABLE notification_live_activity_events (
      event_id INTEGER PRIMARY KEY AUTOINCREMENT, device_id TEXT NOT NULL,
      generation INTEGER NOT NULL, kind TEXT NOT NULL, occurred_at INTEGER NOT NULL,
      completed_at INTEGER, count INTEGER NOT NULL, outcome TEXT NOT NULL,
      apns_status INTEGER, failure_category TEXT, registration_version INTEGER NOT NULL,
      revision INTEGER, inventory_json TEXT, attempt_id INTEGER,
      has_update_token INTEGER, has_push_to_start_token INTEGER
    )`);
    tx.run(
      'CREATE INDEX notification_live_activity_events_time ON notification_live_activity_events(occurred_at)',
    );
  },
};
