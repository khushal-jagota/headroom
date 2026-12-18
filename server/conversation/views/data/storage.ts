/** Indexed, bounded selected-view reads and source-versioned body access. */
import type { BackendInstanceId } from '../../../drivers/core/identity.ts';
import type { ReadSql } from '../../../core/database/contracts.ts';
import { PlannerError } from '../../../core/contracts.ts';
import { AnswerFate } from '../../contracts.ts';
import * as event from '../../events.ts';
import {
  canonical_json,
  conversation_event_payload_from_canonical_json,
} from '../../record/codec.ts';
import { BODY_CHUNK_BYTES, HISTORY_PAGE_BODY_BYTES, HISTORY_PAGE_ITEMS } from '../configuration.ts';
import { VIEW_PROJECTION_VERSION, VIEW_PROTOCOL_VERSION } from '../contracts.ts';
import type {
  AskDeadReason,
  ConversationViewItem,
  ConversationViewLens,
  ConversationViewPage,
  ConversationViewRow,
  ConversationViewTurn,
  ConversationViewWorkGroup,
  ViewBodyChunk,
  ViewBodyReference,
  ViewHistoryScope,
  ViewPageCursor,
  ViewRowBody,
} from '../contracts.ts';
import { Selection } from './selection.ts';
import type {
  RowRecord,
  TurnRecord,
  GroupRecord,
  Candidate,
  Segment,
  OpenTurn,
} from '../logic/layout.ts';
import { event_has_rest_text } from '../logic/rest.ts';
import { row_body } from '../logic/bodies.ts';
import {
  countToolRun,
  type ToolRunSample,
} from '../../../../web/src/lib/conversation/toolRunKind.ts';
import { sequence_expired } from '../omissions.ts';

export class ViewBodyChanged extends Error {}

function* wire_fragments(value: unknown): Generator<string> {
  if (value === null || typeof value !== 'object') {
    yield canonical_json(value);
    return;
  }
  if (Array.isArray(value)) {
    yield '[';
    for (let index = 0; index < value.length; index++) {
      if (index) {
        yield ',';
      }
      yield* wire_fragments(value[index]);
    }
    yield ']';
    return;
  }
  yield '{';
  const entries = Object.entries(value);
  for (let index = 0; index < entries.length; index++) {
    const [key, child] = entries[index];
    if (index) {
      yield ',';
    }
    yield JSON.stringify(key) + ':';
    yield* wire_fragments(child);
  }
  yield '}';
}

export function encode_wire(value: unknown): string {
  return [...wire_fragments(value)].join('');
}

function raise_if_expired(sql: ReadSql, conversation_id: string, sequence: number): void {
  if (sequence_expired(sql, conversation_id, sequence)) {
    throw new PlannerError('diagnostic_expired', 'This diagnostic detail expired.', {
      conversation_id,
      sequence,
    });
  }
}

export function _payload(
  sql: ReadSql,
  conversation_id: string,
  sequence: number,
): event.ConversationEventPayload {
  const source = sql.get<{ kind: event.ConversationEventKind; payload: string }>(
    'SELECT kind,payload FROM conversation_events WHERE conversation_id=? AND sequence=?',
    [conversation_id, sequence],
  );
  if (source === undefined) {
    raise_if_expired(sql, conversation_id, sequence);
    throw new Error('View source is absent');
  }
  return conversation_event_payload_from_canonical_json(source.kind, source.payload);
}

export function _row_record(sql: ReadSql, conversation_id: string, sequence: number): RowRecord {
  const row = new Selection(sql, conversation_id).at(sequence)?.rows.get(sequence);
  if (!row) {
    raise_if_expired(sql, conversation_id, sequence);
    throw new Error('View row is absent');
  }
  return row;
}
/** The conversation's backend, or null when the conversation row is absent. */
export function conversation_backend(
  sql: ReadSql,
  conversation_id: string,
): BackendInstanceId | null {
  return (
    sql.get<{ backend_key: BackendInstanceId }>(
      'SELECT backend_key FROM conversations WHERE conversation_id=?',
      [conversation_id],
    )?.backend_key ?? null
  );
}

