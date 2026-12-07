/**
 * Needs replace the Manager wake tables.
 *
 * A need is one thing a runner must do, keyed by the occasion that caused it. The rule set in
 * `apply()` derives review notices and error alerts from Ticket state. Failed turns and measure
 * source failures write their own notice needs. The mover batches every open notice for one
 * recipient into one message, and the recipient ledger settles them.
 *
 * Live state converts so that the switch sends no repeat:
 *
 * - a parked proposal held by a Manager or the Chief gets a review notice. It is open only when an
 *   unsent proposal wake waits for it. Otherwise it is done: its holder already heard of it;
 * - an errored attempt of a supervised Ticket gets an error alert on the same rule. An errored
 *   attempt with no worker-error wake at all withheld its alert, as a deploy capture does;
 * - every other open wake that was never handed to delivery becomes an open notice need.
 */
import type { SchemaStepBody } from './contracts.ts';

/** A wake that was handed to delivery at least once, or closed. */
const SENT_WAKE =
  '(w.closed_at IS NOT NULL OR EXISTS (SELECT 1 FROM manager_wake_batch_members m ' +
  'JOIN manager_wake_batches b ON b.id=m.batch_id WHERE m.wake_id=w.id ' +
  "AND b.status IN ('offering','dispatching','accepted','uncertain','delivered')))";
/** Unsent, still open. */
const UNSENT_WAKE = `NOT ${SENT_WAKE}`;
/** Old wakes name the claim revision, while new needs name the attempt id. */
const WORKER_ERROR_WAKE =
  "w.ticket_id=a.ticket_id AND w.source_kind='worker_error' AND w.source_revision=a.legacy_claim_revision";
const NOW = "CAST(strftime('%s','now') AS INTEGER)";

