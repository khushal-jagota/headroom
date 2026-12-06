/**
 * A parked proposal is named by its proposal id, and decisions keep one operation store.
 *
 * The id is the number the Ticket already kept as its pending proposal revision. Filing a
 * proposal, and readdressing a parked one to a new holder, gives it a new id. A decision names
 * the id it decides and is refused once that proposal is no longer parked. The decision
 * operation table becomes `api_operations`, the one idempotency store for `decide`.
 */
import type { SchemaStepBody } from './contracts.ts';

export const proposal_id_step: SchemaStepBody = {
  revision: 'ts_20261207_proposal_id',
  apply(tx) {
    tx.run('ALTER TABLE tickets RENAME COLUMN pending_proposal_revision TO proposal_id');
    tx.run('ALTER TABLE ticket_decision_messages RENAME COLUMN proposal_revision TO proposal_id');
    tx.run('DROP INDEX ticket_decision_operations_ticket');
    tx.run('ALTER TABLE ticket_decision_operations RENAME TO api_operations');
    tx.run('CREATE INDEX api_operations_ticket ON api_operations(ticket_id)');
  },
};
