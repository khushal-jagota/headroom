/** The six selected-conversation view routes. */
import { is_record as object } from '../../core/records.ts';
import { isDeepStrictEqual } from 'node:util';
import { Readable } from 'node:stream';
import { HttpError } from '../../core/http/errors.ts';
import type { LiveFrame } from '../../live_updates/contracts.ts';
import { pump_frames } from '../../live_updates/frames.ts';
import { readSync } from 'node:fs';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { AreaServices } from '../../core/authority/register.ts';
import { integerQuery, QueryIntegerError } from '../../list_reads/http.ts';
import type { Database, ReadSql } from '../../core/database/contracts.ts';
import type { ConversationRecordStore, StoredConversationEvent } from '../record/contracts.ts';
import type { ConversationLiveTail } from '../live_tail.ts';
import { SUBSCRIBER_BYTE_LIMIT, SUBSCRIBER_CHANGE_LIMIT } from './configuration.ts';
import {
  CONVERSATION_VIEW_LENSES,
  VIEW_PROJECTION_VERSION,
  VIEW_PROTOCOL_VERSION,
} from './contracts.ts';
import type {
  ConversationViewItem,
  ConversationViewLens,
  ConversationViewPage,
  ConversationViewSnapshot,
  ConversationViewStatus,
  HistoryMessageRows,
  ViewBodyReference,
  ViewHistoryScope,
  ViewMessageReceipt,
  ViewMessageReceipts,
  ViewPageCursor,
  ViewRetainedRange,
  ViewRowKind,
  ViewScopeChanges,
  ViewTailChanges,
  ViewTailDelta,
} from './contracts.ts';
import { Selection, message_sequence } from './data/selection.ts';
import { belongs as in_scope, changes_lens, type Segment } from './logic/layout.ts';
import { read_status } from './status.ts';
import {
  ViewBodyChanged,
  body_content,
  render_item,
  open_turn,
  encode_wire,
  iter_body_content,
  read_body_chunk,
  read_page,
} from './data/storage.ts';
export interface ConversationViewRuntime {
  readonly database: Database;
  readonly store: ConversationRecordStore;
  readonly live_tail: ConversationLiveTail;
  readonly sse_heartbeat_ms: number;
  runtime_facts(conversation_id: string): Promise<{
    running: boolean | null;
    permissions: readonly string[];
    inputs: readonly string[];
  }>;
}
class HttpFailure extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
function fail(status: number, detail: string): never {
  throw new HttpFailure(status, detail);
}
function text(value: unknown): value is string {
  return typeof value === 'string';
}
// Route integers permit underscores in the integer part, but not fractional zeros.
function normalized_integer_text(raw: string): string {
  const point = raw.indexOf('.');
  const whole = point < 0 ? raw : raw.slice(0, point);
  const fraction = point < 0 ? '' : raw.slice(point);
  return whole.replace(/(?<=[0-9])_(?=[0-9])/g, '') + fraction;
}
function integer_field(fields: Record<string, unknown>, key: string): boolean {
  const value = fields[key];
  let decoded: unknown = value;
  if (typeof value === 'boolean') {
    decoded = Number(value);
  } else if (typeof value === 'string') {
    const normalized = normalized_integer_text(value).trim();
    if (/^[+-]?[0-9]+(?:\.0+)?$/.test(normalized)) {
      decoded = Number(normalized);
    }
  }
  if (typeof decoded !== 'number' || !Number.isInteger(decoded)) {
    return false;
  }
  fields[key] = decoded;
  return true;
}
function normalized_scope(value: ViewHistoryScope): ViewHistoryScope {
  return { kind: value.kind, key: value.key };
}
function normalized_order(value: { sequence: number; slot: number }) {
  return { sequence: value.sequence, slot: value.slot };
}
function scope(value: unknown): value is ViewHistoryScope {
  return (
    object(value) &&
    typeof value.kind === 'string' &&
    ['timeline', 'turn', 'work_group'].includes(value.kind) &&
    (value.key === null || text(value.key))
  );
}
function order(value: unknown): value is {
  sequence: number;
  slot: number;
} {
  return object(value) && integer_field(value, 'sequence') && integer_field(value, 'slot');
}
function cursor(value: unknown): value is ViewPageCursor {
  return (
    object(value) &&
    integer_field(value, 'projection_version') &&
    CONVERSATION_VIEW_LENSES.includes(value.lens as ConversationViewLens) &&
    scope(value.scope) &&
    order(value.order)
  );
}
function reference(value: unknown): value is ViewBodyReference {
  return (
    object(value) &&
    text(value.body_id) &&
    text(value.version) &&
    integer_field(value, 'byte_count') &&
    text(value.media_type)
  );
}
function retained(value: unknown): value is ViewRetainedRange {
  return object(value) && scope(value.scope) && order(value.first) && order(value.last);
}
function decode<T>(raw: string | undefined, valid: (value: unknown) => value is T): T | null {
  if (raw === undefined) {
    return null;
  }
  try {
    const value: unknown = JSON.parse(raw);
    if (!valid(value)) {
      throw new Error('invalid');
    }
    // TypeAdapter(TypedDict) removes unrecognized keys from accepted cursors.
    if (valid === reference) {
      const decoded = value as ViewBodyReference;
      return {
        body_id: decoded.body_id,
        version: decoded.version,
        byte_count: decoded.byte_count,
        media_type: decoded.media_type,
      } as T;
    }
    if (valid === scope) {
      return normalized_scope(value as ViewHistoryScope) as T;
    }
    if (valid === cursor) {
      const decoded = value as ViewPageCursor;
      return {
        projection_version: decoded.projection_version,
        lens: decoded.lens,
        scope: normalized_scope(decoded.scope),
        order: normalized_order(decoded.order),
      } as T;
    }
    return value;
  } catch {
    return fail(422, 'invalid conversation view cursor');
  }
}
function queries(request: FastifyRequest): Record<string, string> {
  const source = request.query as Record<string, unknown>;
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(source ?? {})) {
    const selected = Array.isArray(value) ? value.at(-1) : value;
    if (typeof selected === 'string') {
      result[key] = selected;
    }
  }
  return result;
}
function bounded(raw: string | undefined, limit: number): string | undefined {
  if (raw !== undefined && Array.from(raw).length > limit) {
    fail(422, 'query value is too long');
  }
  return raw;
}
function lens(query: Record<string, string>): ConversationViewLens {
  const result = query.lens ?? 'focus';
  if (!CONVERSATION_VIEW_LENSES.includes(result as ConversationViewLens)) {
    fail(422, 'invalid lens');
  }
  return result as ConversationViewLens;
}
function transcript(query: Record<string, string>): boolean {
  if (query.transcript === undefined) {
    return true;
  }
  if (['true', '1', 'yes', 'on', 't', 'y'].includes(query.transcript.toLowerCase())) {
    return true;
  }
  if (['false', '0', 'no', 'off', 'f', 'n'].includes(query.transcript.toLowerCase())) {
    return false;
  }
  return fail(422, 'invalid transcript');
}
function number(raw: string | undefined, fallback?: number, nonnegative = false): number {
  if (raw === undefined && fallback !== undefined) {
    return fallback;
  }
  let value: number | undefined;
  try {
    value = integerQuery(raw === undefined ? raw : normalized_integer_text(raw), 'value');
  } catch (error) {
    if (error instanceof QueryIntegerError) {
      return fail(422, 'invalid integer');
    }
    throw error;
  }
  if (value === undefined || (nonnegative && value < 0)) {
    return fail(422, 'invalid integer');
  }
  return value;
}

