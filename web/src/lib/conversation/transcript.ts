/** The transcript's row shapes and the words the pane says about them.
 *
 * The server builds the rows (`server/conversation/views`). This file holds their shape,
 * the sentences for refusals, failed turns, dead asks and durations, and the small readers
 * that find a live ask or input in rows the pane already holds.
 */

import type {
  AutomaticCompactionResult,
  ConversationTurnEnding,
  MessagePiece,
  PermissionAskOption,
  PlanEntry,
  PromptDeliveryMode,
  PromptDeliveryRefusalReason,
  RecordedUserInputAnswers,
  UserInputQuestion
} from "./wire";
import type { CredentialRequestRowBody, ViewPrincipal } from './view/contracts';
import { AGENT_DID_NOT_CONFIRM, isMessageOutcomeRowKind, type MessageOutcomeRowKind } from "./messageOutcome";
import type { ConversationActivity } from '../../../../server/conversation/activity.ts';

export type PermissionAskState = "live" | "answered" | "dead";
export type UserInputState = "live" | "answered" | "failed" | "dead";

/** Why a dead ask is dead. Both are the same death — its turn is gone — but they are not
 *  the same story, and a reader who was told the wrong one would go looking for a turn
 *  ending that was never written. */
export type PermissionAskDeadReason = "turn_ended" | "no_ending_recorded";

