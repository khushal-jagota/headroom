/** Compact facts for the resting composer, independent from transcript residency. */
import type { ReadSql } from '../../core/database/contracts.ts';
import { message_content_text } from '../message_content.ts';
import { STATUS_INLINE_BODY_BYTES } from './configuration.ts';
import type {
  ConversationViewLens,
  ConversationViewStatus,
  ViewBackgroundTask,
  ViewBodyChunk,
  ViewBodyReference,
  ViewLiveOutput,
  ViewPlanProgress,
  ViewRequestIdentity,
  ViewRestEvent,
  ViewRestTool,
} from './contracts.ts';
import { diagnostics_expired } from './omissions.ts';
import { Selection } from './data/selection.ts';
import { shown_in, turn_drawn_in, type RowRecord, type Segment } from './logic/layout.ts';
import { excerpt, owner_message_preview, event_has_rest_text } from './logic/rest.ts';
import { conversation_activity } from '../activity.ts';
import { _body, _body_reference, _payload, encode_wire, read_turn } from './data/storage.ts';
/** The status reader consumes runtime output through this narrow synchronous seam. */
export interface ViewStatusLiveOutput {
  readonly runtime_epoch: string;
  output(conversation_id: string): ViewLiveOutput | null;
  read_chunk(conversation_id: string, reference: ViewBodyReference, offset: number): ViewBodyChunk;
  status(conversation_id: string): readonly [number, number | null, number];
  latest_tool_id(conversation_id: string): string | null;
  progress(conversation_id: string): ViewBodyReference | null;
}
function rest_event(sql: ReadSql, conversation_id: string, row: RowRecord): ViewRestEvent | null {
  const body = _body(sql, conversation_id, row);
  if (body.kind === 'agent_turn_started') {
    return { kind: body.kind, sender_label: null, excerpt: excerpt(body.reason) };
  }
  if (body.kind === 'prompt' || body.kind === 'agent_message') {
    const source = row.payload;
    if (
      source.kind !== 'prompt' &&
      source.kind !== 'agent_message' &&
      source.kind !== 'message_to_owner'
    ) {
      throw new Error('Message row source does not match its kind');
    }
    const text = excerpt(message_content_text(source.content));
    if (!text) {
      return null;
    }
    return {
      kind: body.kind,
      sender_label: source.kind === 'prompt' ? source.sender_label : null,
      excerpt: text,
    };
  }
  if (body.kind === 'prompt_refused') {
    return {
      kind: 'prompt_refused',
      sender_label: body.sender_label,
      refusal_reason: body.reason,
      refusal_detail_excerpt: excerpt(body.refusal_detail ?? '') || null,
    };
  }
  if (body.kind === 'prompt_uncertain' || body.kind === 'prompt_discarded') {
    return {
      kind: body.kind,
      sender_label: body.sender_label,
      refusal_reason: null,
      refusal_detail_excerpt: null,
    };
  }
  if (body.kind === 'tool_call') {
    const encoded = Buffer.from(encode_wire(body), 'utf8');
    return {
      kind: 'tool_call',
      tool_call_id: body.tool_call_id,
      title: excerpt(body.title),
      tool_kind: body.tool_kind,
      body:
        encoded.byteLength <= STATUS_INLINE_BODY_BYTES
          ? { kind: 'inline', value: body }
          : { kind: 'deferred', reference: _body_reference(row, encoded) },
    };
  }
  if (body.kind === 'turn_ended' && body.ending !== 'completed') {
    return { ...body, error_summary: excerpt(body.error_summary ?? '') || null };
  }
  return null;
}
function request_identity(
  segment: Segment | undefined,
  kind: 'permission' | 'user_input',
  allowed: readonly string[],
): ViewRequestIdentity | null {
  if (!segment || !allowed.length || segment.turn?.ending_sequence) return null;
  let result: ViewRequestIdentity | null = null;
  for (const row of segment.rows.values()) {
    const id = row.effect.lookup_id;
    if (row.effect.lookup_kind === kind && id && allowed.includes(id) && !row.settlement_sequence)
      result = { kind, request_id: id, row_key: `e${row.sequence}`, source_sequence: row.sequence };
  }
  return result;
}
// Follow the task ID back to its own turn. A later prompt can arrive before it ends.
// A finish can settle the start row without a separate display row. Read the recorded
// event only in the range after the last turn ended.
function background_work(
  sql: ReadSql,
  conversation_id: string,
  tasks: ViewBackgroundTask[],
  after: number | undefined,
): ConversationViewStatus['rest']['background_work'] {
  const ids = tasks.map((task) => task.task_id);
  let end: number | null = null;
  if (!ids.length) {
    if (after === undefined) return;
    const last = sql.get<{ task_id: string; created_at: number }>(
      `SELECT json_extract(payload,'$.task_id') AS task_id,created_at
       FROM conversation_events
       WHERE conversation_id=? AND sequence>? AND kind='background_task_ended'
       ORDER BY sequence DESC LIMIT 1`,
      [conversation_id, after],
    );
    if (!last) return;
    ids.push(last.task_id);
    end = last.created_at;
  }
  const start = sql.get<{ sequence: number }>(
    `SELECT sequence FROM conversation_events WHERE conversation_id=? AND kind='background_task_started'
    AND json_extract(payload,'$.task_id') IN (SELECT value FROM json_each(?)) ORDER BY sequence DESC LIMIT 1`,
    [conversation_id, JSON.stringify(ids)],
  );
  if (!start) return;
  const segment = new Selection(sql, conversation_id).at(start.sequence);
  const turn = segment?.turn;
  if (!turn || segment.rows.get(start.sequence)?.turn_key !== turn.key) return;
  return {
    key: turn.key,
    started_at_unix_milliseconds: turn.started_at_milliseconds,
    duration_seconds:
      end === null
        ? null
        : Math.max(0, Math.floor((end * 1000 - turn.started_at_milliseconds) / 1000)),
    hidden_in_focus: !turn_drawn_in(segment, 'focus'),
  };
}