export const needs_step: SchemaStepBody = {
  revision: 'ts_20261208_needs',
  apply(tx) {
    tx.run(
      "CREATE TABLE needs (need_key TEXT PRIMARY KEY,kind TEXT NOT NULL CHECK(kind IN ('step_opener','review_notice','error_alert','turn_failure_notice','source_failure_notice')),ticket_id TEXT,recipient_kind TEXT NOT NULL CHECK(recipient_kind IN ('chief','manager','ticket')),recipient_id TEXT NOT NULL,summary TEXT,measure_source_id TEXT,source_episode INTEGER,source_responsibility_revision INTEGER,state TEXT NOT NULL CHECK(state IN ('open','in_flight','done','stopping')),submission_id TEXT,not_before INTEGER,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL)",
    );
    tx.run('CREATE INDEX needs_ticket ON needs(ticket_id) WHERE ticket_id IS NOT NULL');
    tx.run(
      "CREATE INDEX needs_open_recipient ON needs(recipient_kind,recipient_id,created_at) WHERE state='open'",
    );
    tx.run('CREATE INDEX needs_submission ON needs(submission_id) WHERE submission_id IS NOT NULL');
    tx.run(
      'ALTER TABLE ticket_step_attempts ADD COLUMN error_alert_withheld INTEGER NOT NULL DEFAULT 0 CHECK(error_alert_withheld IN (0,1))',
    );

    // Review notices for parked proposals that a Manager or the Chief holds.
    tx.run(
      'INSERT INTO needs(need_key,kind,ticket_id,recipient_kind,recipient_id,summary,state,created_at,updated_at) ' +
        "SELECT 'review_notice:'||t.id||':'||t.proposal_id||':'||json_extract(t.ceiling_holder,'$.kind')||':'||json_extract(t.ceiling_holder,'$.id')," +
        "'review_notice',t.id,json_extract(t.ceiling_holder,'$.kind'),json_extract(t.ceiling_holder,'$.id')," +
        "'Ticket `'||t.id||'` ('||t.title||') filed a proposal for `'||json_extract(t.pending_proposal,'$.field')||'`.'," +
        "CASE WHEN EXISTS (SELECT 1 FROM manager_wakes w WHERE w.ticket_id=t.id AND w.source_kind='proposal' " +
        `AND w.source_revision=t.proposal_id AND ${UNSENT_WAKE}) THEN 'open' ELSE 'done' END,` +
        `${NOW},${NOW} FROM tickets t ` +
        "WHERE t.pending_proposal IS NOT NULL AND json_extract(t.ceiling_holder,'$.kind') IN ('chief','manager') " +
        "AND (json_extract(t.ceiling_holder,'$.kind')='chief' OR EXISTS (SELECT 1 FROM managers m WHERE m.id=json_extract(t.ceiling_holder,'$.id')))",
    );
    // An errored attempt that never raised a worker-error wake withheld its alert.
    tx.run(
      "UPDATE ticket_step_attempts AS a SET error_alert_withheld=1 WHERE a.state='errored' AND NOT EXISTS " +
        `(SELECT 1 FROM manager_wakes w WHERE ${WORKER_ERROR_WAKE})`,
    );
    // Error alerts for errored attempts of supervised Tickets.
    tx.run(
      'INSERT INTO needs(need_key,kind,ticket_id,recipient_kind,recipient_id,summary,state,created_at,updated_at) ' +
        "SELECT 'error_alert:'||t.id||':'||a.attempt_id,'error_alert',t.id," +
        "CASE WHEN t.manager_kind='chief' THEN 'chief' ELSE 'manager' END," +
        "CASE WHEN t.manager_kind='chief' THEN 'chief' ELSE t.manager_id END," +
        "'Ticket `'||t.id||'` ('||t.title||') entered the explicit worker-error state: '||COALESCE(a.error_reason,'unknown')||'.'," +
        `CASE WHEN EXISTS (SELECT 1 FROM manager_wakes w WHERE ${WORKER_ERROR_WAKE} AND ${UNSENT_WAKE}) THEN 'open' ELSE 'done' END,` +
        `${NOW},${NOW} FROM ticket_step_attempts a JOIN tickets t ON t.id=a.ticket_id ` +
        "WHERE a.state='errored' AND a.error_alert_withheld=0 " +
        "AND (t.manager_kind='chief' OR EXISTS (SELECT 1 FROM managers m WHERE m.id=t.manager_id))",
    );
    tx.run('ALTER TABLE ticket_step_attempts DROP COLUMN legacy_claim_revision');
    // Failed-turn notices that never reached delivery.
    tx.run(
      'INSERT OR IGNORE INTO needs(need_key,kind,ticket_id,recipient_kind,recipient_id,summary,state,created_at,updated_at) ' +
        "SELECT 'turn_failure_notice:'||w.source_conversation_id||':'||w.source_revision,'turn_failure_notice'," +
        "w.ticket_id,w.target_kind,w.target_id,w.summary,'open',w.created_at,w.created_at FROM manager_wakes w " +
        "WHERE w.source_kind='turn_failure' AND w.source_conversation_id IS NOT NULL " +
        `AND w.target_kind IN ('chief','manager') AND ${UNSENT_WAKE}`,
    );
    // Measure source failures that never reached delivery.
    tx.run(
      'INSERT OR IGNORE INTO needs(need_key,kind,ticket_id,recipient_kind,recipient_id,summary,measure_source_id,source_episode,source_responsibility_revision,state,created_at,updated_at) ' +
        "SELECT 'source_failure_notice:'||w.measure_source_id||':'||w.source_episode||':'||w.source_responsibility_revision," +
        "'source_failure_notice',NULL,w.target_kind,w.target_id,w.summary,w.measure_source_id,w.source_episode," +
        "w.source_responsibility_revision,'open',w.created_at,w.created_at FROM manager_wakes w " +
        "WHERE w.source_kind='source_failure' AND w.target_kind IN ('chief','manager') " +
        `AND ${UNSENT_WAKE}`,
    );

    tx.run('DROP TABLE manager_wake_batch_members');
    tx.run('DROP TABLE manager_wake_suppressions');
    tx.run('DROP TABLE manager_wake_batches');
    tx.run('DROP TABLE manager_wakes');
  },
};
