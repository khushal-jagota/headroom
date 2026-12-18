import type { Database, TransactionSql } from '../../../core/database/contracts.ts';
import type { WriteAdmission } from '../../../environments/write_admission.ts';
import type { ConversationEventKind } from '../../events.ts';
import {
  FACT_REBUILD_BYTES,
  FACT_REBUILD_EVENTS,
  FACT_REBUILD_FIRST_RETRY_MS,
  FACT_REBUILD_MAX_RETRY_MS,
  WRITE_LOCK_RETRY_MILLISECONDS,
} from '../../runtime/configuration.ts';
import { conversation_event_payload_from_canonical_json } from '../codec.ts';
import { is_write_contention, save_error_kind } from '../settlement.ts';
import { append_facts, FACTS_VERSION } from './facts.ts';

/** Keep the old version visible as stale until both tables are empty, even across a restart. */
function clear_stale_batch(tx: TransactionSql, conversation_id: string): boolean {
  for (const [table, sequence] of [
    ['conversation_fact_items', 'sequence'],
    ['conversation_fact_turns', 'first_sequence'],
  ]) {
    const deleted = tx.run(
      `DELETE FROM ${table} WHERE conversation_id=? AND ${sequence} IN (
         SELECT ${sequence} FROM ${table} WHERE conversation_id=? ORDER BY ${sequence} LIMIT ?)`,
      [conversation_id, conversation_id, FACT_REBUILD_EVENTS],
    );
    if (deleted.changes === FACT_REBUILD_EVENTS) return true;
  }
  tx.run('DELETE FROM conversation_fact_state WHERE conversation_id=?', [conversation_id]);
  return false;
}

/** One atomic step. True means this conversation still needs work. */
export function build_facts_batch(tx: TransactionSql, conversation_id: string): boolean {
  const record = tx.get<{
    latest_sequence: number;
    version: number | null;
    through_sequence: number | null;
  }>(
    `SELECT latest_sequence, version, through_sequence
       FROM conversations LEFT JOIN conversation_fact_state USING(conversation_id)
      WHERE conversation_id=?`,
    [conversation_id],
  );
  if (!record) return false;
  const { latest_sequence, version, through_sequence } = record;
  if (version !== FACTS_VERSION && clear_stale_batch(tx, conversation_id)) return true;
  const after = version === FACTS_VERSION ? through_sequence! : 0;
  if (after === latest_sequence) return false;
  // SQLite reads the payload size from the record header without loading the body.
  const rows = tx.all<{ sequence: number; kind: ConversationEventKind; payload: string }>(
    `WITH sizes AS (
       SELECT sequence, octet_length(payload) AS bytes FROM conversation_events
       WHERE conversation_id=? AND sequence>? ORDER BY sequence LIMIT ?
     ), bounds AS (
       SELECT sequence, sum(bytes) OVER (ORDER BY sequence) - bytes AS previous_bytes FROM sizes
     )
     SELECT sequence, kind, payload FROM conversation_events
     WHERE conversation_id=? AND sequence>? AND sequence<=(
       SELECT max(sequence) FROM bounds WHERE previous_bytes<?
     ) ORDER BY sequence`,
    [conversation_id, after, FACT_REBUILD_EVENTS, conversation_id, after, FACT_REBUILD_BYTES],
  );
  if (!rows.length) {
    // Older releases could expire the last events, including the entire history.
    tx.run(
      `INSERT INTO conversation_fact_state(conversation_id,version,through_sequence,first_sequence,item_count)
       VALUES(?,?,?,1,0) ON CONFLICT(conversation_id) DO UPDATE SET through_sequence=excluded.through_sequence`,
      [conversation_id, FACTS_VERSION, latest_sequence],
    );
    return false;
  }
  append_facts(
    tx,
    conversation_id,
    rows.map(({ sequence, kind, payload }) => ({
      sequence,
      payload: conversation_event_payload_from_canonical_json(kind, payload),
    })),
  );
  return rows.at(-1)!.sequence < latest_sequence;
}

/** The server owns the timer. No writer, lease or pending SQL survives a tick. */
export function start_facts_rebuild(database: Database, admission: WriteAdmission): () => void {
  let after = '';
  let current: string | undefined;
  let timer: NodeJS.Timeout;
  let retry = FACT_REBUILD_FIRST_RETRY_MS;
  function schedule(delay = 0) {
    timer = setTimeout(tick, delay).unref();
  }
  function tick() {
    try {
      admission.lease('write', (admitted) => {
        if (!admitted) return schedule(WRITE_LOCK_RETRY_MILLISECONDS);
        current ??= database.read(
          (sql) =>
            sql.get<{ conversation_id: string }>(
              `SELECT conversation_id FROM conversations LEFT JOIN conversation_fact_state USING(conversation_id)
           WHERE conversation_id>? AND latest_sequence>0
             AND (version IS NULL OR version<>? OR through_sequence<>latest_sequence)
           ORDER BY conversation_id LIMIT 1`,
              [after, FACTS_VERSION],
            )?.conversation_id,
        );
        if (!current) return;
        const id = current;
        const more = database.write((tx) => build_facts_batch(tx, id), {
          changeSignal: 'silent',
          busyTimeoutMs: 0,
        });
        retry = FACT_REBUILD_FIRST_RETRY_MS;
        if (!more) {
          after = id;
          current = undefined;
        }
        schedule();
      });
    } catch (error) {
      if (is_write_contention(error)) return schedule(WRITE_LOCK_RETRY_MILLISECONDS);
      console.error('Conversation facts rebuild failed', current, error);
      if (current && save_error_kind(error) === 'permanent') {
        after = current;
        current = undefined;
        return schedule();
      }
      // Storage errors such as a full disk can persist across many attempts.
      // Keep the cursor and retry without holding the writer or admission.
      schedule(retry);
      retry = Math.min(2 * retry, FACT_REBUILD_MAX_RETRY_MS);
    }
  }
  schedule();
  return () => clearTimeout(timer);
}
