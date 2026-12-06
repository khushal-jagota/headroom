/**
 * Step Attempts replace the worker-step claim.
 *
 * A Ticket's claim (none, out or errored, with a revision) and its paired-opener mark become rows
 * in ticket_step_attempts, one try at a stage each. An opener's dispatch record moves onto its
 * attempt. Live state converts as follows, for Tickets that are not Done:
 *
 * - an out claim becomes an active attempt, and keeps its opener's message id and dispatch state;
 * - an errored claim becomes an errored attempt;
 * - a resting claim with a paired-opener mark for the current stage becomes a waiting attempt;
 * - a resting claim with no pending proposal becomes a queued attempt: its step is due;
 * - a resting claim with a pending proposal has no attempt: filing the proposal ended the step.
 *
 * Attempt ids continue above every old claim revision, so an opener message id or a
 * worker-error notice can never repeat one from before. A deploy-interruption row holds a claim
 * revision that no attempt matches, so its automatic recovery stops; a restart recovers it.
 */
import type { SchemaStepBody } from './contracts.ts';

export const step_attempts_step: SchemaStepBody = {
  revision: 'ts_20261206_step_attempts',
  apply(tx) {
    tx.run(
      "CREATE TABLE ticket_step_attempts (attempt_id INTEGER PRIMARY KEY AUTOINCREMENT,ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,stage TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('queued','active','waiting','errored','closed')),error_reason TEXT,opener_message_id TEXT UNIQUE,opener_dispatch TEXT CHECK(opener_dispatch IN ('prepared','dispatch_started')),opened_at INTEGER NOT NULL,updated_at INTEGER NOT NULL)",
    );
    tx.run(
      "CREATE UNIQUE INDEX ticket_step_attempts_open ON ticket_step_attempts(ticket_id) WHERE state!='closed'",
    );
    tx.run(
      "CREATE INDEX ticket_step_attempts_working ON ticket_step_attempts(state) WHERE state IN ('queued','active')",
    );
    tx.run(
      "INSERT INTO sqlite_sequence(name,seq) SELECT 'ticket_step_attempts',MAX(COALESCE((SELECT MAX(worker_step_claim_revision) FROM tickets),0),COALESCE((SELECT MAX(source_revision) FROM manager_wakes WHERE source_kind='worker_error'),0))",
    );
    tx.run(
      'INSERT INTO ticket_step_attempts(ticket_id,stage,state,error_reason,opener_message_id,opener_dispatch,opened_at,updated_at) ' +
        'SELECT t.id,t.stage,' +
        "CASE WHEN t.worker_step_claim='out' THEN 'active' WHEN t.worker_step_claim='errored' THEN 'errored' " +
        "WHEN EXISTS(SELECT 1 FROM ticket_paired_stage_openers o WHERE o.ticket_id=t.id AND o.stage=t.stage) THEN 'waiting' ELSE 'queued' END," +
        'NULL,' +
        "CASE WHEN t.worker_step_claim='out' THEN (SELECT d.sender_message_id FROM worker_step_dispatch_intents d WHERE d.ticket_id=t.id AND d.claim_revision=t.worker_step_claim_revision) END," +
        "CASE WHEN t.worker_step_claim='out' THEN (SELECT d.state FROM worker_step_dispatch_intents d WHERE d.ticket_id=t.id AND d.claim_revision=t.worker_step_claim_revision) END," +
        't.updated_at,t.updated_at FROM tickets t ' +
        "WHERE t.stage!='done' AND (t.worker_step_claim!='none' OR t.pending_proposal IS NULL) " +
        'ORDER BY t.id',
    );
    tx.run('DROP TABLE worker_step_dispatch_intents');
    tx.run('DROP TABLE ticket_paired_stage_openers');
    tx.run('ALTER TABLE tickets DROP COLUMN worker_step_claim');
    tx.run('ALTER TABLE tickets DROP COLUMN worker_step_claim_revision');
    tx.run('ALTER TABLE deploy_interruptions RENAME COLUMN claim_revision TO attempt_id');
    tx.run('UPDATE deploy_interruptions SET attempt_id=NULL');
    tx.run(
      'ALTER TABLE deploy_interruption_deliveries RENAME COLUMN restored_claim_revision TO restored_attempt_id',
    );
    tx.run('UPDATE deploy_interruption_deliveries SET restored_attempt_id=NULL');
  },
};
