import type { SchemaStepBody } from './contracts.ts';

// The installer creates empty tables. History stays readable during the online build.
export const conversation_facts_step: SchemaStepBody = {
  revision: 'ts_20261226_conversation_facts',
  apply(tx) {
    tx.run(`CREATE TABLE conversation_fact_state (
      conversation_id TEXT PRIMARY KEY REFERENCES conversations(conversation_id) ON DELETE CASCADE,
      version INTEGER NOT NULL, through_sequence INTEGER NOT NULL, first_sequence INTEGER NOT NULL,
      item_count INTEGER NOT NULL
    ) WITHOUT ROWID`);
    tx.run(`CREATE TABLE conversation_fact_turns (
      conversation_id TEXT NOT NULL REFERENCES conversations(conversation_id) ON DELETE CASCADE,
      first_sequence INTEGER NOT NULL, last_sequence INTEGER NOT NULL,
      item_count INTEGER NOT NULL, call_count INTEGER NOT NULL, ending TEXT,
      PRIMARY KEY(conversation_id,first_sequence)
    ) WITHOUT ROWID`);
    tx.run(`CREATE TABLE conversation_fact_items (
      conversation_id TEXT NOT NULL REFERENCES conversations(conversation_id) ON DELETE CASCADE,
      sequence INTEGER NOT NULL, ordinal INTEGER NOT NULL, kind TEXT NOT NULL,
      tool_call_id TEXT, result_sequence INTEGER, outcome TEXT, title TEXT, tool_kind TEXT, command TEXT, input_object INTEGER,
      PRIMARY KEY(conversation_id,sequence), UNIQUE(conversation_id,ordinal)
    ) WITHOUT ROWID`);
    tx.run(`CREATE INDEX conversation_item_call ON conversation_fact_items(conversation_id,tool_call_id,sequence)
      WHERE tool_call_id IS NOT NULL`);
    tx.run(`CREATE INDEX conversation_item_result ON conversation_fact_items(conversation_id,result_sequence)
      WHERE result_sequence IS NOT NULL`);
  },
};
