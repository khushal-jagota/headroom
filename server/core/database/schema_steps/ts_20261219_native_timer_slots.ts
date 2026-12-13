import type { SchemaStepBody } from './contracts.ts';

/** One row for each live child that a native timer keeps past the idle stop. */
export const native_timer_slots_step: SchemaStepBody = {
  revision: 'ts_20261219_native_timer_slots',
  apply(tx) {
    tx.run(
      'CREATE TABLE conversation_native_timer_slots (conversation_id TEXT PRIMARY KEY REFERENCES conversations(conversation_id) ON DELETE CASCADE,machine_id TEXT NOT NULL,reserved_at INTEGER NOT NULL)',
    );
    tx.run(
      'CREATE INDEX conversation_native_timer_slots_machine ON conversation_native_timer_slots(machine_id)',
    );
  },
};