export function read_status(
  sql: ReadSql,
  conversation_id: string,
  lens: ConversationViewLens,
  live: ViewStatusLiveOutput,
  options: {
    running: boolean | null;
    permission_ids?: readonly string[];
    input_ids?: readonly string[];
  },
  view = new Selection(sql, conversation_id),
): ConversationViewStatus {
  const { running, permission_ids = [], input_ids = [] } = options;
  let newest: Segment | undefined,
    head: Segment | undefined,
    full: RowRecord | undefined,
    focus: RowRecord | undefined,
    boundary: RowRecord | undefined;
  for (const segment of view.recent(lens)) {
    newest ??= segment;
    if (!head && segment.turn && (lens === 'full' || segment.turn.focus_head)) head = segment;
    for (const row of [...segment.rows.values()].reverse()) {
      if (!boundary && ['prompt', 'agent_turn_started', 'turn_ended'].includes(row.row_kind))
        boundary = row;
      if ((!full || !focus) && event_has_rest_text(row.payload)) {
        full ??= row;
        if (shown_in(row.effect, lens)) focus ??= row;
      }
    }
    // A tool preview can survive because it is the latest event in either
    // lens. Once we pass its turn, an earlier event cannot be that tool.
    if (head && boundary && (lens === 'full' ? full : focus)) break;
  }
  const happened = lens === 'full' ? full : focus;
  const turn_key = newest?.turn && !newest.turn.ending_sequence ? newest.turn.key : null;
  const stopped = running === false && turn_key !== null;
  const latest_turn = head?.turn ? read_turn(head.turn, lens, head.turn.key, { stopped }) : null;
  let latest_happened: ViewRestEvent | null = happened
    ? rest_event(sql, conversation_id, happened)
    : null;
  if (stopped) {
    latest_happened = { kind: 'turn_stopped' };
  }
  const output = lens === 'full' ? live.output(conversation_id) : null;
  if (output !== null && output.byte_count > 0 && !stopped) {
    const chunk = live.read_chunk(conversation_id, output.reference, 0);
    latest_happened = {
      kind: 'streaming_agent_message',
      sender_label: null,
      excerpt: excerpt(chunk.text),
    };
  }
  let latest_tool: ViewRestTool | null = null;
  if (head?.turn) {
    const tool = [...head.rows.values()].findLast(
      (r) => r.turn_key === head.turn?.key && r.row_kind === 'tool_call',
    );
    if (tool && (tool === full || tool === focus || tool.turn_key === turn_key)) {
      const found = rest_event(sql, conversation_id, tool);
      latest_tool = found?.kind === 'tool_call' ? found : null;
    }
  }
  const permission = request_identity(newest, 'permission', permission_ids);
  const user_input = request_identity(newest, 'user_input', input_ids);
  const ask = permission ? newest?.rows.get(permission.source_sequence)?.payload : null;
  const permission_title =
    ask?.kind === 'permission_asked' ? excerpt(ask.title) || excerpt(ask.detail ?? '') : null;
  let plan_reference: ViewBodyReference | null = null;
  let progress: ViewPlanProgress = {
    total_count: 0,
    completed_count: 0,
    current_position: null,
    current_text_excerpt: null,
    has_unfinished_entry: false,
  };
  const plan = sql.get<{ sequence: number }>(
    "SELECT sequence FROM conversation_events WHERE conversation_id=? AND kind='plan_updated' ORDER BY sequence DESC LIMIT 1",
    [conversation_id],
  );
  if (plan) {
    const source = _payload(sql, conversation_id, plan.sequence);
    if (source.kind === 'plan_updated') {
      const { entries } = source;
      const current = entries.findIndex((e) => e.status === 'in_progress');
      progress = {
        total_count: entries.length,
        completed_count: entries.filter((e) => e.status === 'completed').length,
        current_position: current < 0 ? null : current + 1,
        current_text_excerpt: current < 0 ? null : excerpt(entries[current].text),
        has_unfinished_entry: entries.some((e) => e.status !== 'completed'),
      };
      plan_reference = {
        body_id: `plan:${plan.sequence}`,
        version: String(plan.sequence),
        byte_count: Buffer.byteLength(encode_wire({ entries })),
        media_type: 'application/json',
      };
    }
  }
  const owner_message = sql.get<{ sequence: number }>(
    "SELECT sequence FROM conversation_events WHERE conversation_id=? AND kind='message_to_owner' AND json_extract(payload,'$.recipient.kind')='owner' ORDER BY sequence DESC LIMIT 1",
    [conversation_id],
  );
  const message = owner_message ? _payload(sql, conversation_id, owner_message.sequence) : null;
  const failed = boundary?.payload.kind === 'turn_ended' && boundary.payload.ending === 'failed';
  const background_tasks = sql.all<ViewBackgroundTask>(
    'SELECT task_id,task_description FROM conversation_background_tasks WHERE conversation_id=? ORDER BY rowid',
    [conversation_id],
  );
  const work =
    running === false
      ? background_work(
          sql,
          conversation_id,
          background_tasks,
          boundary?.row_kind === 'turn_ended' && boundary.sequence < view.latest
            ? boundary.sequence
            : undefined,
        )
      : undefined;
  const [revision, activity_at, waiting_messages_revision] = live.status(conversation_id);
  return {
    runtime_epoch: live.runtime_epoch,
    revision,
    activity_at_unix_milliseconds: activity_at,
    waiting_messages_revision,
    rest: {
      latest_happened,
      latest_turn,
      ...(work && { background_work: work }),
      latest_tool,
      permission_title_excerpt: permission_title,
      latest_owner_message_sequence: owner_message?.sequence ?? 0,
      latest_owner_message_preview:
        message?.kind === 'message_to_owner'
          ? owner_message_preview(message_content_text(message.content))
          : null,
      last_boundary_failed: failed,
      plan_progress: progress,
    },
    authority: running === null ? 'unknown' : 'current',
    // Null when home has no live authority for this conversation.
    activity:
      running === null
        ? null
        : conversation_activity({
            turn_running: running,
            open_ask: permission !== null || user_input !== null,
            turn_starting:
              sql.get(
                "SELECT 1 FROM conversation_lifecycle_facts WHERE conversation_id=? AND kind='turn' AND status='intent' LIMIT 1",
                [conversation_id],
              ) !== undefined,
            live_background_task: background_tasks.length > 0,
            last_turn_failed: failed,
          }),
    diagnostics_expired: diagnostics_expired(sql, conversation_id),
    turn_key,
    turn_running: running,
    stopped_without_ending: stopped,
    background_tasks,
    pending_permission: permission,
    pending_user_input: user_input,
    plan: plan_reference,
    live_output: output,
    // Both lenses can hold an opened running tool call, so both hear its progress.
    live_tool_key: live.latest_tool_id(conversation_id),
    live_tool_progress: live.progress(conversation_id),
  };
}
