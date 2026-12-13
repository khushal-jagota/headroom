import type { SchemaStepBody } from './contracts.ts';

export const turn_cancellations_step: SchemaStepBody = {
  revision: 'ts_20261219_turn_cancellations',
  apply(tx) {
    tx.run(`CREATE TABLE conversation_turn_cancellations (
      id TEXT PRIMARY KEY NOT NULL,
      conversation_id TEXT NOT NULL,
      turn_number INTEGER NOT NULL,
      child_id TEXT,
      executor_incarnation TEXT,
      command_id TEXT UNIQUE,
      operation TEXT NOT NULL CHECK(operation IN ('cancel', 'stop', 'withdraw', 'detach')),
      principal_kind TEXT,
      principal_id TEXT,
      subsystem TEXT,
      reason TEXT NOT NULL,
      requested_at_ms INTEGER NOT NULL,
      finished_at_ms INTEGER,
      outcome TEXT CHECK(outcome IN ('succeeded', 'failed', 'uncertain'))
    )`);
    tx.run(`CREATE INDEX conversation_turn_cancellations_history
      ON conversation_turn_cancellations(conversation_id, requested_at_ms DESC, id DESC)`);
    tx.run('ALTER TABLE needs ADD COLUMN turn_stop_origin TEXT');
  },
};
