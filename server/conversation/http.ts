/** Shared owner-send intake and delivery envelopes from conversation/api.py. */
import { is_record as object } from '../core/records.ts';
import type { FastifyReply } from 'fastify';
import { HttpError } from '../core/http/errors.ts';
import type { VideoSendAdmission } from './video_send_admission.ts';
import type { ConversationMessageFiles } from './message_files.ts';
import {
  MessageText,
  MessageImage,
  MessageFile,
  media_size_entries,
  media_size_from,
  type MediaSize,
  type MessageContent,
} from './message_content.ts';
import {
  MAX_CONVERSATION_IMAGE_BYTES,
  MAX_CONVERSATION_MESSAGE_IMAGE_BYTES,
  MAX_CONVERSATION_MESSAGE_FILE_BYTES,
  validated_image_media_type,
  validated_file_media_type,
} from './file_validation.ts';
import {
  PromptDeliveryStarted,
  PromptDeliveryQueued,
  PromptDeliveryInjected,
  PromptDeliveryRefused,
  PromptDeliverySuppressed,
  PromptDeliveryUncertain,
  require_conversation_backend_key,
} from './contracts.ts';
import type { NamedChoice } from './logic/run_choice.ts';
export type SentPiece =
  | {
      piece: 'text';
      text: string;
    }
  | {
      piece: 'image';
      data: string;
      media_type: string;
      file_name: string | null;
      /** The size the phone measured, so the message keeps the picture's box. */
      width?: number;
      height?: number;
    }
  | {
      piece: 'file';
      data: string;
      media_type: string;
      file_name: string;
    }
  | SentUploadPiece;
/** A file the browser already uploaded, named by its upload. A picture or video can carry
 *  the width and height the browser measured, so its message keeps that box. */
