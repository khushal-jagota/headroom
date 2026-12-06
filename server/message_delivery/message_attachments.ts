/** Streamed CLI files share the conversation store and travel only with their submission. */
import type { Database } from '../core/database/contracts.ts';
import type { Principal, RequestContext } from '../core/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import { admitMessage } from '../core/authority/intake.ts';
import { is_record } from '../core/records.ts';
import { VideoSendAdmission } from '../conversation/video_send_admission.ts';
import {
  VideoUploadError,
  type UploadDestination,
} from '../conversation/video_uploads/contracts.ts';
import type { VideoUploadService } from '../conversation/video_uploads/service.ts';
import { ConversationMessageFiles } from '../conversation/record/message_files.ts';

export function principal(raw: unknown): Principal {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new PlannerError('validation', 'target must be a principal object');
  }
  const value = raw as Record<string, unknown>;
  const kind = value.kind;
  if (typeof kind !== 'string' || !['owner', 'chief', 'manager', 'ticket'].includes(kind)) {
    throw new PlannerError(
      'validation',
      'recipient kind must be owner, chief, manager, or ticket',
      {
        kind: kind ?? null,
      },
    );
  }
  const id = value.id;
  if (typeof id !== 'string' || !id.trim()) {
    throw new PlannerError('validation', `${kind} recipient id is required`, { id: id ?? null });
  }
  if ((kind === 'owner' || kind === 'chief') && id.trim() !== kind) {
    throw new PlannerError('validation', `${kind} principal id must be ${kind}`, { id });
  }
  return { kind: kind as Principal['kind'], id: id.trim() };
}
function destination(
  context: RequestContext,
  target: Principal,
  message_id: string,
): UploadDestination {
  if (target.kind === 'owner' || target.kind === 'unidentified')
    throw new PlannerError('validation', 'Files require an agent recipient.');
  if (context.principal.kind === 'unidentified')
    throw new PlannerError('agent_forbidden', 'Attachments require an identified sender.');
  admitMessage(context.principal, target);
  return {
    kind: target.kind,
    id: target.id,
    expected_conversation_id: null,
    message_scope: JSON.stringify([
      context.principal.kind,
      context.principal.id,
      context.conversationId ?? null,
      message_id,
    ]),
  };
}

export async function receive_message_attachment(
  uploads: VideoUploadService,
  context: RequestContext,
  query: unknown,
  content_length: string | undefined,
  chunks: AsyncIterable<Uint8Array>,
): Promise<{ upload_id: string }> {
  if (
    !is_record(query) ||
    typeof query.filename !== 'string' ||
    typeof query.message_id !== 'string' ||
    !query.message_id.trim()
  )
    throw new PlannerError('validation', 'An attachment needs a filename and a message ID.');
  const byte_count = Number(content_length);
  if (!content_length || !/^\d+$/.test(content_length) || !Number.isSafeInteger(byte_count))
    throw new PlannerError('validation', 'An attachment needs its byte count.');
  const target = destination(context, principal(query), query.message_id);
  try {
    const reserved = uploads.reserve({ destination: target, filename: query.filename, byte_count });
    const ready = await uploads.transfer(reserved.upload_id, chunks);
    return { upload_id: ready.upload_id };
  } catch (error) {
    if (error instanceof VideoUploadError) throw new PlannerError('validation', error.message);
    throw error;
  }
}

export function scoped_message_attachments(
  database: Database,
  db_path: string,
  context: RequestContext,
  target: Principal,
  message: string,
  message_id: string | null,
  refs: unknown,
): VideoSendAdmission | null {
  if (refs === undefined) return null;
  if (!Array.isArray(refs) || !refs.length || refs.some((ref) => typeof ref !== 'string' || !ref))
    throw new PlannerError('validation', 'Attachment upload IDs must be a nonempty list.');
  if (!message_id?.trim())
    throw new PlannerError('validation', 'Attachments require a message ID.');
  return new VideoSendAdmission(
    database,
    db_path,
    new ConversationMessageFiles(db_path),
    destination(context, target, message_id),
    [
      { piece: 'text', text: message },
      ...refs.map((upload_id: string) => ({ piece: 'attachment_upload' as const, upload_id })),
    ],
    message_id,
    target,
  );
}
