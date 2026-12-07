/**
 * The memory notice becomes a need. A compaction during an attempt's turn is an outcome on the
 * attempt (`compacted_through_sequence`), and the rule set derives one memory notice from it, so
 * the mover no longer scans Tickets for lost memory. The needs table takes the new kind.
 *
 * Live state converts without loss: an active or waiting attempt whose conversation compacted
 * during a working turn after its last Worker step prompt still owes its Worker the notice. A
 * memory notice already sent is such a prompt, so it is not owed again. The attempt gets the
 * outcome, and the notice opens unless the Ticket is backlogged; the rule set opens it when the
 * backlog ends.
 */
import type { SchemaStepBody } from './contracts.ts';

const NOW = "CAST(strftime('%s','now') AS INTEGER)";

export const memory_notices_step: SchemaStepBody = {
  revision: 'ts_20261212_memory_notices',
  apply(tx) {
    tx.run('ALTER TABLE ticket_step_attempts ADD COLUMN compacted_through_sequence INTEGER');
    tx.run(
      "CREATE TABLE needs_new (need_key TEXT PRIMARY KEY,kind TEXT NOT NULL CHECK(kind IN ('step_opener','review_notice','error_alert','memory_notice','turn_failure_notice','source_failure_notice')),ticket_id TEXT,recipient_kind TEXT NOT NULL CHECK(recipient_kind IN ('chief','manager','ticket')),recipient_id TEXT NOT NULL,summary TEXT,measure_source_id TEXT,source_episode INTEGER,source_responsibility_revision INTEGER,state TEXT NOT NULL CHECK(state IN ('open','in_flight','done','stopping')),submission_id TEXT,not_before INTEGER,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL)",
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
      'UPDATE ticket_step_attempts SET compacted_through_sequence=(SELECT c.working_turn_compacted_through_sequence ' +
        'FROM tickets t JOIN conversations c ON c.conversation_id=t.conversation_id ' +
        'WHERE t.id=ticket_step_attempts.ticket_id AND c.working_turn_compacted_through_sequence > ' +
        "(SELECT MAX(e.sequence) FROM conversation_events e WHERE e.conversation_id=c.conversation_id AND e.kind='prompt' " +
        "AND substr(json_extract(e.payload,'$.sender_message_id'),1,12)='worker_step_')) " +
        "WHERE state IN ('active','waiting')",
    );
    tx.run(
      'INSERT OR IGNORE INTO needs(need_key,kind,ticket_id,recipient_kind,recipient_id,state,created_at,updated_at) ' +
        "SELECT 'memory_notice:'||a.ticket_id||':'||a.attempt_id||':'||a.compacted_through_sequence,'memory_notice',a.ticket_id,'ticket',a.ticket_id," +
        `'open',${NOW},${NOW} FROM ticket_step_attempts a JOIN tickets t ON t.id=a.ticket_id ` +
        "WHERE a.state IN ('active','waiting') AND a.compacted_through_sequence IS NOT NULL AND t.is_backlogged=0",
    );
  },
};
