import type { SchemaStepBody } from './contracts.ts';

export const agent_reset_ownership_step: SchemaStepBody = {
  revision: 'ts_20261202_agent_reset_ownership',
  apply(tx) {
    tx.run(`CREATE TABLE agent_reset_ownership (
      agent_key TEXT PRIMARY KEY,
      generation INTEGER NOT NULL,
      conversation_id TEXT
    )`);
    tx.run(`CREATE TABLE executor_synthetic_receipts (
      machine_id TEXT NOT NULL,
      sender_id TEXT NOT NULL,
      submission_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      result_json TEXT NOT NULL,
      PRIMARY KEY(machine_id,sender_id,submission_id)
    )`);
  },
};
