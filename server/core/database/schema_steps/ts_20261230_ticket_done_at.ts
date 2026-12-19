import type { SchemaStepBody } from './contracts.ts';

export const ticket_done_at_step: SchemaStepBody = {
  revision: 'ts_20261230_ticket_done_at',
  apply(tx) {
    tx.run('ALTER TABLE tickets ADD COLUMN done_at INTEGER');
    // The last field before Done records explicit approval at the transition.
    // Automatic approvals and older histories can lack that event. Freeze an estimate once.
    tx.run(`WITH approvals AS (
      SELECT ticket_id,field,MAX(occurred_at) AS approved_at
      FROM attention_approval_events WHERE method='explicit_accept' GROUP BY ticket_id,field
    )
    UPDATE tickets SET done_at=COALESCE((
      SELECT approved_at FROM approvals WHERE ticket_id=tickets.id
        AND field=CASE WHEN json_valid(workflow_json)
          THEN json_extract(workflow_json,'$.stages[#-2].gating_field') END
    ),updated_at) WHERE stage='done'`);
  },
};
