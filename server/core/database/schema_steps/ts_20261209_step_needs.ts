/**
 * Step openers become needs, and decision notes move onto the attempt they start.
 *
 * Each open attempt gets its step-opener need: a queued attempt's opener is open, an active one
 * is in flight under its opener's message id, and a waiting one is done. A decision note that has
 * not reached the Worker moves onto its Ticket's open attempt, whose opener carries it: a note
 * still waiting, or one sent in an opener whose ledger outcome is not delivered. A sent note with
 * no ledger row left was delivered, as before. Then the note table goes.
 */
import type { SchemaStepBody } from './contracts.ts';

const NOW = "CAST(strftime('%s','now') AS INTEGER)";
/** The ledger state of the opener that carried a note, as `decision_messages.ts` read it. */
const OPENER_LEDGER_STATE =
  '(SELECT r.state FROM recipient_deliveries r WHERE r.submission_id=m.conversation_id||' +
  "':'||CASE WHEN instr(m.sender_message_id,'|decision|')>0 THEN " +
  "substr(m.sender_message_id,1,instr(m.sender_message_id,'|decision|')-1) " +
  'ELSE m.sender_message_id END)';
const UNDELIVERED_NOTE = `(m.travel_state='waiting' OR (m.travel_state='sent' AND ${OPENER_LEDGER_STATE}!='delivered'))`;

export const step_needs_step: SchemaStepBody = {
  revision: 'ts_20261209_step_needs',
  apply(tx) {
    tx.run(
      "ALTER TABLE ticket_step_attempts ADD COLUMN decision_notes TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(decision_notes))",
    );
    tx.run(
      "UPDATE ticket_step_attempts SET decision_notes=(SELECT json_group_array(json_object('operation_id',n.decision_id,'text',n.model_text)) " +
        `FROM (SELECT m.decision_id,m.model_text FROM ticket_decision_messages m WHERE m.ticket_id=ticket_step_attempts.ticket_id AND ${UNDELIVERED_NOTE} ` +
        'ORDER BY m.created_at,m.rowid) n) ' +
        "WHERE state!='closed' AND EXISTS (SELECT 1 FROM ticket_decision_messages m WHERE m.ticket_id=ticket_step_attempts.ticket_id " +
        `AND ${UNDELIVERED_NOTE})`,
    );
    tx.run(
      'INSERT INTO needs(need_key,kind,ticket_id,recipient_kind,recipient_id,state,submission_id,created_at,updated_at) ' +
        "SELECT 'step_opener:'||a.ticket_id||':'||a.attempt_id,'step_opener',a.ticket_id,'ticket',a.ticket_id," +
        "CASE a.state WHEN 'queued' THEN 'open' WHEN 'active' THEN 'in_flight' ELSE 'done' END," +
        `CASE WHEN a.state='active' THEN a.opener_message_id END,${NOW},${NOW} ` +
        "FROM ticket_step_attempts a WHERE a.state IN ('queued','active','waiting')",
    );
    tx.run('DROP TABLE ticket_decision_messages');
  },
};
