/**
 * Two changes that keep the worker readiness scan from growing with history.
 *
 * A decision message still pending on a done Ticket is never delivered, and the scan visited
 * each one. Such messages are now closed when their Ticket reaches done
 * (`close_for_done_ticket`). This step closes the ones from before that rule. It changes
 * only pending messages of done Tickets, so a second run changes nothing.
 *
 * The scan asks, for each claimed Ticket, for the newest worker-step prompt of its
 * conversation (`_latest_answering_prompt_sequence`). This partial index answers that from one
 * row, not from all the conversation's events. Its expression matches the query text exactly.
 */
import type { SchemaStep } from './contracts.ts';

export const cheap_readiness_scan_step: SchemaStep = {
  revision: 'ts_0021_cheap_readiness_scan',
  previous_revision: 'ts_0020_credential_fields',
  apply(tx) {
    tx.run(
      "UPDATE ticket_decision_messages SET delivery_status='closed' WHERE delivery_status='pending' AND ticket_id IN (SELECT id FROM tickets WHERE stage='done')",
    );
    tx.run(
      "CREATE INDEX conversation_events_answering_prompt ON conversation_events(conversation_id,sequence) WHERE kind='prompt' AND substr(json_extract(payload,'$.sender_message_id'),1,12)='worker_step_'",
    );
  },
};
