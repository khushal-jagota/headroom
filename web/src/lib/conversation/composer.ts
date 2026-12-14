/** What the composer is allowed to offer right now, worked out away from any markup.
 *
 * Two decisions live here and neither belongs in a template.
 *
 * Only the agent's own choices can answer a permission ask. Stop remains separate.
 *
 * **What a picker changes.** Nothing, until a message is sent. Browsing a model list is
 * browsing; the value rides the next delivery or it never happens at all. When a steer
 * carries a change, the server queues that message so the next turn can apply it.
 */

import type {
  ConversationEvent,
  OwnerSendBody,
  PermissionAskOption,
  PromptDeliveryFate,
  PromptDeliveryMode,
  SentMessagePiece
} from "./wire";
import type { ConversationBackendKey } from "./wire";
import type { ProviderOptionDescriptor, SelectProviderOptionDescriptor } from "../usage/contracts/model";
import type { TranscriptRow } from "./transcript";
import { messageNotDelivered, refusalSentence } from "./transcript";
import { latestMessageOutcomes } from "./messageOutcome";

// --- what an ask offers ------------------------------------------------------------------

/** Reserve key 1 for one-time approval. A broader grant never inherits that shortcut. */
export function permissionAnswerRows(ask: { options: readonly PermissionAskOption[] }) {
  const options = ask.options;
  const once = options.filter(option => option.option_kind === "allow_once");
  const other = options.filter(option => option.option_kind !== "allow_once" && !isReject(option));
  const ordered = [...once, ...other, ...options.filter(isReject)];
  return ordered.map((option, index) => {
    const digit = index + (once.length ? 1 : 2);
    return {
      optionId: option.option_id,
      label: option.label,
      emphasis: option.option_kind === "allow_once" ? "primary" : isReject(option) ? "decline" : "option",
      shortcutDigit: digit <= 9 ? digit : null
    };
  });
}

function isReject(option: PermissionAskOption): boolean {
  return option.option_kind.startsWith("reject");
}

// --- what a picker changes ---------------------------------------------------------------

/** What a conversation runs under now, or before there is one what starting it would use.
 *  Any part the record has not said is null. */
export type RunValues = {
  backendKey: ConversationBackendKey | null;
  model: string | null;
  reasoningEffort: string | null;
};

/** The owner's pick: the backend, the model and the effort, always together. A null effort
 *  is the model's own default. A conversation that exists cannot move to another backend,
 *  so there the backend is always its own. */
export type RunSelection = Readonly<{
  backendKey: ConversationBackendKey;
  model: string;
  reasoningEffort: string | null;
}>;

/** The pick a message carries: the whole pick when it differs from what runs now, and
 *  otherwise none. A pick equal to what runs now changes nothing, so it is not one. */
export function runSelectionToSend(
  runsNow: RunValues,
  selection: RunSelection | null
): RunSelection | null {
  if (selection === null) return null;
  const unchanged = selection.backendKey === runsNow.backendKey
    && selection.model === runsNow.model
    && selection.reasoningEffort === runsNow.reasoningEffort;
  return unchanged ? null : selection;
}

/** The whole body of a send, pick and all. One place builds it, so one place decides.
 *
 * The message is built from the copy this browser already drew, so what goes out is what
 * is on screen: the same pieces, under the same id, stamped with the same instant. With no
 * pick, the body names no backend, model or effort, and the conversation keeps what it
 * runs, or a new one starts on the stored choice.
 */
export function sendBodyFor(input: {
  message: { content: SentMessagePiece[]; senderLabel: string; mode: PromptDeliveryMode; messageId: string;
    sentAtUnixMilliseconds: number; reconcilesSequence?: number };
  runsNow: RunValues;
  /** The owner's pick for this message, or null for none. */
  selection: RunSelection | null;
  conversationId: string | null;
}): OwnerSendBody {
  const selection = runSelectionToSend(input.runsNow, input.selection);
  return {
    conversation_id: input.conversationId,
    content: input.message.content,
    sender_label: input.message.senderLabel,
    mode: input.message.mode,
    sender_message_id: input.message.messageId,
    sent_at_unix_milliseconds: input.message.sentAtUnixMilliseconds,
    ...(input.message.reconcilesSequence === undefined ? {} : { reconciles_sequence: input.message.reconcilesSequence }),
    ...(selection === null ? {} : {
      backend_key: selection.backendKey,
      model: selection.model,
      reasoning_effort: selection.reasoningEffort
    })
  };
}

/** The name a model value is shown under, from the backend card's own catalog.
 *
 * The wire carries whatever the CLI accepts (claude's bare aliases, codex's slugs);
 * the person reads the catalog's display name for it — "Opus 5", not "opus". A value
 * the catalog does not name is shown as itself rather than dressed up.
 */
export function modelDisplayName(
  models: readonly { model_id: string; display_name: string | null }[],
  value: string | null
): string | null {
  if (value === null) return null;
  const match = models.find((model) => model.model_id === value);
  return match?.display_name ?? value;
}

/** What this model really is, when the catalog says. Absent stays absent. */
export function modelDetail(
  models: readonly { model_id: string; detail?: string | null }[],
  value: string | null
): string | null {
  if (value === null) return null;
  return models.find((model) => model.model_id === value)?.detail ?? null;
}

/** The value a selector shows when nobody has picked anything.
 *
 * "Default" is not a value and is never offered as one — it is a word for whichever
 * concrete value is already in force. So the face shows that concrete value: what the
 * conversation is actually running if the record says, otherwise what a conversation
 * started here right now would run, which its owner resolves. Where nobody can say —
 * an owner yet to answer, a backend that names no model of its own — the face is left
 * empty rather than filled with an invented word, which is the honest end of it.
 */