export type TranscriptRow =
  | { key: string; kind: "agent_turn_started"; sequence: number; createdAt: number; reason: string }
  | {
      key: string;
      kind: "background_task_started";
      sequence: number;
      createdAt: number;
      taskDescription: string;
      /** How the task ended, or null while it runs. */
      taskStatus: string | null;
      /** The task is a subagent (Codex runs one as a background task). */
      launchesSubagent: boolean;
    }
  | { key: string; kind: "background_task_ended"; sequence: number; createdAt: number; taskDescription: string; taskStatus: string }
  | { key: string; kind: 'credential_request'; sequence: number; createdAt: number; request: CredentialRequestRowBody }
  | {
      key: string;
      kind: "prompt";
      sequence: number;
      createdAt: number;
      content: readonly MessagePiece[];
      senderLabel: string;
      senderMessageId?: string | null;
      /** Who sent it, when the record names them: another agent's message reads as
       *  "Message received", the person's own as their bubble. */
      sender?: ViewPrincipal | null;
      mode: PromptDeliveryMode;
      /** The instant the person pressed send, in unix milliseconds by the sender's own
       *  clock — or the whole second the row was written in, for the messages whose
       *  senders minted no instant. */
      sentAtUnixMilliseconds: number;
    }
  | {
      key: string;
      kind: "prompt_refused";
      sequence: number;
      createdAt: number;
      content: readonly MessagePiece[];
      senderLabel: string;
      senderMessageId?: string | null;
      /** Who sent it, when the record names them: another agent's message reads as
       *  "Message received", the person's own as their bubble. */
      sender?: ViewPrincipal | null;
      reason: PromptDeliveryRefusalReason;
      sentence: string;
    }
  | {
      key: string;
      kind: "prompt_uncertain";
      sequence: number;
      createdAt: number;
      content: readonly MessagePiece[];
      senderLabel: string;
      senderMessageId?: string | null;
      /** Who sent it, when the record names them: another agent's message reads as
       *  "Message received", the person's own as their bubble. */
      sender?: ViewPrincipal | null;
    }
  | {
      key: string;
      kind: "prompt_discarded";
      sequence: number;
      createdAt: number;
      content: readonly MessagePiece[];
      senderLabel: string;
      senderMessageId?: string | null;
      /** Who sent it, when the record names them: another agent's message reads as
       *  "Message received", the person's own as their bubble. */
      sender?: ViewPrincipal | null;
    }
  | {
      key: string;
      kind: "agent_message";
      sequence: number;
      createdAt: number;
      content: readonly MessagePiece[];
      /** The record calls this one a message to the owner rather than ordinary output.
       *  It is the only kind of row that counts as a reply somebody is owed. */
      toOwner: boolean;
    }
  | {
      key: string;
      kind: "message_to_agent";
      sequence: number;
      createdAt: number;
      content: readonly MessagePiece[];
      recipient: ViewPrincipal;
      /** Why Panels could not deliver it, or null when it was delivered or queued. */
      deliveryFailure: string | null;
    }
  | {
      key: string;
      kind: "tool_call";
      sequence: number;
      createdAt: number;
      toolCallId: string;
      title: string;
      toolKind: string;
      detail: string | null;
      /** The detail the call's start carried, kept when the finish replaces `detail` with
       *  what the tool gave back. A backend that puts the call's own arguments here is
       *  saying what this call was asked to do, which is the thing that says which call it
       *  was — and it must not disappear the moment the call ends. */
      startedDetail: string | null;
      /** Where the whole output is, when `detail` holds only the start of it. The finish
       *  row's own position, which is not this row's: a finish is drawn into the line its
       *  start opened, and that line keeps the start's sequence. Null means `detail` is
       *  the whole of what the tool printed. */
      cappedDetailSequence: number | null;
      status: "running" | "completed" | "failed";
      progress: string | null;
      /** The call runs a subagent, which stands as its own row rather than a step. */
      launchesSubagent?: boolean;
    }
  | {
      key: string;
      kind: "permission_ask";
      sequence: number;
      createdAt: number;
      askId: string;
      title: string;
      detail: string | null;
      reason?: string | null;
      options: readonly PermissionAskOption[];
      state: PermissionAskState;
      deadReason: PermissionAskDeadReason | null;
      answeredOptionLabel: string | null;
      answerFate?: "saved" | "applied" | "unconfirmed";
    }
  | {
      key: string;
      kind: "user_input";
      sequence: number;
      createdAt: number;
      requestId: string;
      questions: readonly UserInputQuestion[];
      state: UserInputState;
      deadReason: PermissionAskDeadReason | null;
      answers: RecordedUserInputAnswers | null;
      failureDetail: string | null;
      answerFate?: "saved" | "applied" | "unconfirmed";
    }
  | {
      key: string;
      kind: "model_changed";
      sequence: number;
      createdAt: number;
      model: string | null;
      reasoningEffort: string | null;
    }
  | {
      key: string;
      kind: "token_usage";
      sequence: number;
      createdAt: number;
      inputTokens: number | null;
      outputTokens: number | null;
      cachedInputTokens: number | null;
      costUsd: number | null;
    }
  /** Where the backend cut the thread. Drawn as the seam it is, so a reader knows why
   *  what came before has gone rather than thinking the agent forgot. */
  | { key: string; kind: "context_compacted"; sequence: number; createdAt: number }
  | { key: string; kind: "safety_check_refused"; sequence: number; createdAt: number; toolCallId: string; toolName: string; reason: string | null }
  | { key: string; kind: "command_reply"; sequence: number; createdAt: number; replyText: string }
  | { key: string; kind: "system_notice"; sequence: number; createdAt: number; noticeText: string }
  | { key: string; kind: "ticket_created"; sequence: number; createdAt: number; ticketId: string; title: string }
  | {
      key: string;
      kind: "turn_ended";
      sequence: number;
      createdAt: number;
      ending: ConversationTurnEnding;
      errorSummary: string | null;
      automaticCompactionResult: AutomaticCompactionResult | null;
    }
  /** The agent's plan as of this row. It is never drawn as a line of its own — the plan
   *  strip is its rendering — so it exists here only to reach the turn it belongs to. */
  | { key: string; kind: "plan_updated"; sequence: number; createdAt: number; entries: readonly PlanEntry[] }
  /** Not a row: the pane saying that the turn the last rows left open is not running any
   *  more, and that no ending was ever written for it. Without this the thread would just
   *  stop, which reads as a turn still going. */
  | { key: string; kind: "turn_stopped"; sequence: number; createdAt: number }
  /** Agent text that is still arriving. Replaced by its row, never kept beside it. */
  | { key: string; kind: "streaming_agent_message"; sequence: number; createdAt: number; text: string };

