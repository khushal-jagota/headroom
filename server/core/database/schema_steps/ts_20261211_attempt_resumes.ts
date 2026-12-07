/**
 * Recovery moves into the Ticket core. An interrupted attempt closes and a queued resume attempt
 * takes its place: `resume_count` counts the resumes in a row for one step, and `resume_reason`
 * is what the resume's opener tells the Worker. The withheld error alert goes, because nothing
 * waits on deploy recovery any more.
 *
 * Live state converts without repeats:
 * - An errored attempt whose alert deploy recovery withheld while it tried to resume becomes a
 *   queued resume attempt, and its step opener opens. Its notes stay behind: the attempt was
 *   following a running turn, so its opener, and the notes in it, had arrived.
 * - Any other errored attempt with a withheld alert keeps it withheld: its alert is recorded as
 *   done, so dropping the flag sends nothing old.
 *
 * Deploy recovery stops naming Step Attempts, so its two attempt columns go. A Ticket's
 * interruption that still waits stays as context for the resume opener.
 */
import type { SchemaStepBody } from './contracts.ts';

const NOW = "CAST(strftime('%s','now') AS INTEGER)";
/** The reasons deploy recovery gave the attempts it meant to resume. */
const AWAITING_RECOVERY =
  "state='errored' AND error_alert_withheld=1 AND error_reason IN ('interrupted by a deploy','interrupted by a home crash','interrupted by a machine restart')";
/** The mark that this step puts on the attempts it resumes, before it clears it again. */
const MARKED = 'resume_count=-1';

export const attempt_resumes_step: SchemaStepBody = {
  revision: 'ts_20261211_attempt_resumes',
  apply(tx) {
    tx.run('ALTER TABLE ticket_step_attempts ADD COLUMN resume_count INTEGER NOT NULL DEFAULT 0');
    tx.run('ALTER TABLE ticket_step_attempts ADD COLUMN resume_reason TEXT');
    tx.run(`UPDATE ticket_step_attempts SET ${MARKED} WHERE ${AWAITING_RECOVERY}`);
    tx.run(`UPDATE ticket_step_attempts SET state='closed',updated_at=${NOW} WHERE ${MARKED}`);
    tx.run(
      'INSERT INTO ticket_step_attempts(ticket_id,stage,state,error_reason,opened_at,updated_at,decision_notes,resume_count,resume_reason) ' +
        `SELECT ticket_id,stage,'queued',NULL,${NOW},${NOW},'[]',1,error_reason ` +
        `FROM ticket_step_attempts WHERE ${MARKED} ORDER BY attempt_id`,
    );
    tx.run(`UPDATE ticket_step_attempts SET resume_count=0 WHERE ${MARKED}`);
    tx.run(
      'INSERT OR IGNORE INTO needs(need_key,kind,ticket_id,recipient_kind,recipient_id,state,created_at,updated_at) ' +
        "SELECT 'step_opener:'||a.ticket_id||':'||a.attempt_id,'step_opener',a.ticket_id,'ticket',a.ticket_id," +
        `'open',${NOW},${NOW} FROM ticket_step_attempts a WHERE a.state='queued' AND a.resume_count=1`,
    );
    tx.run(
      'INSERT OR IGNORE INTO needs(need_key,kind,ticket_id,recipient_kind,recipient_id,summary,state,created_at,updated_at) ' +
        "SELECT 'error_alert:'||t.id||':'||a.attempt_id,'error_alert',t.id," +
        "CASE WHEN t.manager_kind='chief' THEN 'chief' ELSE 'manager' END," +
        "CASE WHEN t.manager_kind='chief' THEN 'chief' ELSE t.manager_id END,NULL," +
        `'done',${NOW},${NOW} FROM ticket_step_attempts a JOIN tickets t ON t.id=a.ticket_id ` +
        "WHERE a.state='errored' AND a.error_alert_withheld=1 " +
        "AND (t.manager_kind='chief' OR EXISTS (SELECT 1 FROM managers m WHERE m.id=t.manager_id))",
    );
    tx.run('ALTER TABLE ticket_step_attempts DROP COLUMN error_alert_withheld');
    tx.run('ALTER TABLE deploy_interruptions DROP COLUMN attempt_id');
    tx.run('ALTER TABLE deploy_interruption_deliveries DROP COLUMN restored_attempt_id');
  },
};
