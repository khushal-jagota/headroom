import type { ReadSql } from '../../../core/database/contracts.ts';
import type { ConversationEventKind } from '../../events.ts';
import { HISTORY_PAGE_ITEMS } from '../configuration.ts';

export interface Fact {
  sequence: number;
  kind: ConversationEventKind;
  created_at: number;
  payload: string;
  skipped_calls?: number;
  result_sequence?: number | null;
  outcome?: 'completed' | 'failed' | null;
}

// These events have no transcript row. Keep their positions in the facts so
// that a change to the reader never requires a rebuild.
const metadata = new Set<ConversationEventKind>([
  'plan_updated',
  'dangerous_mode_released',
  'explicit_reply_missing',
]);
export const TRANSCRIPT_KINDS = `kind NOT IN ('${[...metadata].join("','")}')`;

const columns = `i.ordinal,i.sequence,i.kind,i.result_sequence,i.outcome,e.created_at,
  CASE WHEN i.kind='tool_call_finished' THEN json_remove(e.payload,'$.detail') ELSE e.payload END AS payload`;
const join = `conversation_fact_items i CROSS JOIN conversation_events e
  ON e.conversation_id=i.conversation_id AND e.sequence=i.sequence`;

// Preserve both edges of every consecutive stretch of ordinary calls. The gap
// between ordinals counts the interior. Layout still decides which stretches
// belong together, including across withdrawals, usage events and paired sends.
export function read_items(
  sql: ReadSql,
  id: string,
  first: number,
  last: number,
  titles: readonly string[],
  target?: number,
  after?: number,
): Fact[] {
  const range = [id, first, last];
  const count =
    last - first >= HISTORY_PAGE_ITEMS &&
    sql.get<{ calls: number }>(
      'SELECT sum(call_count) AS calls FROM conversation_fact_turns WHERE conversation_id=? AND first_sequence BETWEEN ? AND ?',
      range,
    )?.calls;
  if (!count || count <= HISTORY_PAGE_ITEMS) {
    return sql.all<Fact>(
      `SELECT ${columns} FROM ${join}
      WHERE i.conversation_id=? AND i.sequence BETWEEN ? AND ? AND i.${TRANSCRIPT_KINDS} ORDER BY i.sequence`,
      range,
    );
  }
  const bound = (order: string) =>
    sql.get<{ ordinal: number }>(
      `SELECT ordinal FROM conversation_fact_items
    WHERE conversation_id=? AND sequence BETWEEN ? AND ? ORDER BY sequence ${order} LIMIT 1`,
      range,
    )!.ordinal;
  const start = bound('ASC'),
    end = bound('DESC');
  // Potential send commands and subagents need the same read-time recognition as
  // raw events. A title match alone never decides whether to hide a command.
  const borders = sql.all<{ ordinal: number }>(
    `SELECT ordinal FROM conversation_fact_items
    WHERE conversation_id=? AND sequence BETWEEN ? AND ? AND
    (kind!='tool_call_started' OR title IN (SELECT value FROM json_each(?))
      OR (tool_kind='execute' AND instr(coalesce(command,title),'panels')>0)
      OR sequence=? OR sequence>? OR result_sequence>?)`,
    [
      ...range,
      JSON.stringify(titles),
      target ?? 0,
      after ?? last,
      after ?? Number.MAX_SAFE_INTEGER,
    ],
  );
  const ordinals = new Set([start, end]);
  for (const { ordinal } of borders) {
    if (ordinal > start) ordinals.add(ordinal - 1);
    ordinals.add(ordinal);
    if (ordinal < end) ordinals.add(ordinal + 1);
  }
  const selected = sql.all<Fact & { ordinal: number }>(
    `SELECT ${columns} FROM json_each(?) j CROSS JOIN ${join}
    WHERE i.conversation_id=? AND i.ordinal=j.value ORDER BY i.sequence`,
    [JSON.stringify([...ordinals]), id],
  );
  // Calculate gaps before removing metadata. Otherwise an omitted metadata
  // item between calls would count as another tool call.
  for (let i = 1; i < selected.length; i++)
    selected[i].skipped_calls = selected[i].ordinal - selected[i - 1].ordinal - 1;
  return selected.filter((item) => !metadata.has(item.kind));
}

export function read_calls(
  sql: ReadSql,
  id: string,
  first: number,
  last: number,
  older: boolean,
  limit: number,
) {
  return sql.all<Fact>(
    `SELECT ${columns} FROM ${join}
    WHERE i.conversation_id=? AND i.sequence BETWEEN ? AND ? AND i.kind='tool_call_started'
    ORDER BY i.sequence ${older ? 'DESC' : 'ASC'} LIMIT ?`,
    [id, first, last, limit],
  );
}