export function _body(
  sql: ReadSql,
  conversation_id: string,
  row: RowRecord,
  options: {
    stopped?: boolean;
    full_tool_detail?: boolean;
    backend_key?: BackendInstanceId | null;
  } = {},
): ViewRowBody {
  let settlement =
    row.settlement_sequence === null
      ? null
      : _payload(sql, conversation_id, row.settlement_sequence);
  const saved =
    (settlement?.kind === 'permission_answered' || settlement?.kind === 'user_input_answered') &&
    settlement.fate === AnswerFate.saved;
  if (
    saved &&
    (settlement?.kind === 'permission_answered' || settlement?.kind === 'user_input_answered')
  ) {
    const applied = sql.get(
      "SELECT 1 FROM conversation_events WHERE conversation_id=? AND kind='answer_applied' AND json_extract(payload,'$.answer_id')=?",
      [conversation_id, settlement.answer_id],
    );
    if (applied !== undefined) {
      settlement =
        settlement.kind === 'permission_answered'
          ? new event.PermissionAnsweredEventPayload({ ...settlement, fate: AnswerFate.applied })
          : new event.UserInputAnsweredEventPayload({ ...settlement, fate: AnswerFate.applied });
    }
  }
  let dead: AskDeadReason | null = null;
  if (
    ['permission_ask', 'user_input'].includes(row.row_kind) &&
    (row.settlement_sequence === null || saved)
  ) {
    const ending = sql.get(
      "SELECT sequence FROM conversation_events WHERE conversation_id=? AND kind='turn_ended' AND sequence>? ORDER BY sequence LIMIT 1",
      [conversation_id, row.sequence],
    );
    dead = ending !== undefined ? 'turn_ended' : options.stopped ? 'no_ending_recorded' : null;
  }
  // The range query omits result text. A finish without a start draws its own body.
  const source =
    row.payload.kind === 'tool_call_finished'
      ? _payload(sql, conversation_id, row.sequence)
      : row.payload;
  const value = row_body(source, {
    created_at: row.created_at,
    settlement,
    settlement_sequence:
      row.settlement_sequence ?? (source.kind === 'tool_call_finished' ? row.sequence : null),
    dead_reason: dead,
    full_tool_detail: options.full_tool_detail ?? false,
    backend_key:
      options.backend_key !== undefined
        ? options.backend_key
        : conversation_backend(sql, conversation_id),
  });
  if (value === null) {
    throw new Error('Source does not produce a view row');
  }
  return value;
}

export function _body_reference(
  row: RowRecord,
  encoded: Uint8Array,
  detail = false,
): ViewBodyReference {
  return {
    body_id: `${detail ? 'detail' : 'row'}:${row.sequence}`,
    version: `${row.changed_sequence}:${row.turn_ending_sequence ?? 0}`,
    byte_count: encoded.byteLength,
    media_type: 'application/json',
  };
}

export function read_row(
  sql: ReadSql,
  conversation_id: string,
  sequence: number,
  options: {
    stopped?: boolean;
    backend_key?: BackendInstanceId | null;
  } = {},
  row = _row_record(sql, conversation_id, sequence),
): [ConversationViewRow, number] {
  const value = _body(sql, conversation_id, row, options);
  const encoded = Buffer.from(encode_wire(value));
  let fold_rule: 'never' | 'earlier_message' | 'work' = 'never';
  if (row.row_kind === 'tool_call') {
    fold_rule = 'work';
  } else if (value.kind === 'agent_message' && !value.to_owner && row.turn_key !== null) {
    fold_rule = 'earlier_message';
  }
  const result: ConversationViewRow = {
    kind: 'row',
    key: `e${sequence}`,
    row_kind: row.row_kind,
    order: { sequence, slot: row.row_kind === 'tool_call' ? 1 : 0 },
    source_sequence: sequence,
    sender_message_id: row.effect.sender_message_id,
    changed_through_sequence: row.changed_sequence,
    created_at: row.created_at,
    turn_key: row.turn_key,
    work_group_key: row.work_group_key,
    fold_rule,
    body: { kind: 'inline', value },
  };
  if (encoded.byteLength > HISTORY_PAGE_BODY_BYTES) {
    result.body = { kind: 'deferred', reference: _body_reference(row, encoded) };
    return [result, 0];
  }
  return [result, encoded.byteLength];
}

