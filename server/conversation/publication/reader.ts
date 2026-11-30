/** Durable attention for one dirty conversation on the source transaction. */
import type { ReadSql } from '../../core/database/contracts.ts';
import type { SignalDurableFacts } from '../contracts.ts';
import { readDurableFactsFor } from './durable.ts';

export function read_durable_facts(
  sql: ReadSql,
  conversation_id: string,
): SignalDurableFacts | null {
  return readDurableFactsFor(sql, [conversation_id])[0]?.durable ?? null;
}
