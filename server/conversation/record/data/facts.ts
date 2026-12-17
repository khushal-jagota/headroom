import type { ReadSql, TransactionSql } from '../../../core/database/contracts.ts';
import type { ConversationEventPayload } from '../../events.ts';

export const FACTS_VERSION = 1;

interface Progress {
  through_sequence: number;
  first_sequence: number;
  item_count: number;
}
export function fact_progress(sql: ReadSql, id: string) {
  return sql.get<Progress>(
    'SELECT through_sequence,first_sequence,item_count FROM conversation_fact_state WHERE conversation_id=? AND version=?',
    [id, FACTS_VERSION],
  );
}

// Tool identities can be reused. A result belongs to the nearest earlier start,
// even across a turn boundary. Keep the final result in the original turn or
// the first late result, just as a reader of the event record does.
function record_result(
  tx: TransactionSql,
  id: string,
  call: string,
  sequence: number,
  first: number,
  status: string,
) {
  const start = tx.get<{ sequence: number }>(
    `SELECT sequence FROM conversation_events
    WHERE conversation_id=? AND kind IN ('tool_call_started','tool_call_finished')
    AND kind='tool_call_started' AND json_extract(payload,'$.tool_call_id')=? AND sequence<?
    ORDER BY sequence DESC LIMIT 1`,
    [id, call, sequence],
  );
  if (!start) return false;
  tx.run(
    `UPDATE conversation_fact_items SET result_sequence=?, outcome=?
    WHERE conversation_id=? AND sequence=? AND (sequence>=? OR result_sequence IS NULL)`,
    [sequence, status, id, start.sequence, first],
  );
  return true;
}

// The ordinal counts items, not events. A linked result updates the item in place.
// No choice about how a tool or message appears enters this transaction.
export function append_facts(
  tx: TransactionSql,
  id: string,
  events: readonly { sequence: number; payload: ConversationEventPayload }[],
  progress = fact_progress(tx, id),
) {
  if (!events.length) return;
  let first = progress?.first_sequence ?? 1;
  let ordinal = progress?.item_count ?? 0;
  let items = 0,
    calls = 0;
  for (const { sequence, payload } of events) {
    const tool = payload.kind === 'tool_call_started' ? payload : null;
    const linked =
      payload.kind === 'tool_call_finished' &&
      record_result(tx, id, payload.tool_call_id, sequence, first, payload.tool_call_status);
    if (!linked) {
      let command: string | null = null;
      let object = 0;
      if (tool?.detail?.trimStart().startsWith('{')) {
        try {
          const input: unknown = JSON.parse(tool.detail);
          object = 1;
          if (
            tool.detail.startsWith('{') &&
            input &&
            typeof input === 'object' &&
            'command' in input &&
            typeof input.command === 'string'
          )
            command = input.command;
        } catch {
          /* Tool detail can be plain text. */
        }
      }
      tx.run(
        `INSERT INTO conversation_fact_items
        (conversation_id,sequence,ordinal,kind,title,tool_kind,command,input_object) VALUES(?,?,?,?,?,?,?,?)`,
        [
          id,
          sequence,
          ++ordinal,
          payload.kind,
          tool?.title ?? null,
          tool?.tool_kind ?? null,
          command,
          tool ? object : null,
        ],
      );
      items++;
      if (tool) calls++;
    }
    const ending = payload.kind === 'turn_ended' ? payload.ending : null;
    if (ending || sequence === events.at(-1)!.sequence) {
      tx.run(
        `INSERT INTO conversation_fact_turns VALUES(?,?,?,?,?,?)
        ON CONFLICT(conversation_id,first_sequence) DO UPDATE SET
          last_sequence=excluded.last_sequence,item_count=item_count+excluded.item_count,
          call_count=call_count+excluded.call_count,ending=excluded.ending`,
        [id, first, sequence, items, calls, ending],
      );
      if (ending) first = sequence + 1;
      items = calls = 0;
    }
  }
  tx.run(
    `INSERT INTO conversation_fact_state VALUES(?,?,?,?,?)
    ON CONFLICT(conversation_id) DO UPDATE SET through_sequence=excluded.through_sequence,
      first_sequence=excluded.first_sequence,item_count=excluded.item_count`,
    [id, FACTS_VERSION, events.at(-1)!.sequence, first, ordinal],
  );
}