/** A row that answers for one sent message. */
export type PromptRow = Extract<TranscriptRow, { kind: MessageOutcomeRowKind }>;
export function isPromptRow(row: TranscriptRow): row is PromptRow {
  return isMessageOutcomeRowKind(row.kind);
}

const REFUSAL_SENTENCES: Record<PromptDeliveryRefusalReason, string> = {
  no_such_conversation: "there is no such conversation to send to",
  model_resolution_failed: "the selected model is unavailable",
  backend_rejected_prompt: "the provider rejected this prompt",
  backend_did_not_start: "the agent did not start",
  session_did_not_load: "the agent could not open the conversation",
  write_to_backend_failed: "the agent did not receive it",
  no_running_turn_to_steer_into: "there was no running turn to steer into",
  backend_cannot_steer: "this agent cannot take a message during a turn",
  running_turn_changed_before_steer: "the running turn changed before delivery",
  running_turn_cannot_accept_steer: "the running turn cannot accept steering",
  message_cannot_be_steered: "this message content cannot be steered",
  backend_rejected_steer: "the agent did not accept the message during this turn",
  command_cannot_join_running_turn: "a command cannot join a turn that is already running",
  remote_steer_not_delivered: "the machine did not take this steer in time",
  refused_before_acceptance: "Panels refused this message",
  recipient_unavailable: "the recipient no longer exists",
  machine_unavailable: "its machine can no longer join",
  conversation_save_failed: "the conversation could not save",
  home_restarted_before_acceptance: "Panels restarted before it accepted this message",
  recipient_conversation_replaced: "the recipient's conversation was replaced"
};

/** Legacy browser drafts can still hold a full failure label and the older reason. */
export function messageNotDelivered(reason: string): string {
  const plain = reason.trim().replace(/^(?:not delivered\b[\s·:.]*)+/i, "").trim()
    .replace(/^the write to the backend did not succeed[.!]?$/i, "The agent did not receive it")
    .replace(/^the backend did not start[.!]?$/i, "The agent did not start");
  if (!plain) return "Not delivered. The agent did not receive it.";
  const sentence = plain.charAt(0).toUpperCase() + plain.slice(1);
  return `Not delivered. ${sentence}${/[.!?]$/.test(sentence) ? "" : "."}`;
}

export function refusalSentence(reason: PromptDeliveryRefusalReason, detail?: string | null): string {
  return detail?.trim() || REFUSAL_SENTENCES[reason] || "the agent could not receive the message";
}

/** What a message that was taken back before anything received it says about itself. The
 *  thread says it beside the message, and the rest line says it on its own. */
export const PROMPT_DISCARDED_SENTENCE = "discarded without being delivered";
export const AUTOMATIC_COMPACTION_NOT_CONFIRMED_SENTENCE = "context was not compacted";

/** A line in the thread that says what happened to a turn or a message, rather than
 *  anything anybody said. Every one of them is drawn the same way: a mark in its tone, a
 *  plain sentence a person can act on, and, when the backend said something more exact,
 *  that exact text beneath it, quieter, so nothing it said is lost.
 *
 *  `stopped` is a turn that ended before it finished, by the person's hand or with no
 *  ending recorded: not a problem, but more than a turn's ordinary metadata. */
export type TranscriptStatus = {
  tone: "error" | "warning" | "stopped" | "neutral";
  title: string;
  detail: string | null;
  /** What the person can do now, in plain words, when the product knows a real next step.
   *  It is said, not offered as a control: only things the person can actually do. */
  next?: string | null;
  /** v9 (7): the card's words when its one button says the rest (a rate limit: "The
   *  model's rate limit was reached. It resets in 41m."). */
  brief?: string | null;
  /** Whether the backend's own words are shown open. They are when the sentence above
   *  could not name a cause, so the words are the only explanation there is. */
  detailOpen?: boolean;
  /** The one real next step the status offers as a control, when there is one the person
   *  can take from the thread. "choose-model" opens the composer's model picker. */
  action?: "choose-model" | null;
};

/** The plain reason a turn failed, read from the backend's own words, and what the person
 *  can do about it. Only causes those words name are said; anything else is said as an
 *  error, and the words stay beneath. */