async function runtime_facts(runtime: ConversationViewRuntime, conversation_id: string) {
  const exists = runtime.database.read(
    (sql) =>
      sql.get('SELECT 1 FROM conversations WHERE conversation_id=?', [conversation_id]) !==
      undefined,
  );
  if (!exists) {
    fail(404, 'conversation is absent');
  }
  return runtime.runtime_facts(conversation_id);
}
export function view_coverage(sql: ReadSql, conversation_id: string): number {
  const row = sql.get<{
    latest_sequence: number;
  }>('SELECT latest_sequence FROM conversations WHERE conversation_id=?', [conversation_id]);
  if (!row) {
    throw new Error('Conversation is absent');
  }
  return row.latest_sequence;
}

function is_message_outcome(kind: ViewRowKind): kind is ViewMessageReceipt['fate'] {
  return ['prompt', 'prompt_refused', 'prompt_uncertain', 'prompt_discarded'].includes(kind);
}

// Full already excludes withdrawn drafts and attempts replaced beyond this event page.
export function history_message_rows(
  runtime: Pick<ConversationViewRuntime, 'database'>,
  conversation_id: string,
  events: readonly Pick<StoredConversationEvent, 'sequence'>[],
): HistoryMessageRows {
  if (!events.length) return {};
  return runtime.database.read((sql) => {
    const view = new Selection(sql, conversation_id);
    const messages: HistoryMessageRows = {};
    const first = events[0].sequence,
      last = events.at(-1)!.sequence;
    for (const segment of view.segments(first, false)) {
      for (const { sequence, row_kind } of segment.rows.values())
        if (
          sequence >= first &&
          sequence <= last &&
          (row_kind === 'agent_message' || is_message_outcome(row_kind))
        )
          messages[sequence] = row_kind;
      if (segment.last >= last) break;
    }
    return messages;
  });
}
function empty_page(conversation_id: string, lens: ConversationViewLens): ConversationViewPage {
  return {
    conversation_id,
    protocol_version: VIEW_PROTOCOL_VERSION,
    projection_version: VIEW_PROJECTION_VERSION,
    lens,
    scope: { kind: 'timeline', key: null },
    items: [],
    older: null,
    newer: null,
    body_bytes: 0,
  };
}
export async function conversation_view_snapshot(
  runtime: ConversationViewRuntime,
  conversation_id: string,
  lens: ConversationViewLens,
  transcript: boolean,
  newest?: Segment,
): Promise<ConversationViewSnapshot> {
  const facts = await runtime_facts(runtime, conversation_id);
  return runtime.database.read((sql) => {
    const view = new Selection(sql, conversation_id, undefined, newest);
    const status = read_status(
      sql,
      conversation_id,
      lens,
      runtime.live_tail.views,
      {
        running: facts.running,
        permission_ids: facts.permissions,
        input_ids: facts.inputs,
      },
      view,
    );
    const page = transcript
      ? read_page(sql, conversation_id, lens, { stopped: status.stopped_without_ending }, view)
      : empty_page(conversation_id, lens);
    return {
      page,
      coverage: { through_sequence: view.latest },
      status,
      supported_lenses: [...CONVERSATION_VIEW_LENSES],
    };
  });
}
export function conversation_view_changes(
  sql: ReadSql,
  conversation_id: string,
  lens: ConversationViewLens,
  after: number,
  ranges: ViewRetainedRange[],
  status: ConversationViewStatus,
  view = new Selection(sql, conversation_id),
): ViewTailChanges | null {
  const coverage = view.latest;
  if (after < 0 || after > coverage) {
    return null;
  }
  let count = 0;
  const upserts: ConversationViewItem[] = [];
  const removed: string[] = [];
  let invalidated: ViewHistoryScope[] = [];
  const scopes: ViewHistoryScope[] = ranges.length
    ? ranges.map((held) => held.scope)
    : [{ kind: 'timeline', key: null }];
  const scope_changes: ViewScopeChanges[] = scopes.map((scope) => ({
    scope,
    item_keys: [],
    removed_keys: [],
  }));
  const equal = (a: ViewHistoryScope, b: ViewHistoryScope) => a.kind === b.kind && a.key === b.key;
  const less = (
    a: {
      sequence: number;
      slot: number;
    },
    b: {
      sequence: number;
      slot: number;
    },
  ) => a.sequence < b.sequence || (a.sequence === b.sequence && a.slot <= b.slot);
  for (const segment of view.affected(after)) {
    for (const changed of segment.candidates) {
      if (
        changed.changed_sequence <= after &&
        !(
          lens === 'full' &&
          changed.kind === 'work_group' &&
          segment.groups.get(changed.key)!.entries.some((e) => e.changed_sequence > after)
        )
      )
        continue;
      if (!changes_lens(changed, lens)) continue;
      if (++count > SUBSCRIBER_CHANGE_LIMIT) return null;
      if (changed.removed) {
        removed.push(changed.key);
        invalidated = ranges.length
          ? ranges.map((held) => held.scope)
          : [{ kind: 'timeline', key: null }];
        continue;
      }
      const matching = ranges.filter(
        (held) =>
          (less(held.first, changed) && less(changed, held.last)) ||
          (held.scope.kind === 'timeline' && changed.sequence >= held.last.sequence),
      );
      const matching_scopes = ranges.length ? matching.map((held) => held.scope) : scopes;
      let admitted = false;
      for (const change of scope_changes) {
        const belongs =
          matching_scopes.some((value) => equal(value, change.scope)) &&
          in_scope(segment, changed, lens, change.scope, status.stopped_without_ending);
        (belongs ? change.item_keys : change.removed_keys).push(changed.key);
        admitted ||= belongs;
      }
      if (!admitted) {
        continue;
      }
      upserts.push(
        render_item(
          view,
          segment,
          changed,
          lens,
          status.rest?.latest_turn?.key ?? null,
          status.stopped_without_ending,
        )[0],
      );
    }
  }
  const result: ViewTailChanges = {
    kind: 'changes',
    conversation_id,
    protocol_version: VIEW_PROTOCOL_VERSION,
    projection_version: VIEW_PROJECTION_VERSION,
    lens,
    from_sequence: after,
    coverage: { through_sequence: coverage },
    upserts,
    scope_changes,
    removed_keys: removed,
    invalidated_scopes: invalidated,
    status,
  };
  return Buffer.byteLength(encode_wire(result)) <= SUBSCRIBER_BYTE_LIMIT ? result : null;
}
function frame(kind: string, value: unknown): LiveFrame {
  return { event: kind, data: encode_wire(value) };
}
/** The frames of one view tail. A null is a quiet keep-alive. */
export async function* conversation_view_frames(
  runtime: ConversationViewRuntime,
  conversation_id: string,
  lens: ConversationViewLens,
  transcript: boolean,
  after: number | null,
  ranges: ViewRetainedRange[],
  control: {
    close?: () => void;
  } = {},
  status_deltas = false,
): AsyncGenerator<LiveFrame | null> {
  let previous: ConversationViewStatus | undefined;
  // One continuation per subscription. Never retain a database reader.
  let prior: ReturnType<typeof open_turn>;
  let newest: Segment | undefined;
  const live = runtime.live_tail.views;
  const turn_key = runtime.database.read((sql) => {
    const dock = live.dock;
    const view = new Selection(
      sql,
      conversation_id,
      undefined,
      dock?.id === conversation_id ? dock.turn : undefined,
    );
    newest = view.newest();
    const turn = newest?.turn;
    live.dock =
      !transcript && newest && turn && !turn.ending_sequence
        ? { id: conversation_id, turn: newest }
        : undefined;
    prior = open_turn(view, lens);
    return turn && !turn.ending_sequence ? turn.key : null;
  });
  const subscription = runtime.live_tail.views.subscribe(conversation_id, lens, {
    transcript,
    turn_key,
  });
  control.close = () => subscription.close();
  try {
    if (after === null) {
      const snapshot = await conversation_view_snapshot(
        runtime,
        conversation_id,
        lens,
        transcript,
        newest,
      );
      newest = undefined;
      after = snapshot.coverage.through_sequence;
      if (status_deltas) previous = snapshot.status;
      yield frame('snapshot', snapshot);
      if (snapshot.page.items.length) {
        ranges = [
          {
            scope: snapshot.page.scope,
            first: snapshot.page.items[0].order,
            last: snapshot.page.items.at(-1)!.order,
          },
        ];
      }
    } else {
      newest = undefined;
      subscription.notify({ durable: false });
    }
    while (true) {
      const keep = await subscription.next_wake(runtime.sse_heartbeat_ms);
      if (keep === null) {
        yield null;
        continue;
      }
      if (!keep) {
        if (subscription.overflow) {
          yield frame('reset', { kind: 'reset', reason: 'overflow' });
        }
        return;
      }
      const facts = await runtime_facts(runtime, conversation_id);
      const current_after: number = after ?? 0;
      const result: ViewTailChanges | null = runtime.database.read(
        (sql): ViewTailChanges | null => {
          const view = new Selection(
            sql,
            conversation_id,
            prior?.last === current_after ? prior : undefined,
          );
          const status = read_status(
            sql,
            conversation_id,
            lens,
            runtime.live_tail.views,
            {
              running: facts.running,
              permission_ids: facts.permissions,
              input_ids: facts.inputs,
            },
            view,
          );
          if (!transcript) {
            prior = open_turn(view, lens);
            return {
              kind: 'changes' as const,
              conversation_id,
              protocol_version: VIEW_PROTOCOL_VERSION,
              projection_version: VIEW_PROJECTION_VERSION,
              lens,
              from_sequence: current_after,
              coverage: { through_sequence: view.latest },
              upserts: [],
              scope_changes: [],
              removed_keys: [],
              invalidated_scopes: [],
              status,
            };
          }
          const changes = conversation_view_changes(
            sql,
            conversation_id,
            lens,
            current_after,
            ranges,
            status,
            view,
          );
          prior = open_turn(view, lens);
          return changes;
        },
      );
      if (result === null) {
        yield frame('reset', { kind: 'reset', reason: 'gap' });
        return;
      }
      after = result.coverage.through_sequence;
      // A resumed subscription has no base, even if its cursor is current. Phones
      // and older clients require a complete status on every frame.
      const base = previous;
      if (base) {
        const { status, ...rows } = result;
        const status_delta = Object.fromEntries(
          Object.entries(status).filter(
            ([key, value]) => !isDeepStrictEqual(value, base[key as keyof ConversationViewStatus]),
          ),
        );
        yield frame('changes', { ...rows, status_delta } satisfies ViewTailDelta);
      } else {
        yield frame('changes', result);
      }
      if (status_deltas) previous = result.status;
    }
  } finally {
    subscription.close();
    control.close = undefined;
  }
}
/**
 * Opens one view tail for the event stream and for the socket. A failure is an
 * `HttpFailure`, which the route answers as an HTTP status.
 */