export function read_turn(
  row: TurnRecord,
  lens: ConversationViewLens,
  latest: string | null,
  options: { stopped?: boolean } = {},
): ConversationViewTurn {
  const { key } = row;
  // Focus and Team draw a turn the same way: only Full folds its working messages.
  const narrow = lens !== 'full';
  const is_stopped = !!options.stopped && row.ending_sequence === null;
  const ended = row.ending_sequence !== null;
  const ordinary_count = row.full_message_count - row.focus_message_count;
  const retained_ordinary =
    row.latest_full_message_sequence !== null &&
    row.latest_full_message_sequence !== row.latest_focus_message_sequence;
  const last = narrow ? row.latest_focus_message_sequence : row.latest_full_message_sequence;
  return {
    kind: 'turn',
    key,
    order: { sequence: row.source_sequence, slot: 1 },
    changed_through_sequence: row.changed_sequence,
    settled: ended || is_stopped,
    stopped: is_stopped,
    started_at_unix_milliseconds: row.started_at_milliseconds,
    ending: row.ending,
    duration_seconds: ended ? Math.max(0, row.ended_at! - row.created_at) : null,
    // Tool activity stays visible in every lens. Focus does not draw it inline, but its
    // turn head counts it and opens onto it.
    tool_call_count: row.tool_call_count,
    folded_message_count:
      !narrow && (ended || is_stopped)
        ? Math.max(0, ordinary_count - Number(retained_ordinary))
        : 0,
    latest_message_key: last === null ? null : `e${last}`,
    is_latest: latest === key,
  };
}

function read_group(
  sql: ReadSql,
  conversation_id: string,
  row: GroupRecord,
  options: { stopped?: boolean; lens: ConversationViewLens; backend_key: BackendInstanceId },
): ConversationViewWorkGroup {
  const { key } = row;
  const group: ConversationViewWorkGroup = {
    kind: 'work_group',
    key,
    order: { sequence: row.source_sequence, slot: 0 },
    changed_through_sequence: row.changed_sequence,
    turn_key: row.turn_key,
    entry_count: row.entry_count,
    latest_entry_key: `e${row.entries.at(-1)!.sequence}`,
    settled: row.ending_sequence !== null || (!!options.stopped && row.turn_key !== null),
  };
  // Full draws a run of more than one call closed, as one line that says what it did.
  if (options.lens === 'full' && row.entry_count > 1) {
    const counts = read_call_summary(sql, conversation_id, row, options);
    group.call_summary = { kinds: counts.kinds, failed_count: counts.failedCount };
  }
  return group;
}

