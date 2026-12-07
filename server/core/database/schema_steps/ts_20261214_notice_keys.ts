/**
 * Two follow-ups of the needs table.
 *
 * A review notice is keyed by the parked field and its holder, not by the proposal id, so a
 * Worker that files again over its own parked proposal does not notify its holder twice. The
 * stored notice of each parked proposal takes the new key with its state, so the deploy does not
 * send every parked review again. A row of an older proposal keeps its key, and the next diff of
 * its Ticket removes it.
 *
 * The table takes two written kinds: a delivery failure notice, which tells an agent that its
 * message did not arrive, and an assignment notice, which tells a Manager or the Chief that a
 * Ticket moved to it.
 */
import type { SchemaStepBody } from './contracts.ts';

export const notice_keys_step: SchemaStepBody = {
  revision: 'ts_20261214_notice_keys',
  apply(tx) {
    tx.run(
      "CREATE TABLE needs_new (need_key TEXT PRIMARY KEY,kind TEXT NOT NULL CHECK(kind IN ('step_opener','review_notice','error_alert','memory_notice','turn_failure_notice','source_failure_notice','delivery_failure_notice','assignment_notice')),ticket_id TEXT,recipient_kind TEXT NOT NULL CHECK(recipient_kind IN ('chief','manager','ticket')),recipient_id TEXT NOT NULL,summary TEXT,measure_source_id TEXT,source_episode INTEGER,source_responsibility_revision INTEGER,state TEXT NOT NULL CHECK(state IN ('open','in_flight','done','stopping')),submission_id TEXT,not_before INTEGER,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL)",
    );
    tx.run('INSERT INTO needs_new SELECT * FROM needs');
    tx.run('DROP TABLE needs');
    tx.run('ALTER TABLE needs_new RENAME TO needs');
    tx.run(
      "CREATE INDEX needs_open_recipient ON needs(recipient_kind,recipient_id,created_at) WHERE state='open'",
    );
    tx.run('CREATE INDEX needs_submission ON needs(submission_id) WHERE submission_id IS NOT NULL');
    tx.run('CREATE INDEX needs_ticket ON needs(ticket_id) WHERE ticket_id IS NOT NULL');
    tx.run(
      "UPDATE needs SET need_key=(SELECT 'review_notice:'||t.id||':'||json_extract(t.pending_proposal,'$.field')||':'||needs.recipient_kind||':'||needs.recipient_id FROM tickets t WHERE t.id=needs.ticket_id) " +
        "WHERE kind='review_notice' AND EXISTS (SELECT 1 FROM tickets t WHERE t.id=needs.ticket_id AND t.pending_proposal IS NOT NULL " +
        "AND needs.need_key='review_notice:'||t.id||':'||t.proposal_id||':'||needs.recipient_kind||':'||needs.recipient_id)",
    );
  },
};