const TURN_FAILURE_CAUSES: readonly [RegExp, string, (said: string) => string, ("choose-model" | null)?][] = [
  [/rate[ _-]?limit|usage limit|quota|too many requests|\b429\b/i, "The turn stopped because the model's rate limit was reached.", rateLimitNextStep, "choose-model"],
  [/unauthori[sz]ed|authenticat|\b401\b|\bapi key\b|not signed in|sign[ -]?in/i, "The turn stopped because the provider would not accept the sign-in.", () => "Sign in to the provider again, then send a message."],
  [/disconnect|connection (?:reset|closed|refused|lost)|network|socket hang up|econnreset|timed out|timeout/i, "The turn stopped because the connection to the model dropped.", () => "Send a message to try again."],
  [/exited with code|exited unexpectedly|crashed|was killed|\bsignal\b|sigkill|sigterm/i, "The turn stopped because the agent's process exited.", () => "Send a message to start it again."]
];
const TURN_FAILURE_UNNAMED = "The turn stopped because of an error.";

/** When a limit lifts is the one next step a rate limit has. The provider says it relative
 *  to the failure ("resets in 41m"), so it is quoted as the provider's, never restated as
 *  a countdown from now. */
function rateLimitResetsWhen(said: string): string | null {
  return /\bresets? ((?:in|at) [^()\n;,]+?)\s*(?:\)|$|[;,\n]|\.\s)/i.exec(said)?.[1]?.trim() ?? null;
}
function rateLimitNextStep(said: string): string {
  const when = rateLimitResetsWhen(said);
  return when
    ? `The provider said the limit resets ${when}. Send a message after that, or choose another model.`
    : "Send a message once the limit resets, or choose another model.";
}

/** v9 (7): a rate-limited turn's card says the cause and when it lifts; its button
 *  ("Choose another model") and Details say the rest. */
export function rateLimitBrief(said: string): string {
  const when = rateLimitResetsWhen(said);
  return when ? `The model's rate limit was reached. It resets ${when}.` : "The model's rate limit was reached.";
}

export function turnFailureSentence(errorSummary: string | null): string {
  const said = errorSummary?.trim() ?? "";
  for (const [pattern, sentence] of TURN_FAILURE_CAUSES) if (pattern.test(said)) return sentence;
  return TURN_FAILURE_UNNAMED;
}

/** How a turn's ending is drawn in the thread, or null when it draws nothing. */
export function turnEndingStatus(
  ending: ConversationTurnEnding,
  errorSummary: string | null,
  /** How long the turn ran, when its head is known. A stopped turn then says it in its one
   *  line ("Stopped after 8m 45s"), and no head says it again above. */
  durationSeconds: number | null = null
): TranscriptStatus | null {
  if (ending === "failed") {
    const said = errorSummary?.trim() || null;
    const cause = TURN_FAILURE_CAUSES.find(([pattern]) => pattern.test(said ?? ""));
    return {
      tone: "error",
      title: cause?.[1] ?? TURN_FAILURE_UNNAMED,
      detail: said,
      next: cause ? cause[2](said ?? "") : "Send a message to try again.",
      action: cause?.[3] ?? null,
      brief: cause?.[3] === "choose-model" ? rateLimitBrief(said ?? "") : null,
      detailOpen: cause === undefined
    };
  }
  if (ending === "interrupted") {
    return { tone: "stopped", title: durationSeconds !== null && durationSeconds > 0 ? `Stopped after ${formatDuration(durationSeconds)}` : "Stopped before it finished", detail: null };
  }
  return null;
}

/** A status's reason in one short phrase, for the line "This turn failed · <reason>" or
 *  "Not delivered · <reason>": the brief when there is one, otherwise the cause the title
 *  names, without its lead-in and its full stop. */
export function statusReason(status: Pick<TranscriptStatus, "title" | "brief">): string {
  const said = (status.brief ?? status.title)
    .replace(/^Not delivered[.:]\s*/, "")
    .replace(/^The turn stopped because\s*/, "")
    .replace(/^of\s+/, "")
    .trim()
    .replace(/[.!?]$/, "");
  return said.charAt(0).toUpperCase() + said.slice(1);
}