function read_call_summary(
  sql: ReadSql,
  conversation_id: string,
  group: GroupRecord,
  options: { stopped?: boolean; backend_key: BackendInstanceId },
  omit_last = false,
) {
  const calls: ToolRunSample[] = [];
  for (const [index, row] of group.entries.entries()) {
    if (row.skipped_calls && index) {
      // Only a failed command needs its output. Count identical inputs together
      // and leave classification and the order of the glyphs to the shared rule.
      const samples = sql.all<{
        sequence: number;
        title: string | null;
        tool_kind: string;
        input_object: number;
        result_sequence: number | null;
        outcome: string | null;
        total: number;
      }>(
        `
        SELECT min(sequence) AS sequence, CASE WHEN input_object THEN title END AS title,
          tool_kind,input_object,result_sequence,outcome,count(*) AS total
        FROM conversation_fact_items WHERE conversation_id=? AND sequence>? AND sequence<?
        GROUP BY tool_kind,input_object,CASE WHEN input_object THEN title END,
          CASE WHEN outcome='failed' THEN sequence END ORDER BY min(sequence)`,
        [conversation_id, group.entries[index - 1].sequence, row.sequence],
      );
      for (const sample of samples) {
        if (sample.outcome === 'failed') {
          const failed = {
            ...row,
            sequence: sample.sequence,
            tool_status: 'failed' as const,
            payload: _payload(sql, conversation_id, sample.sequence),
            settlement_sequence: sample.result_sequence,
          };
          add(failed);
        } else
          calls.push({
            title: sample.title ?? sample.tool_kind,
            toolKind: sample.tool_kind,
            startedDetail: null,
            detail: null,
            cappedDetailSequence: null,
            status: 'completed',
            inputObject: !!sample.input_object,
            count: sample.total,
          });
      }
    }
    if (!omit_last || index < group.entries.length - 1) add(row);
  }
  function add(row: RowRecord) {
    // Successful calls need no output to classify the run. Failures need
    // the detail to distinguish an empty search from a fault.
    if (row.payload.kind === 'tool_call_started' && row.tool_status === 'completed') {
      calls.push({
        title: row.payload.title,
        toolKind: row.payload.tool_kind,
        detail: null,
        startedDetail: row.payload.detail,
        cappedDetailSequence: null,
        status: 'completed',
      });
      return;
    }
    const value = _body(sql, conversation_id, row, options);
    if (value.kind === 'tool_call') {
      calls.push({
        title: value.title,
        toolKind: value.tool_kind,
        detail: value.detail,
        startedDetail: value.started_detail,
        cappedDetailSequence: value.capped_detail_sequence,
        status: value.status,
      });
    }
  }
  return countToolRun(calls, group.prefix);
}

// Keep only the status witnesses, unfinished requests and the tip of a
// tool run. A later result for any other call takes the full query path.
export function open_turn(view: Selection, lens: ConversationViewLens): OpenTurn | undefined {
  const segment = view.newest();
  if (!segment?.turn || segment.turn.ending_sequence || segment.pending_send) return;
  const { first, last, turn } = segment;
  const all = [...segment.rows.values()];
  const tool = all.findLast((row) => row.row_kind === 'tool_call' && row.turn_key === turn.key);
  const last_key = all.findLast((row) => row.row_kind !== 'token_usage')?.work_group_key;
  // The dock can pass its complete turn to the transcript. Only mutate
  // this subscription's copies when the next event extends the turn.
  const current = last_key ? segment.groups.get(last_key) : undefined;
  const group = current ? { ...current, entries: current.entries.slice(-1) } : undefined;
  if (group && current && current.entries.length > 1 && lens === 'full') {
    group.prefix = read_call_summary(
      view.sql,
      view.id,
      current,
      { backend_key: view.backend },
      true,
    );
  }
  const keep = new Set([
    tool,
    all.findLast((row) => row.row_kind === 'prompt' || row.row_kind === 'agent_turn_started'),
    all.findLast((row) => event_has_rest_text(row.payload)),
    all.findLast((row) => row.effect.focus_visible && event_has_rest_text(row.payload)),
    all.findLast((row) => row.effect.team_visible && event_has_rest_text(row.payload)),
    all.findLast((row) => row.row_kind !== 'token_usage'),
  ]);
  const rows = new Map<number, RowRecord>();
  for (const row of all)
    if (
      keep.has(row) ||
      (!row.settlement_sequence &&
        (row.row_kind === 'permission_ask' || row.row_kind === 'user_input'))
    )
      rows.set(row.sequence, row);
  const lastTool = tool ? { ...tool } : undefined;
  if (lastTool) {
    rows.set(lastTool.sequence, lastTool);
    if (group && group.entries[0] === tool) group.entries = [lastTool];
  }
  return { first, last, turn: { ...turn }, rows, tool: lastTool, group };
}