async function open_view_tail(
  runtime: ConversationViewRuntime,
  conversation_id: string,
  q: Record<string, string>,
) {
  const selected_lens = lens(q),
    selected_transcript = transcript(q);
  await runtime_facts(runtime, conversation_id);
  if (number(q.projection_version, VIEW_PROJECTION_VERSION) !== VIEW_PROJECTION_VERSION) {
    fail(409, 'Refresh required: conversation view version changed');
  }
  const after = q.after === undefined ? null : number(q.after, undefined, true);
  let ranges: ViewRetainedRange[];
  try {
    const value: unknown = JSON.parse(bounded(q.ranges, 8192) ?? '[]');
    if (!Array.isArray(value) || !value.every(retained)) {
      throw new Error();
    }
    ranges = value.map((held) => ({
      scope: normalized_scope(held.scope),
      first: normalized_order(held.first),
      last: normalized_order(held.last),
    }));
  } catch {
    return fail(422, 'invalid retained ranges');
  }
  if (ranges.length > 20) {
    fail(422, 'too many retained ranges');
  }
  runtime.database.read((sql) => view_coverage(sql, conversation_id));
  const control: {
    close?: () => void;
  } = {};
  const frames = conversation_view_frames(
    runtime,
    conversation_id,
    selected_lens,
    selected_transcript,
    after,
    ranges,
    control,
    q.status_deltas === 'true',
  );
  return { frames, close: () => control.close?.() };
}
export function createConversationViewRoutes(
  getRuntime: () => ConversationViewRuntime,
): FastifyPluginAsync<AreaServices> {
  return async (app, services) => {
    const path = '/conversations/:conversation_id/view';
    services.live_subscriptions?.register('conversation_view', async (request, sink) => {
      const runtime = getRuntime();
      const conversation_id = request.conversation_id;
      if (conversation_id === null) throw new HttpError(422, 'conversation_id is required');
      try {
        const tail = await open_view_tail(runtime, conversation_id, request.params);
        return pump_frames(tail.frames, tail.close, sink);
      } catch (error) {
        if (error instanceof HttpFailure) throw new HttpError(error.status, error.message);
        throw error;
      }
    });
    const id = (request: FastifyRequest) =>
      (
        request.params as {
          conversation_id: string;
        }
      ).conversation_id;
    const wrap =
      (handler: (request: FastifyRequest, reply: import('fastify').FastifyReply) => unknown) =>
      async (request: FastifyRequest, reply: import('fastify').FastifyReply) => {
        try {
          return await handler(request, reply);
        } catch (error) {
          if (error instanceof HttpFailure) {
            return reply.code(error.status).send({ detail: error.message });
          }
          throw error;
        }
      };
    app.get(
      path,
      wrap(async (request) => {
        const q = queries(request);
        return conversation_view_snapshot(getRuntime(), id(request), lens(q), transcript(q));
      }),
    );
    app.get(
      path + '/pages',
      wrap(async (request) => {
        const runtime = getRuntime(),
          conversation_id = id(request),
          q = queries(request),
          selected_lens = lens(q);
        const facts = await runtime_facts(runtime, conversation_id);
        const selected_scope = decode(bounded(q.scope, 2048), scope),
          selected_cursor = decode(bounded(q.cursor, 4096), cursor);
        const direction = q.direction ?? 'older';
        if (direction !== 'older' && direction !== 'newer') {
          fail(422, 'invalid direction');
        }
        try {
          return runtime.database.read((sql) =>
            read_page(sql, conversation_id, selected_lens, {
              scope: selected_scope ?? undefined,
              cursor: selected_cursor ?? undefined,
              direction,
              stopped: facts.running === false,
            }),
          );
        } catch (error) {
          if (error instanceof Error && error.constructor === Error) {
            fail(409, error.message);
          }
          throw error;
        }
      }),
    );
    app.get(
      path + '/body',
      wrap(async (request) => {
        const runtime = getRuntime(),
          conversation_id = id(request),
          q = queries(request);
        const facts = await runtime_facts(runtime, conversation_id);
        const ref = decode(bounded(q.reference, 4096), reference);
        if (ref === null) {
          fail(422, 'body reference is required');
        }
        const offset = number(q.offset, 0, true);
        try {
          return ref.body_id.startsWith('live') || ref.body_id.startsWith('progress:')
            ? runtime.live_tail.views.read_chunk(conversation_id, ref, offset)
            : runtime.database.read((sql) =>
                read_body_chunk(sql, conversation_id, ref, offset, {
                  stopped: facts.running === false,
                }),
              );
        } catch (error) {
          if (error instanceof ViewBodyChanged) {
            fail(409, error.message);
          }
          if (error instanceof Error && error.constructor === Error) {
            fail(422, error.message);
          }
          throw error;
        }
      }),
    );
    app.get(
      path + '/receipts',
      wrap(async (request) => {
        const runtime = getRuntime(),
          conversation_id = id(request),
          q = queries(request);
        await runtime_facts(runtime, conversation_id);
        let identities: string[];
        try {
          const value: unknown = JSON.parse(bounded(q.message_ids, 16384) ?? '');
          if (!Array.isArray(value) || !value.every(text)) {
            throw new Error();
          }
          identities = value;
        } catch {
          return fail(422, 'invalid message identities');
        }
        if (
          identities.length > 64 ||
          identities.some((value) => !value || Array.from(value).length > 200)
        ) {
          fail(422, 'too many or invalid message identities');
        }
        return runtime.database.read((sql) => {
          const receipts: ViewMessageReceipt[] = [];
          const view = new Selection(sql, conversation_id);
          for (const identity of new Set(identities)) {
            const sequence = message_sequence(sql, conversation_id, identity);
            const row = sequence === undefined ? undefined : view.at(sequence)?.rows.get(sequence);
            if (row?.effect.focus_visible && is_message_outcome(row.row_kind)) {
              receipts.push({
                sender_message_id: identity,
                source_sequence: row.sequence,
                fate: row.row_kind,
              });
            }
          }
          return {
            conversation_id,
            coverage: { through_sequence: view_coverage(sql, conversation_id) },
            receipts,
          } satisfies ViewMessageReceipts;
        });
      }),
    );
    app.get(
      path + '/body/content',
      wrap(async (request, reply) => {
        const runtime = getRuntime(),
          conversation_id = id(request),
          q = queries(request);
        const facts = await runtime_facts(runtime, conversation_id);
        const ref = decode(bounded(q.reference, 4096), reference);
        if (ref === null) {
          fail(422, 'body reference is required');
        }
        try {
          let chunks: Iterable<Uint8Array>;
          if (ref.body_id.startsWith('live') || ref.body_id.startsWith('progress:')) {
            const source = runtime.live_tail.views.open_content(conversation_id, ref);
            chunks = (function* () {
              try {
                let remaining = ref.byte_count;
                while (remaining) {
                  const chunk = Buffer.alloc(Math.min(65536, remaining));
                  const count = readSync(source.fd, chunk, 0, chunk.length, null);
                  if (!count) {
                    throw new ViewBodyChanged('Live body prefix is incomplete');
                  }
                  remaining -= count;
                  yield chunk.subarray(0, count);
                }
              } finally {
                source.close();
              }
            })();
          } else {
            const body = runtime.database.read((sql) =>
              body_content(sql, conversation_id, ref, { stopped: facts.running === false }),
            );
            chunks = iter_body_content(body);
          }
          reply.type(
            ref.media_type.startsWith('text/')
              ? ref.media_type + '; charset=utf-8'
              : ref.media_type,
          );
          return reply.send(Readable.from(chunks));
        } catch (error) {
          if (error instanceof ViewBodyChanged) {
            fail(409, error.message);
          }
          if (error instanceof Error && error.constructor === Error) {
            fail(422, error.message);
          }
          throw error;
        }
      }),
    );
  };
}
