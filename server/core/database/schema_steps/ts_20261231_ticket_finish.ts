import type { SchemaStepBody } from './contracts.ts';

export const ticket_finish_step: SchemaStepBody = {
  revision: 'ts_20261231_ticket_finish',
  apply(tx) {
    // The previous step used updated_at when it found no final approval. Only
    // replace an estimate with better evidence. A later turn can move the old
    // folder date forward, so it must never postpone an earlier finish.
    tx.run(`WITH finished AS MATERIALIZED (
      SELECT id,done_at,updated_at,created_at,
        CASE WHEN json_valid(workflow_json) THEN json_extract(workflow_json,'$.stages[#-2].gating_field') END AS field,
        CASE WHEN json_valid(workflow_json) THEN json_extract(workflow_json,'$.stages[#-2].id') END AS last_stage,
        CASE WHEN json_valid(field_approvals) THEN field_approvals ELSE '{}' END AS approvals
      FROM tickets WHERE stage='done'
    ), evidence AS (
      SELECT ticket_id,created_at AS at FROM api_operations
      WHERE CASE WHEN json_valid(receipt_json) THEN
        json_extract(receipt_json,'$.outcome')='applied' AND json_extract(receipt_json,'$.transition.stage')='done' END
      UNION ALL
      SELECT ticket_id,created_at FROM needs WHERE kind='completion_notice'
      UNION ALL
      SELECT a.ticket_id,a.occurred_at FROM attention_approval_events a
      JOIN finished f ON f.id=a.ticket_id AND f.field=a.field WHERE a.method='explicit_accept'
      UNION ALL
      -- A parked proposal closes its attempt before approval. Only an automatic
      -- final acceptance closes the attempt at the transition itself.
      SELECT a.ticket_id,a.updated_at FROM ticket_step_attempts a
      JOIN finished f ON f.id=a.ticket_id AND f.last_stage=a.stage
      JOIN json_each(f.approvals) p ON p.key=f.field
      WHERE a.state='closed' AND p.type='object' AND json_extract(p.value,'$.method')='auto_accept'
    ), exact AS (
      SELECT ticket_id,MAX(at) AS at FROM evidence GROUP BY ticket_id
    ), corrections AS MATERIALIZED (
      SELECT f.id, COALESCE(
        e.at,
        CASE WHEN w.ended_at BETWEEN f.created_at AND COALESCE(f.done_at,f.updated_at) THEN w.ended_at END,
        f.done_at,f.updated_at) AS at
      FROM finished f LEFT JOIN exact e ON e.ticket_id=f.id
      LEFT JOIN ticket_workspace_lifecycle w ON w.ticket_id=f.id AND w.deleted=0
    )
    UPDATE tickets SET done_at=c.at FROM corrections c
    WHERE tickets.id=c.id AND tickets.done_at IS NOT c.at`);
    tx.run('DROP TRIGGER ticket_workspace_turn_ended');
    tx.run('DROP TRIGGER ticket_workspace_background_ended');
    tx.run('CREATE TABLE ticket_workspace_deletions (ticket_id TEXT PRIMARY KEY)');
    tx.run(
      'INSERT INTO ticket_workspace_deletions SELECT ticket_id FROM ticket_workspace_lifecycle WHERE deleted=1',
    );
    tx.run('DROP TABLE ticket_workspace_lifecycle');
    // Each machine asks for active work before file removal. Avoid a scan of
    // finished conversations on each request, including uncertain turns.
    tx.run(`CREATE INDEX workspace_active_conversations ON conversation_lifecycle_facts(conversation_id)
      WHERE (kind='turn' AND status IN ('intent','running','unknown'))
      OR (kind='attempt' AND status='intent')
      OR (kind='request' AND status IN ('pending','answering'))`);
  },
};
