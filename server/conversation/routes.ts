import { read_cancellations } from './cancellations.ts';
import { owner_send_outcome } from '../message_delivery/owner_sends.ts';
import { accepted_unplaced_messages } from '../message_delivery/data/recipient_deliveries.ts';
/** Product conversation HTTP surface, sharing the record and process runtime. */
import { read_machine } from '../machines/data.ts';
import { conversation_machine_waiting_reason } from '../machines/conversation_machine.ts';
import { KNOWN_BACKEND_INSTANCE_IDS } from '../drivers/built_in_manifests.ts';
import type { BackendInstanceId } from '../drivers/core/identity.ts';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { stat } from 'node:fs/promises';
import { PlannerError } from '../core/contracts.ts';
import type { Database } from '../core/database/contracts.ts';
import { sendFile } from '../core/http/static.ts';
import { preview_missing } from '../files/chat_previews.ts';
import { body_fields, Fields, object } from './http/intake.ts';
import {
  answer_attachments,
  keep_answer_attachments,
  type SentAnswerAttachment,
} from './http/user_input.ts';
import { open_event_tail, public_event } from './http/record.ts';
import { pump_frames } from '../live_updates/frames.ts';
import type { ConversationHttpWriteScope } from './http/writes.ts';
import { readable_tool_call_detail } from './tool_detail.ts';
import { MessageFileMissing } from './record/message_files.ts';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { requireOwner, requireOwnerOrChief } from '../core/authority/identity.ts';
import { HttpError } from '../core/http/errors.ts';
import { dictionaryBody, scalarQueries } from '../list_reads/http.ts';
import { conversation_link_lock } from '../runtime/conversation_start.ts';
import {
  ConversationAlreadyStarted,
  ConversationRoleMaterials,
  ConversationStartRequest,
} from './contracts.ts';
import type { ConversationAccess } from './contracts.ts';
import {
  PermissionAskedEventPayload,
  UserInputRequestedEventPayload,
  ToolCallFinishedEventPayload,
  UserInputAnswer,
} from './events.ts';
import {
  conversation_message_content,
  delivery_fate_json,
  named_choice,
  parse_owner_send_body,
} from './http.ts';
import type { OwnerSendBody } from './http.ts';
import {
  names_a_choice,
  selection_change_of,
  whole_pick,
  type SelectionChange,
} from './logic/run_choice.ts';
import { read_next_run_choice } from './record/data/run_choice.ts';
import {
  message_content_json_entries,
  MessageContentEmpty,
  MessageContentNotPieces,
} from './message_content.ts';
import { resolve_conversation_start_request } from './logic/conversation_start_resolution.ts';
import type { SqliteProcessConversationSystem } from './system.ts';
import { history_message_rows, type ConversationViewRuntime } from './views/routes.ts';
import { VideoUploadService } from './video_uploads/service.ts';
import { VideoUploadError } from './video_uploads/contracts.ts';
import { video_send_admission } from './video_send_admission.ts';