export function render_item(
  view: Selection,
  segment: Segment,
  item: Candidate,
  lens: ConversationViewLens,
  latest: string | null,
  stopped: boolean,
): [ConversationViewItem, number] {
  const options = { lens, stopped, backend_key: view.backend };
  if (item.kind === 'turn') return [read_turn(segment.turn!, lens, latest, options), 0];
  if (item.kind === 'work_group')
    return [read_group(view.sql, view.id, segment.groups.get(item.key)!, options), 0];
  return read_row(view.sql, view.id, item.sequence, options, segment.rows.get(item.sequence)!);
}
export function read_page(
  sql: ReadSql,
  conversation_id: string,
  lens: ConversationViewLens,
  options: {
    scope?: ViewHistoryScope;
    cursor?: ViewPageCursor | null;
    direction?: 'older' | 'newer';
    stopped?: boolean;
  } = {},
  view = new Selection(sql, conversation_id),
): ConversationViewPage {
  const scope = options.scope ?? { kind: 'timeline', key: null };
  const cursor = options.cursor ?? null;
  const stopped = options.stopped ?? false;
  if ((scope.kind === 'timeline') !== (scope.key === null)) {
    throw new Error('History scope key does not match its kind');
  }
  if (
    cursor !== null &&
    (cursor.projection_version !== VIEW_PROJECTION_VERSION ||
      cursor.lens !== lens ||
      cursor.scope.kind !== scope.kind ||
      cursor.scope.key !== scope.key)
  ) {
    throw new Error('History cursor does not match the requested view');
  }
  const descending = (options.direction ?? 'older') === 'older';
  let latest: string | null | undefined;
  const items: ConversationViewItem[] = [];
  let body_bytes = 0,
    more = false;
  for (const [segment, candidate] of view.members(lens, scope, stopped, cursor, descending)) {
    if (items.length === HISTORY_PAGE_ITEMS) {
      more = true;
      break;
    }
    if (candidate.kind === 'turn' && latest === undefined)
      latest = descending && !cursor ? candidate.key : (view.latestTurn(lens)?.key ?? null);
    const [item, count] = render_item(view, segment, candidate, lens, latest ?? null, stopped);
    if (items.length && body_bytes + count > HISTORY_PAGE_BODY_BYTES) {
      more = true;
      break;
    }
    items.push(item);
    body_bytes += count;
  }
  if (descending) {
    items.reverse();
  }
  const position = (item: ConversationViewItem): ViewPageCursor => ({
    projection_version: VIEW_PROJECTION_VERSION,
    lens,
    scope,
    order: item.order,
  });
  const reverse_exists =
    cursor !== null &&
    !view
      .members(
        lens,
        scope,
        stopped,
        items.length ? position(descending ? items.at(-1)! : items[0]) : cursor,
        !descending,
      )
      .next().done;
  let older = items.length && (descending ? more : reverse_exists) ? position(items[0]) : null;
  let newer =
    items.length && (descending ? reverse_exists : more) ? position(items[items.length - 1]) : null;
  if (!items.length && cursor !== null && reverse_exists) {
    if (descending) {
      newer = cursor;
    } else {
      older = cursor;
    }
  }
  return {
    conversation_id,
    protocol_version: VIEW_PROTOCOL_VERSION,
    projection_version: VIEW_PROJECTION_VERSION,
    lens,
    scope,
    items,
    body_bytes,
    older,
    newer,
  };
}

function reference_source(
  reference: ViewBodyReference,
): ['row' | 'detail' | 'plan', string, number] {
  const match = /^(row|detail|plan):([0-9]+)$/.exec(reference.body_id);
  if (match === null) {
    throw new Error('Unsupported body reference');
  }
  return [match[1] as 'row' | 'detail' | 'plan', match[2], Number(match[2])];
}

