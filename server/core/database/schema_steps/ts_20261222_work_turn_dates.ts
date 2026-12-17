import type { SchemaStepBody } from './contracts.ts';

export const work_turn_dates_step: SchemaStepBody = {
  revision: 'ts_20261222_work_turn_dates',
  apply(tx) {
    tx.run(
      "CREATE INDEX work_turn_dates ON conversation_events(created_at,conversation_id,sequence,kind) WHERE kind IN ('prompt','agent_turn_started')",
    );
  },
};
