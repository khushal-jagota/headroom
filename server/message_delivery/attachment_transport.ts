/** Shared URL and metadata for a streamed CLI message attachment. */
export const MESSAGE_ATTACHMENT_PATH = '/api/message-attachments';
export const EXECUTOR_MESSAGE_ATTACHMENT_PATH = '/api/executor/message-attachments';
export const ATTACHMENT_CHILD_HEADER = 'x-panels-attachment-child';

export function message_attachment_path(
  prefix: string,
  target: { kind: string; id: string },
  message_id: string,
  filename: string,
): string {
  const params = new URLSearchParams({ kind: target.kind, id: target.id, message_id, filename });
  return prefix + '?' + params;
}
