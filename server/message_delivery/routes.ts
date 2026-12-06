/** General send and owner recap intake; the service owns dispatch. */
import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import type { Principal } from '../core/contracts.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import { conversation_machine_waiting_reason } from '../machines/conversation_machine.ts';
import { PlannerError } from '../core/contracts.ts';
import { dictionaryBody } from '../list_reads/http.ts';
import { conversation_message_content, delivery_fate_json } from '../conversation/http.ts';
import type { SentPiece } from '../conversation/http.ts';
import { ConversationMessageFiles } from '../conversation/record/message_files.ts';
import type { PromptDeliveryMode } from '../conversation/contracts.ts';
import { MessageAcceptedForDelivery, MessageRecordedToOwner } from './contracts.ts';
import type { MessageDeliveryResult } from './contracts.ts';
import { send_message, type SendMessageOptions } from './service.ts';
import { answer_at_acceptance } from './acceptance.ts';
import {
  principal,
  receive_message_attachment,
  scoped_message_attachments,
} from './message_attachments.ts';
import { MESSAGE_ATTACHMENT_PATH } from './attachment_transport.ts';
import { Readable } from 'node:stream';
import { request_recap } from './recap_request.ts';

export { principal } from './message_attachments.ts';
export function result_json(result: MessageDeliveryResult): Record<string, unknown> {
  return {
    target: result.recipient,
    conversation_id: result.conversation_id,
    ...(result.fate instanceof MessageRecordedToOwner
      ? { fate: 'recorded' }
      : result.fate instanceof MessageAcceptedForDelivery
        ? { fate: 'accepted' }
        : delivery_fate_json(result.fate)),
  };
}
export function message_text(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim())
    throw new PlannerError('validation', 'message must not be empty');
  return raw;
}
export function message_delivery_mode(...values: [] | [unknown]): PromptDeliveryMode {
  const mode = values.length === 0 ? 'steer' : values[0];
  if (typeof mode !== 'string' || !['queue', 'steer', 'send_now'].includes(mode))
    throw new PlannerError('validation', 'mode must be queue, steer, or send_now', { mode });
  return mode as PromptDeliveryMode;
}
/** An accepted message that waits for its machine says so, for example "Waiting for Mac 1". */
export function machine_waiting_fields(
  sql: ReadSql,
  conversation_id: string | null,
): { machine_waiting_reason?: string } {
  const reason =
    conversation_id === null
      ? null
      : conversation_machine_waiting_reason(sql, conversation_id, Date.now());
  return reason === null ? {} : { machine_waiting_reason: reason };
}
/** Files sent with a message: a plain name and base64 bytes each. */
export function message_files(raw: unknown): { file_name: string; data: string }[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new PlannerError('validation', 'files must be a list');
  return raw.map((item) => {
    if (
      item === null ||
      typeof item !== 'object' ||
      typeof (item as Record<string, unknown>).file_name !== 'string' ||
      typeof (item as Record<string, unknown>).data !== 'string'
    )
      throw new PlannerError('validation', 'each file needs a file_name and base64 data');
    const { file_name, data } = item as { file_name: string; data: string };
    return { file_name, data };
  });
}
export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  if (services.uploads !== undefined) {
    const uploads = services.uploads;
    await app.register(async (scope) => {
      scope.removeAllContentTypeParsers();
      scope.addContentTypeParser('*', (_request, payload, done) => done(null, payload));
      scope.put(MESSAGE_ATTACHMENT_PATH.slice('/api'.length), (request) =>
        receive_message_attachment(
          uploads,
          services.identity(request),
          request.query,
          request.headers['content-length'],
          request.body instanceof Readable ? request.body : request.raw,
        ),
      );
    });
  }
  app.post('/messages/send', async (request, reply) => {
    if (!dictionaryBody(request.body, reply)) return;
    const recipient = principal(request.body.target);
    const message = message_text(request.body.message);
    const mode =
      'mode' in request.body ? message_delivery_mode(request.body.mode) : message_delivery_mode();
    if (!services.conversationSystem) throw new Error('conversation system is unavailable');
    const files = message_files(request.body.files);
    const context = services.identity(request);
    if (files.length && recipient.kind === 'owner')
      throw new PlannerError('validation', 'files cannot be sent to the owner');
    const sent_message_id =
      typeof request.body.message_id === 'string' ? request.body.message_id : null;
    const admission = scoped_message_attachments(
      services.database,
      services.config.db_path,
      context,
      recipient,
      message,
      sent_message_id,
      request.body.attachment_upload_ids,
    );
    if (admission !== null && files.length)
      throw new PlannerError('validation', 'Choose one attachment format.');
    // The server keeps each file under the recipient's conversation once that conversation is known.
    const content = (conversation_id: string) =>
      conversation_message_content(
        new ConversationMessageFiles(services.config.db_path),
        conversation_id,
        [
          { piece: 'text', text: message },
          ...files.map((file): SentPiece => ({ piece: 'file', ...file, media_type: '' })),
        ],
        { sender_message_id: sent_message_id },
      );
    const send = (options?: SendMessageOptions) =>
      send_message(
        services.conversationSystem!,
        services.database,
        services.clock,
        context,
        recipient,
        admission?.content.bind(admission) ?? (files.length ? content : message),
        mode as PromptDeliveryMode,
        { ...options, admission },
      );
    if (!('message_id' in request.body)) return result_json(await send());
    const message_id = request.body.message_id;
    if (typeof message_id !== 'string' || !message_id.trim())
      throw new PlannerError('validation', 'message_id must be text');
    // A message to the owner is recorded at once, so its answer is already final.
    if (recipient.kind === 'owner')
      return result_json(await send({ sender_message_id: message_id }));
    // The sender minted the ID. The answer comes at acceptance, before native delivery.
    return answer_at_acceptance(
      (recording_receipt) => send({ sender_message_id: message_id, recording_receipt }),
      {
        submission_id: message_id,
        in_admission: (tx, id) => admission?.pin_message_files(tx, id),
        accepted: (conversation_id): Record<string, unknown> => ({
          target: recipient,
          conversation_id,
          fate: 'accepted',
          message_id,
          ...services.database.read((sql) => machine_waiting_fields(sql, conversation_id)),
        }),
        before_acceptance: result_json,
        failure_label: 'accepted message delivery failed',
      },
    );
  });
  app.post('/recap-requests', async (request, reply) => {
    if (!dictionaryBody(request.body, reply)) return;
    const context = services.identity(request);
    const recipient = principal(request.body.target);
    if (!services.conversationSystem) throw new Error('conversation system is unavailable');
    return result_json(
      await request_recap(
        services.conversationSystem,
        services.database,
        services.clock,
        context,
        recipient,
      ),
    );
  });
};