export type SentUploadPiece = {
  piece: 'video_upload' | 'attachment_upload';
  upload_id: string;
  width?: number;
  height?: number;
} & ({ piece: 'video_upload' } | { piece: 'attachment_upload' });
const SENT_UPLOAD_PIECE_KEYS = ['piece', 'upload_id', 'width', 'height'];
/** An upload reference with no other keys, and either no size or a whole, in-range size. */
export function sent_upload_piece(value: unknown): SentUploadPiece | null {
  if (!object(value)) return null;
  if (value.piece !== 'video_upload' && value.piece !== 'attachment_upload') return null;
  if (typeof value.upload_id !== 'string') return null;
  if (!Object.keys(value).every((key) => SENT_UPLOAD_PIECE_KEYS.includes(key))) return null;
  const sized = 'width' in value || 'height' in value;
  const size = media_size_from(value);
  if (sized && size === null) return null;
  return { piece: value.piece, upload_id: value.upload_id, ...(size ?? {}) } as SentUploadPiece;
}
/** The size an upload piece carries, if any. */
export function sent_upload_size(piece: SentUploadPiece): MediaSize | null {
  return media_size_from(piece as unknown as Record<string, unknown>);
}
export interface OwnerSendBody {
  conversation_id: string | null;
  owner_read_through_sequence: number | null;
  backend_key: string | null;
  model: string | null;
  reasoning_effort: string | null;
  content: SentPiece[];
  sender_label: string;
  mode: 'queue' | 'send_now' | 'steer';
  sender_message_id: string | null;
  sent_at_unix_milliseconds: number | null;
  /** A resend of a message the conversation refused: the refused row's sequence. Once
   *  this prompt is recorded, that row leaves the view. */
  reconciles_sequence: number | null;
  provided_fields: Set<string>;
}
/** What an owner send body named. Only the effort key's presence says whether it was named. */
export function named_choice(body: OwnerSendBody): NamedChoice {
  return {
    backend_key:
      body.backend_key === null ? null : require_conversation_backend_key(body.backend_key),
    model: body.model,
    reasoning_effort: body.provided_fields.has('reasoning_effort')
      ? body.reasoning_effort
      : undefined,
  };
}
interface ValidationIssue {
  type: string;
  loc: (string | number)[];
  msg: string;
  input: unknown;
  ctx?: unknown;
}
export function parse_owner_send_body(
  raw: unknown,
  reply: FastifyReply,
  validation_fields: {
    model?: 'model_change';
    reasoning_effort?: 'reasoning_effort_change';
    original_body?: Record<string, unknown>;
  } = {},
): OwnerSendBody | null {
  const errors: ValidationIssue[] = [];
  const add = (
    type: string,
    path: (string | number)[],
    msg: string,
    input: unknown,
    ctx?: unknown,
  ) => {
    errors.push({
      type,
      loc: [
        'body',
        ...path.map((name, index) =>
          index === 0 && name === 'model'
            ? (validation_fields.model ?? name)
            : index === 0 && name === 'reasoning_effort'
              ? (validation_fields.reasoning_effort ?? name)
              : name,
        ),
      ],
      msg,
      input: input === raw ? (validation_fields.original_body ?? input) : input,
      ...(ctx === undefined ? {} : { ctx }),
    });
  };
  if (!object(raw)) {
    add(
      'model_attributes_type',
      [],
      'Input should be a valid dictionary or object to extract fields from',
      raw,
    );
    reply.code(422).send({ detail: errors });
    return null;
  }
  const text = (
    fields: Record<string, unknown>,
    key: string,
    path: (string | number)[] = [],
    nullable = false,
    required = false,
  ): string | null => {
    if (!(key in fields)) {
      if (required) add('missing', [...path, key], 'Field required', fields);
      return null;
    }
    const value = fields[key];
    if (nullable && value === null) return null;
    if (typeof value !== 'string') {
      add('string_type', [...path, key], 'Input should be a valid string', value);
      return null;
    }
    return value;
  };
  const integer = (key: string, minimum?: number): number | null => {
    if (raw[key] == null) return null;
    const value = raw[key];
    const number =
      typeof value === 'boolean'
        ? Number(value)
        : typeof value === 'string' && /^[+-]?[0-9]+(?:\.0+)?$/.test(value.trim())
          ? Number(value)
          : value;
    if (typeof number !== 'number' || !Number.isInteger(number)) {
      const type =
        typeof value === 'string'
          ? 'int_parsing'
          : typeof value === 'number'
            ? 'int_from_float'
            : 'int_type';
      add(
        type,
        [key],
        type === 'int_parsing'
          ? 'Input should be a valid integer, unable to parse string as an integer'
          : type === 'int_from_float'
            ? 'Input should be a valid integer, got a number with a fractional part'
            : 'Input should be a valid integer',
        value,
      );
      return null;
    }
    if (minimum !== undefined && number < minimum)
      add(
        'greater_than_equal',
        [key],
        `Input should be greater than or equal to ${minimum}`,
        value,
        { ge: minimum },
      );
    return number;
  };
  const conversation_id = text(raw, 'conversation_id', [], true);
  const owner_read_through_sequence = integer('owner_read_through_sequence', 0);
  const backend_key = text(raw, 'backend_key', [], true);
  const model = text(raw, 'model', [], true);
  const reasoning_effort = text(raw, 'reasoning_effort', [], true);
  const content: SentPiece[] = [];
  if (!('content' in raw)) add('missing', ['content'], 'Field required', raw);
  else if (!Array.isArray(raw.content))
    add('list_type', ['content'], 'Input should be a valid list', raw.content);
  else
    for (const [index, value] of raw.content.entries()) {
      // Report each rejected content variant in declaration order.
      const variants = [
        ['text', 'SentTextPiece'],
        ['image', 'SentImagePiece'],
        ['file', 'SentFilePiece'],
        ['video_upload', 'SentVideoUploadPiece'],
        ['attachment_upload', 'SentAttachmentUploadPiece'],
      ] as const;
      const successful =
        object(value) &&
        variants.some(
          ([tag]) =>
            value.piece === tag &&
            (tag === 'text'
              ? typeof value.text === 'string'
              : tag === 'video_upload' || tag === 'attachment_upload'
                ? sent_upload_piece(value) !== null
                : typeof value.data === 'string' &&
                  typeof value.media_type === 'string' &&
                  (tag === 'file'
                    ? typeof value.file_name === 'string'
                    : value.file_name == null || typeof value.file_name === 'string')),
        );
      if (successful) {
        if (value.piece === 'text') content.push({ piece: 'text', text: value.text as string });
        else if (value.piece === 'video_upload' || value.piece === 'attachment_upload')
          content.push(sent_upload_piece(value)!);
        else if (value.piece === 'file')
          content.push({
            piece: 'file',
            data: value.data as string,
            media_type: value.media_type as string,
            file_name: value.file_name as string,
          });
        else
          content.push({
            piece: 'image',
            data: value.data as string,
            media_type: value.media_type as string,
            file_name: (value.file_name as string | null) ?? null,
            // A size out of range is only a lost display hint, so it does not refuse the picture.
            ...media_size_entries(media_size_from(value)),
          });
        continue;
      }
      for (const [tag, label] of variants) {
        const path = ['content', index, label];
        if (!object(value)) {
          add(
            'model_attributes_type',
            path,
            'Input should be a valid dictionary or object to extract fields from',
            value,
          );
          continue;
        }
        if (!('piece' in value)) add('missing', [...path, 'piece'], 'Field required', value);
        else if (value.piece !== tag)
          add('literal_error', [...path, 'piece'], `Input should be '${tag}'`, value.piece, {
            expected: `'${tag}'`,
          });
        if (tag === 'text') text(value, 'text', path, false, true);
        else if (tag === 'video_upload' || tag === 'attachment_upload') {
          text(value, 'upload_id', path, false, true);
          for (const key of Object.keys(value))
            if (!SENT_UPLOAD_PIECE_KEYS.includes(key))
              add('extra_forbidden', [...path, key], 'Extra inputs are not permitted', value[key]);
          if (('width' in value || 'height' in value) && media_size_from(value) === null)
            add(
              'value_error',
              [...path, 'width'],
              'Width and height must both be whole pixels from 1 to 100000',
              value.width,
            );
        } else {
          text(value, 'data', path, false, true);
          text(value, 'media_type', path, false, true);
          text(value, 'file_name', path, tag === 'image', tag === 'file');
        }
      }
    }
  const sender_label = text(raw, 'sender_label', [], false, true);
  const mode = 'mode' in raw ? raw.mode : 'queue';
  if (!['queue', 'send_now', 'steer'].includes(String(mode)))
    add('enum', ['mode'], "Input should be 'queue', 'send_now' or 'steer'", mode, {
      expected: "'queue', 'send_now' or 'steer'",
    });
  const sender_message_id = text(raw, 'sender_message_id', [], true);
  const sent_at_unix_milliseconds = integer('sent_at_unix_milliseconds');
  const reconciles_sequence = integer('reconciles_sequence', 0);
  if (errors.length) {
    reply.code(422).send({ detail: errors });
    return null;
  }
  return {
    conversation_id,
    owner_read_through_sequence,
    backend_key,
    model,
    reasoning_effort,
    content,
    sender_label: sender_label!,
    mode: mode as OwnerSendBody['mode'],
    sender_message_id,
    sent_at_unix_milliseconds,
    reconciles_sequence,
    provided_fields: new Set(Object.keys(raw)),
  };
}
function decoded(data: string, maximum: number, too_large: string): Buffer {
  if (data.length > 4 * Math.ceil(maximum / 3)) throw new HttpError(422, too_large);
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data))
    throw new HttpError(422, "a piece's data is not base64");
  return Buffer.from(data, 'base64');
}
/** Decode and check every picture and file in a message: sizes, base64, and real media type. */
export function validated_sent_files(
  sent: SentPiece[],
): Map<number, { bytes: Buffer; media_type: string }> {
  const validated = new Map<
    number,
    {
      bytes: Buffer;
      media_type: string;
    }
  >();
  let image_bytes = 0,
    file_bytes = 0;
  for (const [index, piece] of sent.entries()) {
    if (piece.piece !== 'image' && piece.piece !== 'file') continue;
    const bytes = decoded(
      piece.data,
      piece.piece === 'image' ? MAX_CONVERSATION_IMAGE_BYTES : MAX_CONVERSATION_MESSAGE_FILE_BYTES,
      piece.piece === 'image'
        ? 'a conversation image is too large'
        : "a conversation message's files are too large",
    );
    if (piece.piece === 'image') image_bytes += bytes.length;
    else file_bytes += bytes.length;
    if (image_bytes > MAX_CONVERSATION_MESSAGE_IMAGE_BYTES)
      throw new HttpError(422, "a conversation message's images are too large");
    if (file_bytes > MAX_CONVERSATION_MESSAGE_FILE_BYTES)
      throw new HttpError(422, "a conversation message's files are too large");
    try {
      validated.set(index, {
        bytes,
        media_type:
          piece.piece === 'image'
            ? validated_image_media_type(bytes)
            : validated_file_media_type(bytes, piece.file_name),
      });
    } catch (error) {
      throw new HttpError(422, (error as Error).message);
    }
  }
  return validated;
}
/** The inline budget changes representation only, never upload acceptance. */
export function inline_image_budget(sent: readonly SentPiece[]): { remaining: number } {
  const bytes = sent.reduce(
    (total, piece) =>
      total + (piece.piece === 'image' ? Buffer.byteLength(piece.data, 'base64') : 0),
    0,
  );
  return { remaining: Math.max(0, MAX_CONVERSATION_MESSAGE_IMAGE_BYTES - bytes) };
}
export async function conversation_message_content(
  files: ConversationMessageFiles,
  conversation_id: string,
  sent: SentPiece[],
  options: {
    sender_message_id?: string | null;
    video_admission?: Pick<VideoSendAdmission, 'adopt'>;
  } = {},
): Promise<MessageContent> {
  const video_count = sent.filter(
    (p) => p.piece === 'video_upload' || p.piece === 'attachment_upload',
  ).length;
  if (video_count && !options.video_admission)
    throw new HttpError(422, 'video upload requires send admission');
  const validated = validated_sent_files(sent);
  const pieces = [];
  for (const [index, piece] of sent.entries()) {
    if (piece.piece === 'text') {
      pieces.push(new MessageText({ text: piece.text }));
      continue;
    }
    if (piece.piece === 'video_upload' || piece.piece === 'attachment_upload') {
      pieces.push(
        options.video_admission!.adopt(piece.upload_id, conversation_id, sent_upload_size(piece)),
      );
      continue;
    }
    const value = validated.get(index)!;
    const kept = await files.keep(conversation_id, value.bytes, {
      media_type: value.media_type,
      sender_message_id: options.sender_message_id,
      piece_index: index,
    });
    pieces.push(
      piece.piece === 'image'
        ? new MessageImage({
            stored_file_id: kept.stored_file_id,
            media_type: value.media_type,
            file_name: piece.file_name,
            media_size: media_size_from(piece),
          })
        : new MessageFile({
            stored_file_id: kept.stored_file_id,
            media_type: value.media_type,
            file_name: piece.file_name,
            byte_count: kept.byte_count,
          }),
    );
  }
  return pieces;
}
export function delivery_fate_json(fate: unknown): Record<string, unknown> {
  if (fate instanceof PromptDeliveryStarted) return { fate: 'started' };
  if (fate instanceof PromptDeliveryQueued)
    return { fate: 'queued', queue_position: fate.queue_position };
  if (fate instanceof PromptDeliveryInjected) return { fate: 'injected' };
  if (fate instanceof PromptDeliveryRefused)
    return { fate: 'refused', refusal_reason: fate.refusal_reason };
  if (fate instanceof PromptDeliverySuppressed) return { fate: 'suppressed', reason: fate.reason };
  if (fate instanceof PromptDeliveryUncertain) return { fate: 'uncertain' };
  throw new Error('unknown delivery fate');
}