interface RecordedConversationHttpRuntime {
  readonly core?: SqliteProcessConversationSystem;
  readonly record: ConversationViewRuntime;
  readonly writes: ConversationHttpWriteScope;
}
export interface ConversationHttpRuntime extends RecordedConversationHttpRuntime {
  readonly core: SqliteProcessConversationSystem;
}
function start_request(raw: unknown): ConversationStartRequest {
  const fields = body_fields(raw);
  const conversation_id = fields.text('conversation_id');
  const model = fields.text('model');
  const backend_key = fields.choice('backend_key', KNOWN_BACKEND_INSTANCE_IDS, true, false);
  const reasoning_effort = fields.text('reasoning_effort', true, false);
  const role_text = fields.text('role_text', true, false);
  const identity: [string, string][] = [];
  const stated_identity = fields.body.identity_environment_variables;
  if (stated_identity != null) {
    if (!object(stated_identity))
      fields.issue(
        'dict_type',
        ['identity_environment_variables'],
        'Input should be a valid dictionary',
        stated_identity,
      );
    else
      for (const [key, value] of Object.entries(stated_identity)) {
        if (typeof value !== 'string')
          fields.issue(
            'string_type',
            ['identity_environment_variables', key],
            'Input should be a valid string',
            value,
          );
        else identity.push([key, value]);
      }
  }
  let workspace_folder = fields.text('workspace_folder', true, false);
  const access = fields.choice('access', ['full'], true, false);
  // The machine that runs this conversation, fixed at its start. Default: the server's own.
  const machine_id = fields.text('machine_id', true, false);
  fields.finish();
  if (identity.length > 0)
    throw new HttpError(422, 'generic conversation starts cannot assign an agent identity');
  if (workspace_folder === '~') workspace_folder = homedir();
  else if (workspace_folder?.startsWith('~/'))
    workspace_folder = join(homedir(), workspace_folder.slice(2));
  const request = new ConversationStartRequest({
    conversation_id: conversation_id!,
    model: model!,
    backend_key: backend_key as BackendInstanceId | null,
    reasoning_effort,
    role_materials:
      role_text === null
        ? null
        : new ConversationRoleMaterials({ role_text, identity_environment_variables: identity }),
    workspace_folder,
    access: access as ConversationAccess | null,
    ...(machine_id === null ? {} : { machine_id }),
  });
  try {
    resolve_conversation_start_request(request);
  } catch (error) {
    if (error instanceof Error) throw new HttpError(422, error.message);
    throw error;
  }
  return request;
}
function require_conversation(runtime: RecordedConversationHttpRuntime, id: string) {
  const record = runtime.record.store.read_conversation(id);
  if (record === null) throw new HttpError(404, `no conversation ${id}`);
  return record;
}
function integer_queries(raw: unknown, names: readonly string[]) {
  const values = scalarQueries(object(raw) ? raw : {});
  const fields = new Fields(values, ['query']);
  const parsed: Record<string, number | null> = {};
  for (const name of names) parsed[name] = fields.integer(name, false);
  fields.finish();
  return parsed;
}
export function mutable_conversation(
  runtime: ConversationHttpRuntime,
  conversation_id: string,
): void {
  const associated = runtime.record.database.read((sql) =>
    sql.get<{ conversation_id: string | null }>(
      'SELECT tickets.conversation_id FROM ticket_conversations JOIN tickets ' +
        'ON tickets.id=ticket_conversations.ticket_id WHERE ticket_conversations.conversation_id=?',
      [conversation_id],
    ),
  );
  if (associated && associated.conversation_id !== conversation_id)
    throw new HttpError(409, "the conversation is not the Ticket's active conversation");
}
export function unassociated_send(runtime: ConversationHttpRuntime, conversation_id: string): void {
  const associated = runtime.record.database.read((sql) =>
    sql.get(
      'SELECT 1 FROM ticket_conversations WHERE conversation_id=? ' +
        'UNION ALL SELECT 1 FROM agents WHERE conversation_id=? LIMIT 1',
      [conversation_id, conversation_id],
    ),
  );
  const record = runtime.record.store.read_conversation(conversation_id);
  const actor = new Map(record?.identity_environment_variables ?? []).get('PLAN_ACTOR');
  if (associated || (actor !== undefined && ['worker', 'chief', 'manager'].includes(actor)))
    throw new HttpError(409, 'employee conversations accept messages only through Send Message');
}
async function state_json(
  runtime: RecordedConversationHttpRuntime,
  conversation_id: string,
): Promise<Record<string, unknown>> {
  const record = runtime.record.store.read_conversation(conversation_id);
  if (record === null) throw new HttpError(404, `no conversation ${conversation_id}`);
  const is_running = (await runtime.core?.is_running(conversation_id)) ?? false;
  const held_prompts = (await runtime.core?.held_prompts(conversation_id)) ?? [];
  const permissions = await runtime.core?.pending_permission_ask_ids(conversation_id);
  const permission_events = permissions?.size
    ? [...runtime.record.store.read_events_after(conversation_id, 0)].reverse()
    : [];
  const permission = permission_events.find(
    (event) =>
      event.payload instanceof PermissionAskedEventPayload &&
      permissions?.has(event.payload.ask_id),
  )?.payload;
  const inputs = await runtime.core?.pending_user_input_request_ids(conversation_id);
  const input_events = inputs?.size
    ? [...runtime.record.store.read_events_after(conversation_id, 0)].reverse()
    : [];
  const input = input_events.find(
    (event) =>
      event.payload instanceof UserInputRequestedEventPayload &&
      inputs?.has(event.payload.request_id),
  )?.payload;
  return {
    conversation_id: record.conversation_id,
    machine_id: runtime.record.database.read(
      (sql) =>
        sql.get<{ machine_id: string }>(
          'SELECT machine_id FROM conversations WHERE conversation_id=?',
          [conversation_id],
        )?.machine_id,
    ),
    backend_key: record.backend_key,
    supports_steer: runtime.core?.supports_active_steering(record.backend_key) ?? false,
    model: record.model,
    reasoning_effort: record.reasoning_effort,
    workspace_folder:
      record.workspace_path_policy === 'executor_default' ? null : record.workspace_folder,
    workspace_path_policy: record.workspace_path_policy,
    access: record.access,
    latest_sequence: record.latest_sequence,
    owner_read_through_sequence: record.owner_read_through_sequence,
    is_running,
    machine_waiting_reason: runtime.record.database.read((sql) =>
      conversation_machine_waiting_reason(sql, conversation_id, Date.now()),
    ),
    pending_messages: runtime.record.database.read((sql) =>
      accepted_unplaced_messages(
        sql,
        conversation_id,
        new Set(held_prompts.flatMap((held) => held.sender_message_id ?? [])),
      ),
    ),
    held_prompts: held_prompts.map((held) => ({
      held_prompt_id: held.held_prompt_id,
      requested_mode: held.requested_mode,
      ...message_content_json_entries(held.content),
      sender_label: held.sender_label,
      sender_message_id: held.sender_message_id,
      sent_at_unix_milliseconds: held.sent_at_unix_milliseconds,
      sender: held.sender,
      recipient: held.recipient,
      queue_reason: held.queue_reason,
      delivery_uncertain: held.delivery_uncertain,
    })),
    pending_permission_ask:
      permission instanceof PermissionAskedEventPayload
        ? {
            ask_id: permission.ask_id,
            title: permission.title,
            detail: permission.detail,
            options: permission.options.map((option) => ({
              option_id: option.option_id,
              label: option.label,
              option_kind: option.option_kind,
            })),
          }
        : null,
    pending_user_input:
      input instanceof UserInputRequestedEventPayload
        ? {
            request_id: input.request_id,
            questions: input.questions.map((question) => ({
              question_id: question.question_id,
              header: question.header,
              question: question.question,
              options: question.options.map((option) => ({
                label: option.label,
                description: option.description,
              })),
              multi_select: question.multi_select,
              allow_other: question.allow_other,
            })),
          }
        : null,
  };
}
function direct_send_body(body: unknown, reply: FastifyReply) {
  const fields = body_fields(body);
  body = fields.body;
  if (!dictionaryBody(body, reply)) return null;
  // Direct SendBody carries model_change/reasoning_effort_change, unlike owner-send configuration.
  const adapted: Record<string, unknown> = {};
  for (const field of [
    'content',
    'sender_label',
    'mode',
    'sender_message_id',
    'sent_at_unix_milliseconds',
  ]) {
    if (field in body) adapted[field] = body[field];
  }
  if ('model_change' in body) adapted.model = body.model_change;
  if ('reasoning_effort_change' in body) adapted.reasoning_effort = body.reasoning_effort_change;
  return parse_owner_send_body(adapted, reply, {
    original_body: body,
    model: 'model_change',
    reasoning_effort: 'reasoning_effort_change',
  });
}
/** The change a direct send names, against what the conversation runs. */
function direct_selection_change(
  database: Database,
  conversation_id: string,
  body: OwnerSendBody,
): SelectionChange | null {
  const named = named_choice(body);
  if (!names_a_choice(named)) return null;
  const running = database.read((sql) => read_next_run_choice(sql, conversation_id));
  if (running === null)
    throw new PlannerError('validation', 'this conversation has no recorded model to change');
  return selection_change_of(whole_pick(named, running, { backend_fixed: true }));
}
function send_error(error: unknown): never {
  if (
    error instanceof MessageContentEmpty ||
    error instanceof MessageContentNotPieces ||
    (error instanceof Error &&
      error.message === 'sender_message_id already names a different message')
  )
    throw new HttpError(422, error.message);
  throw error;
}
/** An answer's operation ID is optional. Without one, the answer has no receipt. */
function answer_operation_id(fields: Fields): string | null {
  const value = fields.text('operation_id', false, false);
  if (value === '') {
    fields.issue(
      'string_too_short',
      ['operation_id'],
      'String should have at least 1 character',
      value,
    );
    return null;
  }
  return value;
}
/**
 * A repeat of an answer that already has a receipt gets its saved fate from any conversation, so a
 * retry still works after the Ticket moved on. Any other answer needs the active conversation.
 */
