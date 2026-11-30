/**
 * Three things let a start reuse what the previous server process derived, instead of
 * deriving it again from all history.
 *
 * - An index for the newest question to the owner in a conversation. The rail list asks it for
 *   each conversation it derives. Without it, SQLite walks every event of the conversation.
 * - The attention of each conversation, kept with the head it was computed through. A start
 *   applies only the events after that head.
 * - The fingerprint of the navigation derivation code that built the stored rail list. A start
 *   builds the rail list again only when the fingerprint differs.
 */
import type { SchemaStep } from './contracts.ts';

export const fast_start_step: SchemaStep = {
  revision: 'ts_0021_fast_start',
  previous_revision: 'ts_0020_credential_fields',
  apply(tx) {
    tx.run(
      "CREATE INDEX conversation_ask_latest ON conversation_events(conversation_id,sequence) WHERE kind IN ('permission_asked','user_input_requested')",
    );
    tx.run(
      'CREATE TABLE conversation_attention_checkpoints (conversation_id TEXT PRIMARY KEY REFERENCES conversations(conversation_id) ON DELETE CASCADE, rules_version INTEGER NOT NULL, head TEXT NOT NULL, snapshot TEXT NOT NULL)',
    );
    tx.run(
      'CREATE TABLE navigation_derivation (singleton INTEGER PRIMARY KEY CHECK(singleton=1), fingerprint TEXT NOT NULL)',
    );
  },
};