export function preselectedValue(
  currentValue: string | null,
  whatItWouldStartOn: string | null | undefined
): string | null {
  return currentValue ?? whatItWouldStartOn ?? null;
}

/** The model's reasoning-effort option: its select descriptor whose role is "reasoning". */
export function reasoningDescriptor(
  model: { option_descriptors?: readonly ProviderOptionDescriptor[] }
): SelectProviderOptionDescriptor | null {
  return model.option_descriptors?.find(
    (descriptor): descriptor is SelectProviderOptionDescriptor =>
      descriptor.type === "select" && descriptor.role === "reasoning"
  ) ?? null;
}

/** The reasoning efforts on offer for the model actually in force.
 *
 * A selected model uses only its own reasoning descriptor. Unknown support does not
 * inherit a sibling model's efforts. Without a selected model, backend defaults remain
 * available for the unselected control.
 */
export function effortOptionsFor(
  models: readonly { model_id: string; option_descriptors?: readonly ProviderOptionDescriptor[] }[],
  modelInForce: string | null,
  backendOptions: readonly string[]
): readonly { value: string; name: string }[] {
  if (modelInForce === null) return backendOptions.map((effort) => ({ value: effort, name: effort }));
  const model = models.find((candidate) => candidate.model_id === modelInForce);
  const descriptor = model === undefined ? null : reasoningDescriptor(model);
  return descriptor?.options.map((option) => ({ value: option.id, name: option.label })) ?? [];
}

// --- what shape of ask this is -------------------------------------------------------------

/** The three kinds of thing an agent can stop and wait for.
 *
 * ``permission`` is the ask this pane was built for: the backend offers answers that
 * allow or refuse something. ``question`` is an ask whose options are real choices —
 * answering it is picking one, not approving it, so approving language would be wrong.
 * ``shapeless`` is an ask carrying nothing to pick at all, which must still be escapable.
 */
export type AskShape = "permission" | "question" | "shapeless";

export function askShape(ask: { options?: readonly PermissionAskOption[] } | null): AskShape {
  const options = ask?.options ?? [];
  if (options.length === 0) return "shapeless";
  const offersPermission = options.some(
    (option) => option.option_kind.startsWith("allow") || option.option_kind.startsWith("reject")
  );
  return offersPermission ? "permission" : "question";
}

export type AskQuestionChoice = {
  optionId: string;
  label: string;
  /** The number key that picks this one, for the first nine. Past that there is no key —
   *  the choice is still there and still clickable, it just has no shortcut. */
  shortcutDigit: number | null;
};

export function askQuestionChoices(
  ask: { options?: readonly PermissionAskOption[] } | null
): AskQuestionChoice[] {
  return (ask?.options ?? []).map((option, index) => ({
    optionId: option.option_id,
    label: option.label,
    shortcutDigit: index < 9 ? index + 1 : null
  }));
}

/** The choice a number key picks, or nothing if that key picks none. */
export function askChoiceForDigit(
  ask: { options?: readonly PermissionAskOption[] } | null,
  digit: number
): AskQuestionChoice | null {
  if (!Number.isInteger(digit) || digit < 1 || digit > 9) return null;
  return askQuestionChoices(ask)[digit - 1] ?? null;
}

/** What a delivery's fate says, in the words a person reads under the composer.
 *
 * An accepted fate says nothing: the message itself says it is waiting for delivery. A
 * started fate says nothing: the turn is already visible as itself — the prompt row,
 * the working header, the stop button — and a note repeating it would outlive the turn
 * and go stale. A refusal is a fate like any other and is reported as one — the text
 * did not get anywhere, and the sentence says why. It is never dressed up as a failed
 * request.
 */
/** How one send from the composer ended, which decides what the composer does next.
 *
 * ``accepted``: home holds the message, so the box empties and moves on. ``refused``: the
 * message got nowhere, so its words come back to the box and the reason shows under it.
 * ``uncertain``: the agent may or may not have it, so the words come back to the box and the
 * message keeps its uncertain marker. */
export type ConversationSendOutcome = "accepted" | "refused" | "uncertain";

/** The composer's outcome for a send answer. Every success fate is ``accepted``. */
export function conversationSendOutcomeOfFate(fate: PromptDeliveryFate): ConversationSendOutcome {
  switch (fate.fate) {
    case "accepted":
    case "started":
    case "queued":
    case "injected":
      return "accepted";
    case "refused":
    case "suppressed":
      return "refused";
    case "uncertain":
      return "uncertain";
  }
}

export function fateSentence(fate: PromptDeliveryFate): string | null {
  switch (fate.fate) {
    case "accepted":
    case "started":
      return null;
    case "queued":
      return null;
    case "injected":
      return null;
    case "refused":
      return messageNotDelivered(refusalSentence(fate.refusal_reason, fate.reason));
    case "uncertain":
      return "delivery uncertain · do not resend";
    case "suppressed":
      return `not sent · ${fate.reason}`;
  }
}

/** Project the composer from this message's record, preserving an unanswered response. */
export function recordedMessageFateSentence(
  events: readonly ConversationEvent[], messageId: string | null, fallback: string | null
): string | null {
  const outcome = messageId === null ? undefined : latestMessageOutcomes(events).get(messageId);
  switch (outcome?.kind) {
    case "prompt":
    case "prompt_discarded": return null;
    case "prompt_delivery_refused":
      return messageNotDelivered(refusalSentence(outcome.payload.refusal_reason));
    case "prompt_delivery_uncertain": return "delivery uncertain · do not resend";
    default: return fallback;
  }
}

