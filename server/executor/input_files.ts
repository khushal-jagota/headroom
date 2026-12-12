import type { WireValue } from './contracts.ts';
import type { MessagePiece } from '../conversation/message_content.ts';

export function stored_file_ids(
  content: readonly (MessagePiece | WireValue<'Steer'>['content'][number])[],
): string[] {
  const ids = new Set<string>();
  for (const piece of content) if ('stored_file_id' in piece) ids.add(piece.stored_file_id);
  return [...ids];
}

/** Both sides use the same list to authorize and prepare command inputs. */
export function command_input_file_ids(command: WireValue<'ChildCommand'>): readonly string[] {
  const args = command.arguments;
  if (args.kind === 'prepare_steer_files') return args.stored_file_ids;
  if (args.kind === 'answer_user_input')
    return stored_file_ids(args.answers.flatMap((answer) => answer.attachments ?? []));
  if (args.kind === 'write_prompt' || args.kind === 'steer')
    return stored_file_ids([...args.content, ...(args.sender_content ?? [])]);
  return [];
}