function references_equal(left: ViewBodyReference, right: ViewBodyReference): boolean {
  return (
    left.body_id === right.body_id &&
    left.version === right.version &&
    left.byte_count === right.byte_count &&
    left.media_type === right.media_type
  );
}

export function read_body_chunk(
  sql: ReadSql,
  conversation_id: string,
  reference: ViewBodyReference,
  offset: number,
  options: { stopped?: boolean } = {},
): ViewBodyChunk {
  const [kind, raw_sequence, sequence] = reference_source(reference);
  let current: ViewBodyReference;
  let encoded: Buffer;
  if (kind === 'plan') {
    const source = _payload(sql, conversation_id, sequence);
    if (source.kind !== 'plan_updated') {
      throw new Error('Source is not a plan');
    }
    encoded = Buffer.from(encode_wire({ entries: source.entries }));
    current = {
      body_id: reference.body_id,
      version: raw_sequence,
      byte_count: encoded.byteLength,
      media_type: 'application/json',
    };
  } else {
    const row = _row_record(sql, conversation_id, sequence);
    const value = _body(sql, conversation_id, row, {
      stopped: options.stopped,
      full_tool_detail: kind === 'detail',
    });
    encoded = Buffer.from(encode_wire(value));
    current = _body_reference(row, encoded, kind === 'detail');
  }
  if (!references_equal(current, reference)) {
    throw new ViewBodyChanged('Body source version changed');
  }
  if (offset < 0 || offset > encoded.byteLength) {
    throw new Error('Body offset is outside the source');
  }
  let end = Math.min(offset + BODY_CHUNK_BYTES, encoded.byteLength);
  while (end < encoded.byteLength && (encoded[end] & 0xc0) === 0x80) {
    end--;
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      encoded.subarray(offset, end),
    );
  } catch (error) {
    throw new Error('Body offset is not a UTF-8 boundary', { cause: error });
  }
  return { reference: current, offset, text, next_offset: end < encoded.byteLength ? end : null };
}

export function body_content(
  sql: ReadSql,
  conversation_id: string,
  reference: ViewBodyReference,
  options: { stopped?: boolean } = {},
): unknown {
  const [kind, , sequence] = reference_source(reference);
  let value: unknown;
  let version: string;
  if (kind === 'plan') {
    const source = _payload(sql, conversation_id, sequence);
    if (source.kind !== 'plan_updated') {
      throw new Error('Source is not a plan');
    }
    value = { entries: source.entries };
    version = String(sequence);
  } else {
    const row = _row_record(sql, conversation_id, sequence);
    version = `${row.changed_sequence}:${row.turn_ending_sequence ?? 0}`;
    if (version !== reference.version) {
      if (
        sql.get('SELECT 1 FROM conversation_events WHERE conversation_id=? AND sequence=?', [
          conversation_id,
          sequence,
        ]) === undefined
      ) {
        raise_if_expired(sql, conversation_id, sequence);
      }
      throw new ViewBodyChanged('Body source version changed');
    }
    value = _body(sql, conversation_id, row, {
      stopped: options.stopped,
      full_tool_detail: kind === 'detail',
    });
  }
  let byte_count = 0;
  for (const chunk of iter_body_content(value)) {
    byte_count += chunk.byteLength;
  }
  if (
    version !== reference.version ||
    reference.media_type !== 'application/json' ||
    byte_count !== reference.byte_count
  ) {
    throw new ViewBodyChanged('Body source version changed');
  }
  return value;
}

export function* iter_body_content(value: unknown): Generator<Buffer> {
  for (const fragment of wire_fragments(value)) {
    let start = 0;
    while (start < fragment.length) {
      let end = Math.min(start + Math.floor(BODY_CHUNK_BYTES / 4), fragment.length);
      if (end < fragment.length && /[\uD800-\uDBFF]/.test(fragment[end - 1])) {
        end--;
      }
      yield Buffer.from(fragment.slice(start, end));
      start = end;
    }
  }
}
