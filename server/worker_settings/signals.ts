import type { Database } from '../core/database/contracts.ts';
import type { ManagedChiefSettings } from './contracts.ts';
import { published_attention } from '../conversation/publication/persistence.ts';
import { readDurableFactsFor } from '../conversation/publication/durable.ts';
import { idle_attention } from '../conversation/publication/idle.ts';
import { activity_holds_work } from '../conversation/activity.ts';
/** The roster owns identity. The Chief conversation's published attention owns its signals. */
export async function add_chief_conversation_signals(
  database: Database,
  chief: ManagedChiefSettings,
) {
  const state = database.read((sql) => {
    const link = sql.get<{ conversation_id: string }>(
      'SELECT conversation_id FROM agents WHERE agent_key = ? AND conversation_id IS NOT NULL',
      [chief.employee_id],
    );
    const id = link?.conversation_id ?? null;
    if (id === null)
      return {
        conversation_id: id,
        latest_turn_ended_sequence: 0,
        owner_read_through_sequence: 0,
        attention: null,
      };
    const owner = sql.get<{ owner_read_through_sequence: number }>(
      'SELECT owner_read_through_sequence FROM conversations WHERE conversation_id=?',
      [id],
    );
    const latest = sql.get<{ sequence: number | null }>(
      "SELECT MAX(sequence) AS sequence FROM conversation_events WHERE conversation_id=? AND kind='turn_ended'",
      [id],
    );
    const durable = readDurableFactsFor(sql, [id])[0]?.durable;
    return {
      conversation_id: id,
      latest_turn_ended_sequence: latest?.sequence ?? 0,
      owner_read_through_sequence: owner?.owner_read_through_sequence ?? 0,
      attention:
        published_attention(sql, [id]).get(id) ?? (durable ? idle_attention(durable) : null),
    };
  });
  const activity = state.attention?.activity ?? 'idle';
  const signal = {
    working: activity_holds_work(activity),
    message_for_owner: state.attention?.signal.message_for_owner ?? false,
  };
  return {
    ...chief,
    conversation_id: state.conversation_id,
    conversation_signal: signal,
    conversation_activity: activity,
    awaiting_reply: signal.message_for_owner,
    agent_working: signal.working,
    needs_me: state.attention?.awaiting_answer ?? false,
    latest_turn_ended_sequence: state.latest_turn_ended_sequence,
    owner_read_through_sequence: state.owner_read_through_sequence,
  };
}
