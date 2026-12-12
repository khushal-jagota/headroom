import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MessageFile,
  MessageImage,
  text_message_content,
} from '../../conversation/message_content.ts';
import { ConversationMessageFiles } from '../../conversation/record/message_files.ts';

export const attachment_cases = ['text', 'file', 'file and image'] as const;

export async function attachment_inputs(
  conversation_id: string,
  shape: (typeof attachment_cases)[number],
) {
  const root = await mkdtemp(join(tmpdir(), 'native-attachment-'));
  const files = new ConversationMessageFiles(join(root, 'record.sqlite'));
  const text = 'Read the original message';
  const content = [...text_message_content(text)];
  const image = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  let file_path: string | null = null;
  let image_path: string | null = null;
  if (shape !== 'text') {
    const bytes = Buffer.from('Plain notes');
    const kept = await files.keep(conversation_id, bytes, { media_type: 'text/plain' });
    content.push(
      new MessageFile({
        stored_file_id: kept.stored_file_id,
        media_type: 'text/plain',
        file_name: 'notes.txt',
        byte_count: bytes.length,
      }),
    );
    file_path = files.path_of(conversation_id, kept.stored_file_id);
  }
  if (shape === 'file and image') {
    const kept = await files.keep(conversation_id, image, { media_type: 'image/png' });
    content.push(
      new MessageImage({
        stored_file_id: kept.stored_file_id,
        media_type: 'image/png',
        file_name: 'screenshot.png',
      }),
    );
    image_path = files.path_of(conversation_id, kept.stored_file_id);
  }
  return {
    text,
    files,
    content,
    file_path,
    image_path,
    image,
    close: () => rm(root, { recursive: true, force: true }),
  };
}
