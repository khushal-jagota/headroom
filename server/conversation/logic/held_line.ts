/** Pure rules for the next prompt from the held line. */
import type { MessageContent } from '../message_content.ts';
import { sender_labeled_message_content } from '../message_content.ts';
import type { SelectionChange } from './run_choice.ts';

export interface WaitingMessage {
  readonly content: MessageContent;
  readonly sender_label: string;
  readonly selection_change: SelectionChange | null;
}
export function leading_run_that_can_share_a_turn<T extends WaitingMessage>(
  waiting: Iterable<T>,
): readonly T[] {
  const run: T[] = [];
  for (const message of waiting) {
    if (run.length && message.selection_change !== null) break;
    run.push(message);
  }
  return run;
}
export function one_prompt_from(run: readonly WaitingMessage[]): MessageContent {
  if (run.length === 1) return run[0].content;
  return [
    ...run[0].content,
    ...run
      .slice(1)
      .flatMap((message) => sender_labeled_message_content(message.content, message.sender_label)),
  ];
}