/** A turn the record never wrote an ending for, in the same family. */
export const TURN_STOPPED_STATUS: TranscriptStatus = {
  tone: "stopped",
  title: "Stopped before it finished",
  detail: null
};

/** What the person can do about a message that was turned away, by why it was. A reason
 *  with nothing the person can do about it says nothing more. */
const STEER_REFUSED_NEXT_STEP = "Send it again with Queue, so it goes in after this turn.";
const REFUSAL_NEXT_STEPS: Partial<Record<PromptDeliveryRefusalReason, string>> = {
  model_resolution_failed: "Choose another model in the composer, then send it again.",
  backend_rejected_prompt: "Change the message, then send it again.",
  backend_did_not_start: "Send it again to retry, or choose another model in the composer.",
  session_did_not_load: "Send it again to retry.",
  write_to_backend_failed: "Send it again to retry.",
  no_running_turn_to_steer_into: "The turn had already ended. Send it again to start a new one.",
  backend_cannot_steer: STEER_REFUSED_NEXT_STEP,
  running_turn_changed_before_steer: STEER_REFUSED_NEXT_STEP,
  running_turn_cannot_accept_steer: STEER_REFUSED_NEXT_STEP,
  message_cannot_be_steered: STEER_REFUSED_NEXT_STEP,
  backend_rejected_steer: STEER_REFUSED_NEXT_STEP,
  remote_steer_not_delivered: STEER_REFUSED_NEXT_STEP,
  command_cannot_join_running_turn: "Send it again after this turn ends."
};

/** The refusals that sending the same message again can get past: the backend or the
 *  moment was the problem, not the message or the conversation. Under these the message
 *  offers Resend, and its next step names that button. */
const WHILE_A_TURN_RUNS = "Try again. While a turn is running, it waits for that turn to end.";
const RESEND_NEXT_STEPS: Partial<Record<PromptDeliveryRefusalReason, string>> = {
  model_resolution_failed: "Choose another model in the composer, then try again.",
  backend_did_not_start: "Try again, or choose another model in the composer first.",
  session_did_not_load: "Try again to retry.",
  write_to_backend_failed: "Try again to retry.",
  no_running_turn_to_steer_into: "The turn had already ended. Try again to start a new one.",
  backend_cannot_steer: WHILE_A_TURN_RUNS,
  running_turn_changed_before_steer: WHILE_A_TURN_RUNS,
  running_turn_cannot_accept_steer: WHILE_A_TURN_RUNS,
  message_cannot_be_steered: WHILE_A_TURN_RUNS,
  backend_rejected_steer: WHILE_A_TURN_RUNS,
  remote_steer_not_delivered: WHILE_A_TURN_RUNS,
  command_cannot_join_running_turn: WHILE_A_TURN_RUNS
};

/** Whether a message refused for this reason offers Resend. */
export function refusalOffersResend(reason: PromptDeliveryRefusalReason): boolean {
  return RESEND_NEXT_STEPS[reason] !== undefined;
}

/** What became of a message the person sent, under the message rather than inside it: the
 *  failure is the system's, and the words above it are still theirs. A refused message
 *  that offers Resend says so in its next step; one that cannot (its reason, or an
 *  attachment that cannot go out again) keeps the step that asks the person to send it. */
export function promptOutcomeStatus(
  row: { kind: "prompt_refused"; reason: PromptDeliveryRefusalReason; sentence: string } | { kind: "prompt_uncertain" | "prompt_discarded" },
  resendable = false
): TranscriptStatus {
  if (row.kind !== "prompt_refused") {
    return row.kind === "prompt_uncertain"
      ? { tone: "warning", title: AGENT_DID_NOT_CONFIRM, detail: null }
      : { tone: "neutral", title: "Discarded without being delivered", detail: null };
  }
  const plain = REFUSAL_SENTENCES[row.reason] ?? "the agent could not receive the message";
  return {
    tone: "error",
    title: messageNotDelivered(plain),
    detail: row.sentence.trim() !== "" && row.sentence !== plain ? row.sentence : null,
    next: (resendable ? RESEND_NEXT_STEPS[row.reason] : undefined) ?? REFUSAL_NEXT_STEPS[row.reason] ?? null,
    // Where the next step names another model, the callout offers it as a control.
    action: row.reason === "model_resolution_failed" || row.reason === "backend_did_not_start" ? "choose-model" : null
  };
}

