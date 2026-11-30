/** What a conversation runs with, as its row records it. */
import type { ReadSql } from '../../../core/database/contracts.ts';
import type { BackendInstanceId } from '../../../drivers/core/identity.ts';
import { selection_change_from_wire } from '../../logic/run_choice.ts';
import type { RunChoice, SelectionChange } from '../../logic/run_choice.ts';

/** Null for a missing conversation, or an old one that never recorded its model. */
export function read_conversation_run_choice(
  sql: ReadSql,
  conversation_id: string,
): RunChoice | null {
  const row = sql.get<{
    backend_key: string;
    model: string | null;
    reasoning_effort: string | null;
  }>('SELECT backend_key,model,reasoning_effort FROM conversations WHERE conversation_id=?', [
    conversation_id,
  ]);
  return row === undefined || row.model === null
    ? null
    : {
        backend_key: row.backend_key as BackendInstanceId,
        model: row.model,
        reasoning_effort: row.reasoning_effort,
      };
}

/**
 * A message as stored, with its change in this build's shape. A message stored by an earlier
 * build names its change in the three older fields, which are read against what the
 * conversation runs.
 */
export function with_stored_selection_change<T extends Record<string, unknown>>(
  sql: ReadSql,
  conversation_id: string,
  stored: T,
): Omit<T, 'model_change' | 'reasoning_effort_change' | 'reasoning_effort_is_set'> & {
  selection_change: SelectionChange | null;
} {
  const { model_change, reasoning_effort_change, reasoning_effort_is_set, ...rest } = stored;
  if ('selection_change' in rest)
    return rest as typeof rest & { selection_change: SelectionChange | null };
  const running = read_conversation_run_choice(sql, conversation_id);
  return {
    ...rest,
    selection_change: selection_change_from_wire(
      {
        model_change: model_change as string | null | undefined,
        reasoning_effort_change: reasoning_effort_change as string | null | undefined,
        reasoning_effort_is_set: reasoning_effort_is_set as boolean | undefined,
      },
      running ?? { model: null, reasoning_effort: null },
    ),
  };
}

/**
 * What a conversation will run with once its held messages are delivered: its row, with the
 * last held change applied. A partial choice that arrives now is completed against this, so it
 * does not undo a change that is still waiting.
 */
export function read_next_run_choice(sql: ReadSql, conversation_id: string): RunChoice | null {
  const running = read_conversation_run_choice(sql, conversation_id);
  if (running === null) return null;
  const held = sql.all<{ payload: string }>(
    'SELECT payload FROM conversation_held_prompts WHERE conversation_id=? ORDER BY position DESC',
    [conversation_id],
  );
  for (const row of held) {
    const change = with_stored_selection_change(
      sql,
      conversation_id,
      JSON.parse(row.payload),
    ).selection_change;
    if (change !== null) return { ...running, ...change };
  }
  return running;
}
