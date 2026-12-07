import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import { notice_after_commit } from '../core/database/index.ts';
import { ATTENTION_CHANGED } from '../core/changes/index.ts';
import { is_record } from '../core/records.ts';
import { reviewQueueKey } from '../navigation/views/review.ts';
import { REVIEW_SKIP_LIMIT } from './contracts.ts';
import type { ReviewSkipEntry, ReviewSkipMarks } from './contracts.ts';
import { merge_entry } from './logic/marks.ts';

interface Row {
  entry_kind: 'ticket' | 'conversation';
  entry_id: string;
  marks_json: string;
  skipped_at_ms: number;
  whole: number;
}
const entry = (row: Row): ReviewSkipEntry => ({
  kind: row.entry_kind,
  id: row.entry_id,
  marks: JSON.parse(row.marks_json) as ReviewSkipMarks,
  at: row.skipped_at_ms,
  whole: row.whole === 1,
});

/** Every skip the server holds, newest first. */
export function read_review_skips(sql: ReadSql): ReviewSkipEntry[] {
  return sql
    .all<Row>(
      'SELECT entry_kind,entry_id,marks_json,skipped_at_ms,whole FROM review_skips ORDER BY skipped_at_ms DESC,entry_kind,entry_id',
    )
    .map(entry);
}

/**
 * Merges each sent skip into the held one, so a repeat, a retry or a skip made from an older view
 * cannot make a skip older. Incoming skips for entries that already left Review are ignored, stale
 * skips are removed, and at most `REVIEW_SKIP_LIMIT` newest skips are kept.
 */
export function write_review_skips(tx: TransactionSql, sent: readonly ReviewSkipEntry[]): void {
  // The iPhone Live Activity shows skips, so a skip wakes the push loop.
  notice_after_commit(tx, ATTENTION_CHANGED);
  const held = new Map(read_review_skips(tx).map((item) => [key(item), item]));
  for (const item of sent) {
    if (!reviewQueueKey(tx, item, null)) continue;
    const before = held.get(key(item));
    const next = before ? merge_entry(before, item) : item;
    held.set(key(item), next);
    tx.run(
      'INSERT INTO review_skips (entry_kind,entry_id,marks_json,skipped_at_ms,whole) VALUES (?,?,?,?,?) ON CONFLICT(entry_kind,entry_id) DO UPDATE SET marks_json=excluded.marks_json,skipped_at_ms=excluded.skipped_at_ms,whole=excluded.whole',
      [next.kind, next.id, JSON.stringify(next.marks), next.at, next.whole ? 1 : 0],
    );
  }
  const kept: ReviewSkipEntry[] = [];
  for (const item of held.values()) {
    if (reviewQueueKey(tx, item, null)) kept.push(item);
    else remove(tx, item);
  }
  kept.sort((left, right) => right.at - left.at);
  for (const item of kept.slice(REVIEW_SKIP_LIMIT)) remove(tx, item);
}

function key(item: Pick<ReviewSkipEntry, 'kind' | 'id'>): string {
  return JSON.stringify([item.kind, item.id]);
}
function remove(tx: TransactionSql, item: ReviewSkipEntry): void {
  tx.run('DELETE FROM review_skips WHERE entry_kind=? AND entry_id=?', [item.kind, item.id]);
}

/** A write's body: up to `REVIEW_SKIP_LIMIT` entries, each a Ticket or a conversation with whole marks. */
export function parse_review_skips_write(body: unknown): ReviewSkipEntry[] {
  const entries = is_record(body) ? body.entries : undefined;
  if (!Array.isArray(entries) || entries.length > REVIEW_SKIP_LIMIT)
    throw new PlannerError(
      'validation',
      `entries must be a list of at most ${REVIEW_SKIP_LIMIT} skips`,
    );
  return entries.map((raw, index) => {
    const parsed = parse_entry(raw);
    if (!parsed) throw new PlannerError('validation', 'invalid skip', { index });
    return parsed;
  });
}

const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
function parse_entry(raw: unknown): ReviewSkipEntry | null {
  if (!is_record(raw)) return null;
  const { kind, id, at, whole } = raw;
  if ((kind !== 'ticket' && kind !== 'conversation') || typeof id !== 'string' || !id) return null;
  if (!finite(at) || typeof whole !== 'boolean') return null;
  const marks = parse_marks(raw.marks);
  return marks && { kind, id, marks, at: Math.trunc(at), whole };
}
function parse_marks(raw: unknown): ReviewSkipMarks | null {
  if (!is_record(raw) || !is_record(raw.messages) || !is_record(raw.asks)) return null;
  const messages = Object.entries(raw.messages);
  const asks = Object.entries(raw.asks);
  if (!messages.every(([, sequence]) => sequence === null || finite(sequence))) return null;
  if (!asks.every(([, raised]) => finite(raised))) return null;
  const proposal = raw.proposal;
  if (
    proposal !== null &&
    !(
      is_record(proposal) &&
      typeof proposal.identity === 'string' &&
      Array.isArray(proposal.order) &&
      proposal.order.length === 2 &&
      proposal.order.every(finite)
    )
  )
    return null;
  return {
    proposal:
      proposal === null
        ? null
        : {
            identity: proposal.identity as string,
            order: [...(proposal.order as [number, number])],
          },
    messages: Object.fromEntries(messages) as ReviewSkipMarks['messages'],
    asks: Object.fromEntries(asks) as ReviewSkipMarks['asks'],
  };
}