const ASK_DEAD_SENTENCES: Record<PermissionAskDeadReason, string> = {
  turn_ended: "expired with the turn",
  no_ending_recorded: "expired — its turn stopped without an ending"
};

/** Why this ask can no longer be answered, in the words a person reads.
 *
 * The second one does not name a cause it cannot prove. What is known is that the turn
 * is not running and no ending was ever written for it — a server that went away mid-turn
 * leaves exactly that, and so does anything else that stops a process — so that, and not
 * a guess about which, is what it says.
 */
export function askDeadSentence(reason: PermissionAskDeadReason | null): string {
  return reason === null ? "expired with the turn" : ASK_DEAD_SENTENCES[reason];
}

/** The pane's own words for a turn whose ending the record will never contain. */
export const TURN_STOPPED_SENTENCE = "turn stopped without an ending";

// --- the thread, once the work is put in its place ------------------------------------------

export type ToolCallRow = Extract<TranscriptRow, { kind: "tool_call" }>;

/** A length of time, in the one format this pane says them in.
 *
 * Whole seconds throughout: the record keeps integer unix seconds, so a tenth of a second
 * is not a thing anybody here can know. Under a minute is just seconds; under an hour it is
 * minutes and seconds, with the seconds left off when there are none; from an hour it is
 * hours and minutes.
 */
export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  if (seconds >= 3600) return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return remainder === 0 ? `${minutes}m` : `${minutes}m ${remainder}s`;
}

/** How long a turn's work took. A turn too short to measure claims no length at all. */
export function workedSentence(durationSeconds: number | null): string {
  if (durationSeconds === null || durationSeconds <= 0) return "Worked";
  return `Worked for ${formatDuration(durationSeconds)}`;
}

/** Background work the agent started that outlived its turn, named by its own description. */
export function backgroundWorkSentence(taskDescriptions: readonly string[]): string {
  return `Background work running: ${taskDescriptions.join(", ")}`;
}

/** The background tasks a conversation lists: only while its agent works in the background,
 *  never while a turn runs or activity is unknown. */
export function backgroundTasksAfterTheTurn<T>(
  status: { activity: ConversationActivity | null; background_tasks: readonly T[] } | null | undefined
): readonly T[] {
  return status?.activity === 'background' ? status.background_tasks : [];
}

/** How far past the second the counter's tick is aimed.
 *
 * A timer asked for exactly the boundary can fire a hair before it, read the second it
 * has not quite reached, and show the same number twice — then skip one catching up.
 */
export const LIVE_COUNTER_TICK_MARGIN_MILLISECONDS = 20;

/** How long a turn has been running, in the whole seconds the counter says.
 *
 * One subtraction and one floor. Flooring the two instants separately — the clock to its
 * own second, the start to its own — is what made the number repeat and skip: the second
 * it crossed had nothing to do with the moment the turn began.
 */
export function elapsedSecondsSince(startedAtUnixMilliseconds: number, now: number): number {
  return Math.max(0, Math.floor((now - startedAtUnixMilliseconds) / 1_000));
}

/** How long until the counter's next tick, measured from the start rather than from now.
 *
 * Every wait is worked out from the instant the turn began, so the ticks land on that
 * instant's own seconds instead of the wall clock's. It also means nothing accumulates: a
 * tab whose timers were throttled while it was in the background comes back to the right
 * number rather than to the number of ticks it managed to fire.
 */
export function millisecondsUntilNextSecond(
  startedAtUnixMilliseconds: number,
  now: number
): number {
  const since = now - startedAtUnixMilliseconds;
  const pastTheSecond = ((since % 1_000) + 1_000) % 1_000;
  return 1_000 - pastTheSecond + LIVE_COUNTER_TICK_MARGIN_MILLISECONDS;
}

/** What a settled turn's fold holds in Focus: only what the turn said on the way to its
 *  answer. Focus never counts or opens tool calls; that work belongs to Full. */
