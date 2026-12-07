/**
 * Step Attempts replace the worker-step claim.
 *
 * A Ticket's claim (none, out or errored, with a revision) and its paired-opener mark become rows
 * in ticket_step_attempts, one try at a stage each. An opener's dispatch record moves onto its
 * attempt. Live state converts as follows, for Tickets that are not Done:
 *
 * - an out claim becomes an active attempt, and keeps its opener's message id and dispatch state;
 * - an errored claim becomes an errored attempt, and keeps the Ticket's latest opener;
 * - a resting claim with a paired-opener mark for the current stage becomes a waiting attempt,
 *   and keeps the Ticket's latest opener;
 * - a resting claim with no pending proposal becomes a queued attempt: its step is due;
 * - a resting claim with a pending proposal has no attempt: filing the proposal ended the step.
 *
 * Attempt ids continue above every old claim revision, so an opener message id or a
 * worker-error notice can never repeat one from before. Errored attempts keep the old revision
 * until the needs step can match it to the old wake. A deploy-interruption row holds a claim
 * revision that no attempt matches, so its automatic recovery stops; a restart recovers it.
 */
import type { SchemaStepBody } from './contracts.ts';

export const step_attempts_step: SchemaStepBody = {
  revision: 'ts_20261206_step_attempts',
  apply(tx) {
    // Keep the space before the temporary column. SQLite leaves it when the needs step drops it.
    tx.run(
      "CREATE TABLE ticket_step_attempts (attempt_id INTEGER PRIMARY KEY AUTOINCREMENT,ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,stage TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('queued','active','waiting','errored','closed')),error_reason TEXT,opener_message_id TEXT UNIQUE,opener_dispatch TEXT CHECK(opener_dispatch IN ('prepared','dispatch_started')),opened_at INTEGER NOT NULL,updated_at INTEGER NOT NULL, legacy_claim_revision INTEGER)",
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
    // An active attempt keeps the opener of its own claim revision. A waiting or errored attempt
    // keeps the Ticket's latest opener, whose outcome can still be pending: its late outcome must
    // still find the attempt and return its decision notes.
    tx.run(
      'INSERT INTO ticket_step_attempts(ticket_id,stage,state,error_reason,opener_message_id,opener_dispatch,opened_at,updated_at,legacy_claim_revision) ' +
        'SELECT c.id,c.stage,c.state,NULL,opener.sender_message_id,opener.state,c.updated_at,c.updated_at,' +
        "CASE WHEN c.state='errored' THEN c.revision END FROM (" +
        'SELECT t.id,t.stage,t.updated_at,t.worker_step_claim_revision AS revision,' +
        "CASE WHEN t.worker_step_claim='out' THEN 'active' WHEN t.worker_step_claim='errored' THEN 'errored' " +
        "WHEN EXISTS(SELECT 1 FROM ticket_paired_stage_openers o WHERE o.ticket_id=t.id AND o.stage=t.stage) THEN 'waiting' ELSE 'queued' END AS state " +
        "FROM tickets t WHERE t.stage!='done' AND (t.worker_step_claim!='none' OR t.pending_proposal IS NULL)) c " +
        'LEFT JOIN worker_step_dispatch_intents opener ON opener.ticket_id=c.id AND opener.claim_revision=(' +
        "CASE WHEN c.state='active' THEN c.revision WHEN c.state IN ('waiting','errored') THEN " +
        '(SELECT MAX(d.claim_revision) FROM worker_step_dispatch_intents d WHERE d.ticket_id=c.id) END) ' +
        'ORDER BY c.id',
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
