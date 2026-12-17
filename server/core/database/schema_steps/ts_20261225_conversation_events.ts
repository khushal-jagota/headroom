import type { SchemaStepBody } from './contracts.ts';

export const conversation_events_step: SchemaStepBody = {
  revision: 'ts_20261225_conversation_events',
  apply(tx) {
    // All five tables were disposable. Even an interrupted replay needs no data transfer.
    for (const suffix of ['lookups', 'groups', 'rows', 'turns', 'state'])
      tx.run(`DROP TABLE conversation_view_${suffix}`);
    tx.run(
      'CREATE INDEX conversation_event_kind ON conversation_events(conversation_id,kind,sequence)',
    );
    tx.run(`CREATE INDEX conversation_event_call ON conversation_events(conversation_id,kind,json_extract(payload,'$.tool_call_id'),sequence)
      WHERE kind IN ('tool_call_started','tool_call_finished')`);
    tx.run(`CREATE INDEX conversation_event_boundary ON conversation_events(conversation_id,kind,sequence,
      json_extract(payload,'$.sender.kind'),json_extract(payload,'$.sender_label'),json_extract(payload,'$.ending'))
      WHERE kind IN ('prompt','turn_ended')`);
    tx.run(`CREATE INDEX conversation_event_resend ON conversation_events(conversation_id,json_extract(payload,'$.reconciles_sequence'),sequence)
      WHERE kind='prompt' AND json_extract(payload,'$.reconciles_sequence') IS NOT NULL`);
  },
};