export function earlierMessagesSentence(messageCount: number): string {
  return messageCount <= 0 ? "" : `${messageCount} earlier message${messageCount === 1 ? "" : "s"}`;
}

/** What the seam where the backend cut the thread says. */
export const CONTEXT_COMPACTED_SENTENCE = "Context compacted";

/** The label over a prompt bubble, or nothing when it would only say "you".
 *
 * The record keeps every sender exactly as it was written; this is about reading. Your
 * own messages do not need to be labelled as yours — anyone else's do, because who sent
 * a message is real information when it was not you.
 */
export function promptLabelFor(
  senderLabel: string,
  ownSenderLabel: string | null
): string | null {
  return ownSenderLabel !== null && senderLabel === ownSenderLabel ? null : senderLabel;
}

/** The ask that is waiting for a person right now, as the rows tell it.
 *
 * The snapshot answers this at the moment it was fetched. The rows answer it now, which
 * is what a pane following a live tail needs: an ask that has just been answered, or
 * whose turn has just ended, stops taking over the composer without another fetch.
 */
export function liveAskFrom(rows: readonly TranscriptRow[]): Extract<
  TranscriptRow,
  { kind: "permission_ask" }
> | null {
  for (let at = rows.length - 1; at >= 0; at -= 1) {
    const row = rows[at];
    if (row?.kind === "permission_ask" && row.state === "live") return row;
  }
  return null;
}

/** The structured question request currently waiting, reconstructed from durable rows. */
export function liveUserInputFrom(rows: readonly TranscriptRow[]): Extract<
  TranscriptRow,
  { kind: "user_input" }
> | null {
  for (let at = rows.length - 1; at >= 0; at -= 1) {
    const row = rows[at];
    if (row?.kind === "user_input" && row.state === "live") return row;
  }
  return null;
}

/** The words of a message, as a copy of it should hold them. Pictures and files are not
 *  words, so a message that is only those has nothing to copy and offers no copy. */
export function messageCopyText(content: readonly { piece: string; text?: string }[]): string {
  return content.flatMap(piece => piece.piece === "text" && typeof piece.text === "string" && piece.text.trim() ? [piece.text] : []).join("\n\n");
}

/** When a message was recorded, read the way a thread reads it: the time alone today,
 *  the day and time before that. Null when the record holds no time. */
export function messageTimeLabel(createdAtUnixSeconds: number | null | undefined, now: Date = new Date()): { short: string; full: string; iso: string } | null {
  if (typeof createdAtUnixSeconds !== "number" || !Number.isFinite(createdAtUnixSeconds) || createdAtUnixSeconds <= 0) return null;
  const at = new Date(createdAtUnixSeconds * 1000);
  const time = at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const sameDay = at.getFullYear() === now.getFullYear() && at.getMonth() === now.getMonth() && at.getDate() === now.getDate();
  const day = at.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
  return {
    short: sameDay ? time : `${day}, ${time}`,
    full: at.toLocaleString(undefined, { dateStyle: "full", timeStyle: "short" }),
    iso: at.toISOString()
  };
}

/** What the ask card above the composer is saying right now, as the transcript needs to
 *  know it. Given by the live conversation; absent, the card is taken to say nothing. */
export const ASK_CARD_CONTEXT = Symbol("conversation-ask-card");
export type AskCardReading = {
  /** Whether the card for this ask is showing that its availability on the machine is unknown. */
  saysAvailabilityUnknown(kind: "permission" | "user_input", id: string): boolean;
};

/** A live ask nobody has answered yet is shown once, by its card above the composer, and
 *  the turn head already says it waits. Its transcript row is the record, drawn once the
 *  ask is answered, saved, failed or dead. While the machine's activity is unknown the row
 *  stays, because it says so, unless the card is already saying the same. */
export function askShownByItsCard(
  row: { state: string; answerFate?: string | null },
  activityUncertain = false,
  cardSaysAvailabilityUnknown = false
): boolean {
  return row.state === "live" && !row.answerFate && (!activityUncertain || cardSaysAvailabilityUnknown);
}
