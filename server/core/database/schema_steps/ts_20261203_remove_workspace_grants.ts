import type { SchemaStepBody } from './contracts.ts';

export const remove_workspace_grants_step: SchemaStepBody = {
  revision: 'ts_20261203_remove_workspace_grants',
  apply(tx) {
    // Drop fences left by an interrupted renewal. Preserve fences from later resets and moves.
    tx.run(`UPDATE recipient_lifecycles SET retiring=0
      WHERE recipient_kind='ticket' AND retiring=1 AND EXISTS (
        SELECT 1 FROM recipient_deliveries d
        WHERE d.recipient_kind='ticket' AND d.recipient_id=recipient_lifecycles.recipient_id
          AND json_extract(d.generation,'$.retired_conversation_id') IS NOT NULL
          AND json_extract(d.generation,'$.lifecycle_generation')=recipient_lifecycles.generation
      )`);
    tx.run('DROP TRIGGER ticket_workspace_activity_insert');
    tx.run('DROP TRIGGER ticket_workspace_activity_update');
    tx.run('DROP TRIGGER ticket_workspace_background_insert');
    tx.run('DROP TRIGGER ticket_workspace_background_update');
    tx.run('DROP TABLE ticket_workspace_retirements');
  },
};
