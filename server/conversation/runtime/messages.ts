/** Canonical sender facts stay identical across admission, queue, and durable receipt. */
import { isDeepStrictEqual } from 'node:util';
import {
  PromptDeliveryInjected,
  PromptDeliveryRefused,
  PromptDeliveryRefusalReason,
  PromptDeliveryStarted,
  PromptDeliverySuppressed,
  PromptDeliveryUncertain,
} from '../contracts.ts';
import type { PromptDeliveryFate, PromptDeliveryMode } from '../contracts.ts';
import {
  PromptDiscardedEventPayload,
  PromptDeliveryRefusedEventPayload,
  PromptDeliveryUncertainEventPayload,
  PromptEventPayload,
} from '../events.ts';
import type { ConversationEventPayload } from '../events.ts';
import type { Message } from './contracts.ts';

export function same_message(message: Message, other: object, held = false): boolean {
  const prior = other as Partial<Message>;
  const references = prior.recovery_references;
  const fields = [
    'content',
    'sender_label',
    'sender',
    'recipient',
    ...(held ? ['selection_change'] : []),
  ] as (keyof Message)[];
  return (
    references?.length === message.recovery_references.length &&
    message.recovery_references.every(
      (reference, index) => reference.interruption_id === references[index].interruption_id,
    ) &&
    fields.every((key) => isDeepStrictEqual(message[key], prior[key] ?? null))
  );
}
export function prompt_row(message: Message, mode: PromptDeliveryMode): PromptEventPayload {
  return new PromptEventPayload({ ...message, mode });
}
export function refused_row(
  message: Message,
  mode: PromptDeliveryMode,
  refusal_reason: PromptDeliveryRefusalReason,
  refusal_detail: string | null = null,
): PromptDeliveryRefusedEventPayload {
  return new PromptDeliveryRefusedEventPayload({
    ...message,
    mode,
    refusal_reason,
    refusal_detail,
  });
}
export function uncertain_row(
  message: Message,
  mode: PromptDeliveryMode,
  failure_detail: string | null = null,
): PromptDeliveryUncertainEventPayload {
  return new PromptDeliveryUncertainEventPayload({ ...message, mode, failure_detail });
}
export function discarded_row(
  message: Message,
  suppression_reason: string | null = null,
  withdrawn_for_edit = false,
) {
  return new PromptDiscardedEventPayload({ ...message, suppression_reason, withdrawn_for_edit });
}
export function outcome_fate(payload: ConversationEventPayload): PromptDeliveryFate {
  if (payload instanceof PromptEventPayload) {
    return payload.mode === 'steer' ? new PromptDeliveryInjected() : new PromptDeliveryStarted();
  }
  if (payload instanceof PromptDeliveryUncertainEventPayload) return new PromptDeliveryUncertain();
  if (payload instanceof PromptDiscardedEventPayload && payload.suppression_reason) {
    return new PromptDeliverySuppressed({ reason: payload.suppression_reason });
  }
  return new PromptDeliveryRefused({
    refusal_reason:
      payload instanceof PromptDeliveryRefusedEventPayload
        ? payload.refusal_reason
        : PromptDeliveryRefusalReason.write_to_backend_failed,
  });
}
