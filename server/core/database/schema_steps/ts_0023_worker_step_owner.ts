/**
 * Decision notes stop keeping their own delivery status.
 *
 * A note now only says whether it waits for the next step opener, was sent inside one, or is
 * closed. Whether a sent note reached the agent is its opener's outcome in the recipient ledger.
 * Old statuses map as follows: pending waits; sending, queued, delivered and uncertain were sent;
 * refused and discarded never reached the agent, so they wait again; closed stays closed.
 *
 * Reaching Done now ends the step. Every note of a done Ticket closes, and a claim that a late
 * outcome left errored or out on a done Ticket returns to rest.
 */
import type { SchemaStep } from './contracts.ts';

export const worker_step_owner_step: SchemaStep = {
  revision: 'ts_0023_worker_step_owner',
  previous_revision: 'ts_0022_cheap_readiness_scan',
  apply(tx) {
    tx.run(
      "CREATE TABLE ticket_decision_messages_new (decision_id TEXT PRIMARY KEY,ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,action TEXT NOT NULL,field TEXT NOT NULL,proposal_revision INTEGER,sender_kind TEXT NOT NULL,sender_id TEXT NOT NULL,request_json TEXT NOT NULL,message TEXT,model_text TEXT NOT NULL,created_at INTEGER NOT NULL,conversation_id TEXT,travel_state TEXT NOT NULL DEFAULT 'waiting' CHECK(travel_state IN ('waiting','sent','closed')),sender_message_id TEXT NOT NULL UNIQUE)",
    );
    tx.run(
      'INSERT INTO ticket_decision_messages_new SELECT m.decision_id,m.ticket_id,m.action,m.field,m.proposal_revision,m.sender_kind,m.sender_id,m.request_json,m.message,m.model_text,m.created_at,' +
        'm.conversation_id,' +
        "CASE WHEN t.stage='done' OR m.delivery_status='closed' THEN 'closed' " +
        "WHEN m.delivery_status='delivered' THEN 'sent' " +
        // An old in-flight or uncertain note whose opener the ledger refused or dropped waits again.
        "WHEN m.delivery_status IN ('sending','queued','uncertain') AND (SELECT r.state FROM recipient_deliveries r WHERE r.submission_id=m.conversation_id||':'||CASE WHEN instr(m.sender_message_id,'|decision|')>0 THEN substr(m.sender_message_id,1,instr(m.sender_message_id,'|decision|')-1) ELSE m.sender_message_id END) IN ('refused','discarded') THEN 'waiting' " +
        "WHEN m.delivery_status IN ('sending','queued','uncertain') THEN 'sent' ELSE 'waiting' END," +
        'm.sender_message_id FROM ticket_decision_messages m JOIN tickets t ON t.id=m.ticket_id',
    );
    tx.run('DROP TABLE ticket_decision_messages');
    tx.run('ALTER TABLE ticket_decision_messages_new RENAME TO ticket_decision_messages');
    tx.run(
      "CREATE INDEX ticket_decision_messages_open ON ticket_decision_messages(ticket_id,created_at) WHERE travel_state!='closed'",
    );
    tx.run(
      "UPDATE tickets SET worker_step_claim='none',worker_step_claim_revision=worker_step_claim_revision+1 WHERE stage='done' AND worker_step_claim!='none'",
    );
  },
};
