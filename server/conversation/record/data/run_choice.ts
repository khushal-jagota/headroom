/** What a conversation runs with, as its row records it. */
import type { ReadSql } from '../../../core/database/contracts.ts';
import type { BackendInstanceId } from '../../../drivers/core/identity.ts';
import type { RunChoice } from '../../logic/run_choice.ts';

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