function answerable_conversation(
  runtime: ConversationHttpRuntime,
  conversation_id: string,
  operation_id: string | null,
): void {
  if (operation_id !== null && runtime.core.answer_receipt(conversation_id, operation_id) !== null)
    return;
  mutable_conversation(runtime, conversation_id);
}
async function answer_error<T>(answer: () => Promise<T>): Promise<T> {
  try {
    return await answer();
  } catch (error) {
    if (error instanceof VideoUploadError) throw new HttpError(error.status_code, error.message);
    if (error instanceof Error && error.message === 'operation_id already names a different answer')
      throw new HttpError(422, error.message);
    throw error;
  }
}
export function createRecordedConversationRoutes(
  runtime: RecordedConversationHttpRuntime,
): FastifyPluginAsync<AreaServices> {
  return async (app, services) => {
    app.get<{ Params: { conversation_id: string } }>(
      '/conversations/:conversation_id',
      async (request) => state_json(runtime, request.params.conversation_id),
    );
    app.get<{ Params: { conversation_id: string } }>(
      '/conversations/:conversation_id/cancellations',
      (request) => {
        requireOwnerOrChief(services.identity(request));
        const { conversation_id } = request.params;
        require_conversation(runtime, conversation_id);
        const { limit, offset } = integer_queries(request.query, ['limit', 'offset']);
        if ((limit ?? 50) < 1 || (limit ?? 50) > 100 || (offset ?? 0) < 0)
          throw new HttpError(422, 'Use a limit from 1 to 100 and a nonnegative offset');
        return {
          cancellations: runtime.record.database.read((sql) =>
            read_cancellations(sql, conversation_id, limit ?? 50, offset ?? 0),
          ),
        };
      },
    );
    app.post<{ Params: { conversation_id: string } }>(
      '/conversations/:conversation_id/owner-read',
      async (request) => {
        const fields = body_fields(request.body);
        const through = fields.integer('through_sequence');
        fields.finish();
        requireOwner(services.identity(request));
        if (through! < 0) throw new HttpError(422, 'through_sequence must be non-negative');
        const record = await runtime.writes.run(() =>
          runtime.record.store.advance_owner_read_through_sequence(
            request.params.conversation_id,
            through!,
          ),
        );
        if (record === null)
          throw new HttpError(404, `no conversation ${request.params.conversation_id}`);
        return { owner_read_through_sequence: record.owner_read_through_sequence };
      },
    );
  };
}
export function createConversationRoutes(
  runtime: ConversationHttpRuntime,
): FastifyPluginAsync<AreaServices> {
  return async (app, services) => {
    await createRecordedConversationRoutes(runtime)(app, services);
    services.live_subscriptions?.register('conversation_events', (request, sink) => {
      if (request.conversation_id === null) throw new HttpError(422, 'conversation_id is required');
      const { after } = integer_queries(request.params, ['after']);
      const record = require_conversation(runtime, request.conversation_id);
      const tail = open_event_tail(
        runtime.record,
        request.conversation_id,
        record.backend_key,
        after ?? 0,
      );
      return pump_frames(tail.frames, tail.close, sink);
    });
    app.get<{
      Params: { message_id: string };
      Querystring: { owner_kind?: string; owner_id?: string };
    }>('/owner-sends/:message_id', async (request) => {
      requireOwner(services.identity(request));
      const { owner_kind, owner_id } = request.query;
      const { message_id } = request.params;
      if (
        (owner_kind !== 'chief' && owner_kind !== 'manager' && owner_kind !== 'ticket') ||
        typeof owner_id !== 'string' ||
        owner_id.length === 0 ||
        (owner_kind === 'chief' && owner_id !== 'chief') ||
        message_id.length === 0
      )
        throw new HttpError(422, 'Invalid owner send address');
      return {
        outcome: owner_send_outcome(
          runtime.record.database,
          { kind: owner_kind, id: owner_id },
          message_id,
        ),
      };
    });
    app.post('/conversations', async (request, reply) => {
      const start = start_request(request.body);
      runtime.record.database.read((sql) => read_machine(sql, start.machine_id));
      try {
        await runtime.core.start_conversation(start);
      } catch (error) {
        if (error instanceof ConversationAlreadyStarted)
          throw new HttpError(409, `conversation ${start.conversation_id} already exists`);
        throw error;
      }
      reply.code(201);
      return state_json(runtime, start.conversation_id);
    });
    app.get<{ Params: { conversation_id: string } }>(
      '/conversations/:conversation_id/composer-catalog',
      async (request) => ({
        composer_catalog: require_conversation(
          runtime,
          request.params.conversation_id,
        ).composer_catalog.map((entry) => ({
          kind: entry.kind,
          display_text: entry.display_text,
          insertion_text: entry.insertion_text,
          description: entry.description,
          argument_hint: entry.argument_hint,
        })),
      }),
    );
    app.get<{ Params: { conversation_id: string } }>(
      '/conversations/:conversation_id/events',
      async (request) => {
        const { after, before, limit, message_rows } = integer_queries(request.query, [
          'message_rows',
          'after',
          'before',
          'limit',
        ]);
        if (limit !== null && (limit < 1 || limit > 100))
          throw new PlannerError('validation', 'limit must be between 1 and 100', { limit });
        if (before !== null && limit === null)
          throw new PlannerError('validation', 'before needs a limit: it reads backwards', {
            before,
          });
        if (before !== null && after !== null)
          throw new PlannerError('validation', 'a page reads one direction: after, or before', {
            after,
            before,
          });
        const id = request.params.conversation_id;
        const record = require_conversation(runtime, id);
        let events;
        let has_more;
        if (after === null && limit !== null) {
          events = runtime.record.store.read_latest_events(id, {
            before_sequence: before,
            limit: limit + 1,
          });
          has_more = events.length > limit;
          events = events.slice(-limit);
        } else {
          events = runtime.record.store.read_events_after(id, after || 0);
          has_more = limit !== null && events.length > limit;
          if (limit !== null) events = events.slice(0, limit);
        }
        return {
          events: events.map((event) => public_event(event, record.backend_key)),
          ...(message_rows === 1
            ? { message_rows: history_message_rows(runtime.record, id, events) }
            : {}),
          has_more,
          diagnostics_expired: runtime.record.store.diagnostics_expired(id),
        };
      },
    );
    app.get<{ Params: { conversation_id: string; sequence: string } }>(
      '/conversations/:conversation_id/events/:sequence/detail',
      async (request) => {
        const fields = new Fields({ sequence: request.params.sequence }, ['path']);
        const sequence = fields.integer('sequence');
        fields.finish();
        const id = request.params.conversation_id;
        const record = require_conversation(runtime, id);
        const event = runtime.record.store.read_event(id, sequence!);
        if (event === null && runtime.record.store.sequence_expired(id, sequence!))
          throw new PlannerError('diagnostic_expired', 'This diagnostic detail expired.');
        if (!(event?.payload instanceof ToolCallFinishedEventPayload))
          throw new HttpError(404, `conversation ${id} has no finished tool call at ${sequence}`);
        return {
          detail: readable_tool_call_detail(event.payload.detail, {
            backend_key: record.backend_key,
          }),
        };
      },
    );
    for (const preview of [false, true]) {
      app.route<{ Params: { conversation_id: string; stored_file_id: string } }>({
        method: ['GET', 'HEAD'],
        url: `/conversations/:conversation_id/files/:stored_file_id${preview ? '/chat-preview' : ''}`,
        async handler(request, reply) {
          const { conversation_id, stored_file_id } = request.params;
          require_conversation(runtime, conversation_id);
          const files = runtime.core.options.message_files;
          const key = `conversation/${conversation_id}/${stored_file_id}`;
          let path;
          try {
            path = files.path_of(conversation_id, stored_file_id);
            await stat(path);
          } catch (error) {
            if (preview && services.chatPreviews) return services.chatPreviews.missing(key, reply);
            if (error instanceof MessageFileMissing || (error instanceof Error && 'code' in error))
              throw new HttpError(404, 'no such file');
            throw error;
          }
          let media_type =
            (await files.media_type_of(conversation_id, stored_file_id)) ??
            'application/octet-stream';
          if (preview) {
            if (!services.chatPreviews) return preview_missing(reply);
            return services.chatPreviews.send(request, reply, key, path, media_type);
          }
          if (media_type.startsWith('text/') && !media_type.toLowerCase().includes('charset='))
            media_type += '; charset=utf-8';
          reply.header('x-content-type-options', 'nosniff');
          return sendFile(request, reply, path, {
            mime: media_type,
            cache: 'private, max-age=31536000, immutable',
          });
        },
      });
    }
    app.post<{ Params: { conversation_id: string } }>(
      '/conversations/:conversation_id/send',
      async (request, reply) => {
        const body = direct_send_body(request.body, reply);
        if (body === null) return;
        const id = request.params.conversation_id;
        return conversation_link_lock(`conversation:${id}`).run(async () => {
          mutable_conversation(runtime, id);
          unassociated_send(runtime, id);
          const admission = video_send_admission(
            services.database,
            services.config.db_path,
            runtime.core.options.message_files,
            body.content,
            body.sender_message_id,
            { kind: 'conversation', id, expected_conversation_id: id },
            { kind: 'owner', id: 'owner' },
            services.identity(request).principal,
          );
          try {
            await admission?.preflight(id);
            const content = admission
              ? await admission.content(id)
              : await conversation_message_content(
                  runtime.core.options.message_files,
                  id,
                  body.content,
                  { sender_message_id: body.sender_message_id },
                );
            const fate = await runtime.core.send(id, content, {
              sender_label: body.sender_label,
              sender: services.identity(request).principal,
              mode: body.mode,
              selection_change: direct_selection_change(services.database, id, body),
              sender_message_id: body.sender_message_id,
              sent_at_unix_milliseconds: body.sent_at_unix_milliseconds,
            });
            admission?.finish(fate);
            return delivery_fate_json(fate);
          } catch (error) {
            admission?.abort_before_dispatch();
            send_error(error);
          }
        });
      },
    );
    app.post<{ Params: { conversation_id: string } }>(
      '/conversations/:conversation_id/interrupt',
      async (request, reply) => {
        mutable_conversation(runtime, request.params.conversation_id);
        await runtime.core.interrupt(request.params.conversation_id, {
          reason: 'explicit_interrupt',
          principal: services.identity(request).principal,
        });
        return reply.code(204).send();
      },
    );
    app.post<{ Params: { conversation_id: string } }>(
      '/conversations/:conversation_id/kill',
      async (request, reply) => {
        mutable_conversation(runtime, request.params.conversation_id);
        await runtime.core.kill(request.params.conversation_id, {
          reason: 'explicit_kill',
          principal: services.identity(request).principal,
        });
        return reply.code(204).send();
      },
    );
    app.delete<{
      Params: { conversation_id: string; held_prompt_id: string };
      Querystring: { for?: string };
    }>('/conversations/:conversation_id/held-prompts/:held_prompt_id', async (request) => {
      const { conversation_id, held_prompt_id } = request.params;
      mutable_conversation(runtime, conversation_id);
      // ?for=edit: the person took the message back into the composer to edit it.
      return {
        discarded: await runtime.core.discard_held_prompt(
          conversation_id,
          held_prompt_id,
          request.query.for === 'edit',
        ),
      };
    });
    app.post<{ Params: { conversation_id: string; held_prompt_id: string } }>(
      '/conversations/:conversation_id/held-prompts/:held_prompt_id/promote',
      async (request) => {
        const fields = body_fields(request.body);
        const mode = fields.choice('mode', ['send_now', 'steer']);
        fields.finish();
        const { conversation_id, held_prompt_id } = request.params;
        mutable_conversation(runtime, conversation_id);
        const fate = await runtime.core.promote_held_prompt(
          conversation_id,
          held_prompt_id,
          mode as 'send_now' | 'steer',
          { reason: 'held_prompt_promotion', principal: services.identity(request).principal },
        );
        return fate === null
          ? { promoted: false }
          : { promoted: true, ...delivery_fate_json(fate) };
      },
    );
    app.post<{ Params: { conversation_id: string } }>(
      '/conversations/:conversation_id/permission-answers',
      async (request) => {
        const fields = body_fields(request.body);
        const ask_id = fields.text('ask_id');
        const option_id = fields.text('option_id');
        const operation_id = answer_operation_id(fields);
        fields.extras(['ask_id', 'option_id', 'operation_id']);
        fields.finish();
        requireOwner(services.identity(request));
        answerable_conversation(runtime, request.params.conversation_id, operation_id);
        return {
          fate: await answer_error(() =>
            runtime.core.answer_permission_ask(
              request.params.conversation_id,
              ask_id!,
              option_id!,
              operation_id,
            ),
          ),
        };
      },
    );
    app.post<{ Params: { conversation_id: string } }>(
      '/conversations/:conversation_id/user-input-answers',
      async (request) => {
        const fields = body_fields(request.body);
        const request_id = fields.text('request_id');
        const answers: UserInputAnswer[] = [];
        const uploads = new Map<string, SentAnswerAttachment[]>();
        const supplied = fields.body.answers;
        if (!('answers' in fields.body))
          fields.issue('missing', ['answers'], 'Field required', fields.body);
        else if (!object(supplied))
          fields.issue('dict_type', ['answers'], 'Input should be a valid dictionary', supplied);
        else
          for (const [question_id, value] of Object.entries(supplied)) {
            const nested = new Fields(value, ['body', 'answers', question_id]);
            if (object(value)) {
              if (value.attachments !== undefined)
                uploads.set(question_id, answer_attachments(value.attachments, question_id));
              const choices = value.answers;
              if (!('answers' in value))
                nested.issue('missing', ['answers'], 'Field required', value);
              else if (!Array.isArray(choices))
                nested.issue('list_type', ['answers'], 'Input should be a valid list', choices);
              else {
                choices.forEach((choice, index) => {
                  if (typeof choice !== 'string')
                    nested.issue(
                      'string_type',
                      ['answers', index],
                      'Input should be a valid string',
                      choice,
                    );
                });
                if (nested.issues.length === 0)
                  answers.push(new UserInputAnswer({ question_id, answers: choices as string[] }));
              }
            }
            fields.issues.push(...nested.issues);
          }
        const operation_id = answer_operation_id(fields);
        fields.extras(['request_id', 'answers', 'operation_id']);
        fields.finish();
        requireOwner(services.identity(request));
        answerable_conversation(runtime, request.params.conversation_id, operation_id);
        const attached = await answer_error(() =>
          keep_answer_attachments(
            runtime.core.options.message_files,
            request.params.conversation_id,
            request_id!,
            operation_id,
            answers,
            uploads,
            new VideoUploadService(services.database, services.config.db_path),
          ),
        );
        try {
          const fate = await answer_error(() =>
            runtime.core.answer_user_input(
              request.params.conversation_id,
              request_id!,
              attached.answers,
              operation_id,
            ),
          );
          attached.finish(fate === 'refused' ? 'refused' : 'accepted');
          return { fate };
        } catch (error) {
          attached.finish('uncertain');
          throw error;
        }
      },
    );
    app.get<{ Params: { conversation_id: string; operation_id: string } }>(
      '/conversations/:conversation_id/answer-receipts/:operation_id',
      async (request) => {
        requireOwner(services.identity(request));
        require_conversation(runtime, request.params.conversation_id);
        const fate = runtime.core.answer_receipt(
          request.params.conversation_id,
          request.params.operation_id,
        );
        return {
          receipt: fate === null ? null : { operation_id: request.params.operation_id, fate },
        };
      },
    );
  };
}
