import { clientFetch } from "../clientIdentity";
import type { BackendScopeRequest } from "./modelResolutionWire";
import type { ProviderOptionDescriptor } from "../usage/contracts/model";
import type { BackendCardRefreshFailure } from "./backendCardLine";
export type { BackendScopeRequest, TicketBackendScope, DraftBackendScope } from "./modelResolutionWire";

import { mutationHeaders } from "../releaseMonitor";
import { RequestLimitError } from "../requestLimit/limit";
import { BACKEND_READ_LIMIT_MS, BACKEND_SIGN_IN_LIMIT_MS, BACKEND_UPDATE_LIMIT_MS } from "../requestLimit/config";
import { subscribeLive } from "../liveSocket";
import { DiagnosticExpiredError, isDiagnosticExpiry } from './diagnosticExpiry';
import type { CredentialRequestRowBody } from "./view/contracts";
/** The conversation system's HTTP wire, as the browser speaks it.
 *
 * Every shape here is exactly what `/api/conversation` serializes, and every call is a
 * thin one: it asks, it reads what came back, and it hands it over. Nothing here decides
 * anything — a refusal is a fate the caller renders, not an error thrown at it, because
 * the server already said a refused delivery is an answer rather than a broken request.
 *
 * Reading a conversation is two doors that fit together, so this module offers exactly
 * those two: the rows after a position, and a tail that replays those same rows and then
 * keeps going. Opening, reloading, and opening a second tab are all the same act.
 */

export const CONVERSATION_BASE = "/api/conversation";

/** The two things a tail carries, named so a reader never has to guess which it holds. */
export const COMMITTED_EVENT_STREAM_NAME = "conversation-event";
export const LIVE_FRAME_STREAM_NAME = "conversation-frame";

/** A backend instance id. The server's driver list says which ones it runs. */
export type ConversationBackendKey = string;

export type PromptDeliveryMode = "queue" | "send_now" | "steer";

export type PromptQueueReason =
  | "requested"
  | "attachment"
  | "run_change"
  | "steer_refused"
  | "command_needs_its_own_turn";

export type ConversationTurnEnding = "completed" | "failed" | "interrupted";
export type AutomaticCompactionResult = "not_compacted";

export type ToolCallStatus = "completed" | "failed";

export type PromptDeliveryRefusalReason =
  | "no_such_conversation"
  | "model_resolution_failed"
  | "backend_rejected_prompt"
  | "backend_did_not_start"
  | "session_did_not_load"
  | "write_to_backend_failed"
  | "no_running_turn_to_steer_into"
  | "backend_cannot_steer"
  | "running_turn_changed_before_steer"
  | "running_turn_cannot_accept_steer"
  | "message_cannot_be_steered"
  | "backend_rejected_steer"
  | "command_cannot_join_running_turn"
  | "remote_steer_not_delivered"
  // Home refused an owner message before it took custody. Its reason holds the sentence.
  | "refused_before_acceptance"
  | "recipient_unavailable"
  | "machine_unavailable"
  | "conversation_save_failed"
  | "home_restarted_before_acceptance"
  | "recipient_conversation_replaced";

/** What one message is made of: written words, pictures, and files.
 *
 * Nearly every message is one piece of written words, and that is what a message with
 * only words is: a run of one. A picture names a file the record kept, which
 * `conversationFileHref` turns into somewhere to fetch it from.
 */
export type MessagePiece =
  | { piece: "text"; text: string }
  | { piece: "image"; stored_file_id: string; media_type: string; file_name?: string; width?: number; height?: number }
  | {
      piece: "file";
      stored_file_id: string;
      media_type: string;
      file_name: string;
      byte_count: number;
      /** A picture's or video's size as the sender's browser showed it, when measured. */
      width?: number;
      height?: number;
    };

export type MessageContent = MessagePiece[];

/** A message payload as the record stores it, which is one of two shapes.
 *
 * A message that is only words is stored under `text`, exactly as every message was
 * before a message could be anything else — so nothing already recorded has to be
 * rewritten and an ordinary row never grows. Everything else is stored under `content`.
 */
export type StoredMessageContent = { text: string } | { content: MessagePiece[] };

export type Principal = {
  kind: "owner" | "chief" | "manager" | "ticket" | "unidentified";
  id: string;
};

type AddressedMessageFields = {
  sender?: Principal;
  recipient?: Principal;
};

/** Either stored shape, read as the pieces the message is made of.
 *
 * The one place in this browser that knows there are two shapes. Everything above it
 * holds a run of pieces and never asks which form the row was in.
 */
export function messageContentOf(payload: StoredMessageContent): MessagePiece[] {
  if ("content" in payload) return payload.content;
  return [{ piece: "text", text: payload.text }];
}

/** Everything a message says in words, for the places that can only hold words.
 *
 * The pieces that are not words are left out rather than described: a stand-in sentence
 * would read as something the sender wrote.
 */
export function messageContentText(
  content: readonly (MessagePiece | SentMessagePiece)[]
): string {
  return content
    .filter(
      (piece): piece is Extract<MessagePiece, { piece: "text" }> => piece.piece === "text"
    )
    .map((piece) => piece.text)
    .join("\n\n");
}

/** Where to fetch a file one of this conversation's messages carries. */
export function conversationFileHref(conversationId: string, storedFileId: string): string {
  return `${CONVERSATION_BASE}/conversations/${encodeURIComponent(conversationId)}`
    + `/files/${encodeURIComponent(storedFileId)}`;
}

/** Where one step of the agent's plan has got to. */
export type PlanEntryStatus = "pending" | "in_progress" | "completed";

export type PlanEntry = { text: string; status: PlanEntryStatus };

export type PermissionAskOption = {
  option_id: string;
  label: string;
  option_kind: string;
};

export type AnswerFate = "applied" | "saved" | "refused";

export type PendingPermissionAsk = {
  ask_id: string;
  title: string;
  detail: string | null;
  options: PermissionAskOption[];
};

export type UserInputOption = {
  label: string;
  description: string;
};

export type UserInputQuestion = {
  question_id: string;
  header: string;
  question: string;
  options: UserInputOption[];
  multi_select: boolean;
  allow_other: boolean;
};

/** Upload pieces belong to the question whose free-text answer receives their file references. */
export type UserInputAttachment = Extract<SentMessagePiece, { piece: "image" | "file" | "attachment_upload" | "video_upload" }>;
export type UserInputAnswers = Record<string, { answers: string[]; attachments?: UserInputAttachment[] }>;
/** Stored answers refer to managed files rather than browser upload bytes. */
export type RecordedUserInputAnswers = Record<string, { answers: string[]; attachments?: MessagePiece[] }>;

export type PendingUserInput = {
  request_id: string;
  questions: UserInputQuestion[];
};

export type ComposerCatalogEntryKind = "command" | "skill" | "app" | "plugin";

/** One typed text shortcut. Display text can include its trigger but does not need to. */
export type ComposerCatalogEntry = {
  kind: ComposerCatalogEntryKind;
  display_text: string;
  insertion_text: string;
  description: string;
  argument_hint: string | null;
};

export type HeldPrompt = StoredMessageContent & {
  requested_mode?: PromptDeliveryMode;
  held_prompt_id: string;
  sender_message_id?: string | null;
  sender_label: string;
  sent_at_unix_milliseconds: number;
  sender?: Principal | null;
  recipient?: Principal | null;
  queue_reason: PromptQueueReason;
  delivery_uncertain?: boolean;
};

/** A message home accepted that this conversation has not placed yet. It has no queue
 *  place and no held-prompt actions; its prompt row replaces it when it lands. */
export type PendingMessage = StoredMessageContent & {
  sender_message_id: string;
  requested_mode: PromptDeliveryMode;
  sender_label: string;
  sender: Principal | null;
  recipient: Principal | null;
  sent_at_unix_milliseconds: number | null;
};

/** What a conversation is, what it is doing, and what it is waiting on. */
export type ConversationView = {
  machine_id?: string;
  conversation_id: string;
  backend_key: ConversationBackendKey;
  supports_steer: boolean;
  model: string | null;
  reasoning_effort: string | null;
  workspace_folder: string | null;
  workspace_path_policy?: "home_relative" | "absolute" | "executor_default";
  access: string;
  latest_sequence: number;
  owner_read_through_sequence: number;
  is_running: boolean;
  /** Why messages wait for the conversation's machine, such as "Waiting for Mac 1". */
  machine_waiting_reason?: string | null;
  held_prompts: HeldPrompt[];
  pending_messages: PendingMessage[];
  pending_permission_ask: PendingPermissionAsk | null;
  pending_user_input: PendingUserInput | null;
};

/** One earlier conversation of the same owner, as the record lists it.
 *
 * A screen that keeps more than one conversation for the same thing hands these to the
 * pane, which offers them beside its own actions. Only the id and when it started are
 * needed to name one and to open it, so that is all this carries: the pane never learns
 * whose conversations these are. */
export type PastConversation = {
  conversation_id: string;
  created_at: number;
};

type Row<Kind extends string, Payload> = {
  conversation_id: string;
  sequence: number;
  kind: Kind;
  payload: Payload;
  created_at: number;
};

/** The sender's own two facts about a message it sent.
 *
 * The id is how a sender recognises its own message when the record hands it back: this
 * browser draws a message the moment Enter is pressed, and the id is what says that the
 * copy it drew and this row are the same message. The instant is when the person pressed
 * send, in unix milliseconds by this browser's clock — which is where a turn's clock
 * starts, and is not the same thing as ``created_at``, the whole second the row was
 * written in. Both are absent when nobody minted them — a message sent from anywhere
 * other than a browser has neither, and every row already in a record predates them. */
type SenderMintedPromptFields = {
  sender_message_id?: string;
  sent_at_unix_milliseconds?: number;
};

export type ConversationEvent =
  | Row<"agent_turn_started", { turn_number: number; reason: string }>
  | Row<"background_task_started", { task_id: string; task_description: string }>
  | Row<"background_task_ended", { task_id: string; task_description: string; task_status: string }>
  | Row<
      "prompt",
      StoredMessageContent & {
        sender_label: string;
        mode: PromptDeliveryMode;
        reconciles_sequence?: number;
      } & SenderMintedPromptFields
        & AddressedMessageFields
    >
  | Row<
      "prompt_delivery_refused",
      StoredMessageContent & {
        sender_label: string;
        mode: PromptDeliveryMode;
        refusal_reason: PromptDeliveryRefusalReason;
        refusal_detail?: string | null;
        sender_message_id?: string;
      } & AddressedMessageFields
    >
  | Row<
      "prompt_delivery_uncertain",
      StoredMessageContent & {
        sender_label: string;
        mode: PromptDeliveryMode;
        sender_message_id?: string;
      } & AddressedMessageFields
    >
  | Row<
      "prompt_discarded",
      StoredMessageContent & { sender_label: string; sender_message_id?: string; suppression_reason?: string | null }
        & AddressedMessageFields
    >
  | Row<
      "message_to_owner",
      StoredMessageContent & {
        sender_label: string;
        sender: Principal;
        recipient: Principal;
      } & SenderMintedPromptFields
    >
  | Row<"agent_message", StoredMessageContent>
  | Row<
      "tool_call_started",
      { tool_call_id: string; title: string; tool_kind: string; detail: string | null }
    >
  | Row<
      "tool_call_finished",
      {
        tool_call_id: string;
        tool_call_status: ToolCallStatus;
        /** What the tool printed, capped by the server. A row that says it was capped
         *  holds the start of the output, and the rest is fetched by the row's own
         *  sequence when a reader opens the fold. */
        detail: string | null;
        detail_capped?: boolean;
      }
    >
  | Row<
      "permission_asked",
      { ask_id: string; title: string; detail: string | null; reason?: string | null; options: PermissionAskOption[] }
    >
  | Row<"permission_answered", { ask_id: string; option_id: string; fate?: AnswerFate; answer_id?: string | null }>
  | Row<"answer_applied", { answer_id: string }>
  | Row<
      "user_input_requested",
      { request_id: string; questions: UserInputQuestion[] }
    >
  | Row<
      "user_input_answered",
      { request_id: string; answers: RecordedUserInputAnswers; fate?: AnswerFate; answer_id?: string | null }
    >
  | Row<"user_input_failed", { request_id: string; detail: string }>
  | Row<'credential_request', { request: import('./view/contracts').CredentialRequestRowBody }>
  | Row<"model_changed", { model: string | null; reasoning_effort: string | null }>
  /** What a turn has cost, as its backend counts it. Every field is absent when the
   *  backend did not say — never zero, because a backend silent about cached tokens has
   *  not said there were none. Only claude reports money. */
  | Row<
      "token_usage",
      {
        input_tokens?: number;
        output_tokens?: number;
        cached_input_tokens?: number;
        cost_usd?: number;
      }
    >
  /** The backend summarised what came before and dropped it. No payload: that it
   *  happened, and where, is the whole of it. */
  | Row<"context_compacted", Record<string, never>>
  /** The backend's own answer to a slash command, such as a refused or inspected goal.
   *  Nothing streams it, so this row is the only place it is shown. */
  | Row<"command_reply", { reply_text: string }>
  | Row<"safety_check_refused", { tool_call_id: string; tool_name: string; reason: string | null }>
  | Row<"system_notice", { notice_text: string }>
  /** The agent in this chat created a Ticket. */
  | Row<"ticket_created", { ticket_id: string; title: string }>
  /** The agent in this chat filed a proposal, or approved or sent one back. */
  | Row<"proposal_filed", { ticket_id: string; ticket_title: string; field_label: string }>
  | Row<"proposal_decided", { ticket_id: string; ticket_title: string; field_label: string; decision: "approve" | "send_back" }>
  /** The agent's plan as it stands now. Each row is the whole plan, not a change to it,
   *  so the newest one is the plan and the ones before it are history. */
  | Row<"plan_updated", { entries: PlanEntry[] }>
  | Row<
      "turn_ended",
      {
        ending: ConversationTurnEnding;
        error_summary: string | null;
        automatic_compaction_result?: AutomaticCompactionResult;
      }
    >;

export type ConversationEventKind = ConversationEvent["kind"];

/** Half-finished output. Shown and then forgotten; never a row.
 *
 * ``model_thinking`` carries nothing on purpose. Private reasoning is not stored and is
 * not shown, so the only thing this frame says is that the model was thinking just now —
 * which is enough to tell a person the silence is not a stall. A backend may send none of
 * these on a turn, or none ever, and the pane reads the same either way.
 */
export type ConversationLiveFrame =
  | { frame: "agent_message_delta"; text_delta: string }
  | { frame: "tool_call_progress"; tool_call_id: string; detail: string }
  | { frame: "model_thinking" }
  | { frame: "held_prompts_changed" };

/** A send answers at acceptance with ``accepted``: home holds the message, and its outcome
 * comes later under the same message ID. An owner send route names that ID; a recap request
 * names none. A repeat of a settled send, and an older home, answer with the other fates. */
export type PromptDeliveryFate =
  | { fate: "accepted"; message_id?: string }
  | { fate: "started" }
  | { fate: "queued"; queue_position: number }
  | { fate: "injected" }
  | { fate: "refused"; refusal_reason: PromptDeliveryRefusalReason; reason?: string | null }
  | { fate: "uncertain" }
  | { fate: "suppressed"; reason: string };

export type HeldPromptPromotionResult =
  | { promoted: false }
  | ({ promoted: true } & (
      | { fate: "started" }
      | { fate: "injected" }
      | { fate: "refused"; refusal_reason: PromptDeliveryRefusalReason }
      | { fate: "uncertain" }
      | { fate: "suppressed"; reason: string }
    ));

export type BackendIdentity = {
  status: "authenticated" | "unauthenticated" | "unknown";
  account_label: string | null;
  detail: string | null;
  login_command: string | null;
};

export type BackendModel = {
  model_id: string;
  display_name: string | null;
  /** Provider-owned variant and its current concrete model. */
  selected_variant?: string | null;
  version?: number[];
  resolved_model_id?: string | null;
  /** A failed catalogue refresh can leave a last known-good model available. */
  /** Disabled models remain visible on Backends, but no picker offers them for a run. */
  enabled: boolean;
  /** What this model really is, when the name alone does not say — an alias and the
   *  version it reaches, for instance. Optional: a catalog that offers none is read the
   *  same way as one that has not started offering them yet. */
  detail?: string | null;
  /** Per-model metadata. Null or absent means unknown; an empty list is known empty. */
  reasoning_effort_options?: string[] | null;
  /** The model's options; reasoning effort is the select descriptor whose role is
   *  "reasoning". The server always sends it: [] when the model offers none. */
  option_descriptors?: ProviderOptionDescriptor[];
  /** A readable name for resolved_model_id, or null when the server has none to give. */
  resolved_display_name?: string | null;
};

export type BackendUpdateAdvisory = {
  install_method: string;
  update_command: string | null;
  latest_version: string | null;
  update_available: boolean;
  detail: string;
};

export type BackendSnapshot = {
  machine_agent_name?: string | null;
  backend_key: ConversationBackendKey;
  installed: boolean;
  executable_path: string | null;
  version: string | null;
  identity: BackendIdentity | null;
  available_models: BackendModel[];
  reasoning_effort_options: string[];
  /** The concrete model this backend runs when nobody names one. Optional: a catalog
   *  that has not said yet is read as absence, never as a word called "default". */
  default_model_id?: string | null;
  /** The same for reasoning effort. Some backends genuinely name none. */
  default_reasoning_effort?: string | null;
  cached_usage: BackendCachedUsage | null;
  update_advisory: BackendUpdateAdvisory | null;
  diagnoses: string[];
  /** When the machine last answered for this card. Null: not since Panels kept the time. */
  read_at?: string | null;
  /** The last read since then that the machine did not answer. The card is older. */
  refresh_failure?: BackendCardRefreshFailure | null;
  /** Panels can sign this backend in. The server always sends it. */
  can_sign_in?: boolean;
  /** This backend reports allowance usage. The server always sends it. */
  reports_allowance_usage?: boolean;
};

export type BackendUpdateResult = {
  outcome: "succeeded" | "unchanged" | "failed";
  detail: string;
  output_tail: string;
};

export type BackendUsageWindow = {
  kind: "five_hour" | "seven_day";
  used_percent: number;
  /** Whole percentage left for display. */
  remaining_percent: number;
  resets_at: string;
  /** The model or family the provider names for this window. Null: the whole account. */
  model_id: string | null;
  /** The catalog models this window covers. */
  model_ids: string[];
};

/** The account this machine signs in to, from the same reading as the Usage page. */
export type BackendCachedUsage = {
  /** Null: the account has no figures yet. */
  observed_at: string | null;
  windows: BackendUsageWindow[];
  /** A refresh is asking for this account now. */
  checking: boolean;
  /** Every machine's newest refresh for this account failed. */
  failure: import("../usage/usageAccounts").UsageAccountFailure | null;
};

export type BackendModelEnablementResult = {
  backend_key: ConversationBackendKey;
  model_id: string;
  enabled: boolean;
};

/** A piece as it is sent, which is the one shape that carries bytes.
 *
 * A picture goes out with its own bytes, base64, riding with the message it belongs to.
 * The server keeps them and the record names what it kept, so `data` is written here and
 * is never read back: what comes back names a file instead.
 */
export type SentMessagePiece =
  | { piece: "text"; text: string }
  | { piece: "image"; data: string; media_type: string; file_name?: string }
  | { piece: "file"; data: string; media_type: string; file_name: string }
  | { piece: "video_upload"; upload_id: string; width?: number; height?: number }
  | { piece: "attachment_upload"; upload_id: string; width?: number; height?: number };

export type SendPromptBody = {
  content: SentMessagePiece[];
  sender_label: string;
  mode: PromptDeliveryMode;
  model_change?: string;
  reasoning_effort_change?: string;
} & SenderMintedPromptFields;

/** A message to an owner — a Ticket's worker, or the Chief — rather than to a conversation.
 *
 * `conversation_id` is which conversation this is for, and absent says the sender has none:
 * this message is what brings one into being. The three values say what it runs under, and
 * to a conversation that does not exist yet they are what to create it on.
 */
export type OwnerSendBody = {
  owner_read_through_sequence?: number;
  conversation_id: string | null;
  /** The owner's pick: backend_key, model and reasoning_effort come together or not at all.
   *  A null effort is the model's default. With none, nothing changes. */
  backend_key?: string;
  model?: string;
  reasoning_effort?: string | null;
  /** Ticket model intent only; omitted preserves historical classification. */
  content: SentMessagePiece[];
  sender_label: string;
  mode: PromptDeliveryMode;
  /** A resend of a refused message: that row's sequence, so the refused bubble folds away
   *  once this prompt is recorded. */
  reconciles_sequence?: number;
} & SenderMintedPromptFields;

/** What a conversation started for an owner right now would run on.
 *
 * The owner's own door answers it — a Ticket's worker from its Worker type and whatever
 * that Ticket last ran on, the Chief from its managed settings — and it is answered by the
 * same resolve that will create the conversation, so what a panel shows before anybody
 * types is what typing gets. The three fields are the conversation view's own, because
 * they are the same three values read one moment earlier.
 *
 * A null effort is a model that takes none. A null model is different: nothing the server
 * answers with has one, because a start has to name a model and these are the values a
 * start would use. It is left expressible for the one owner that is not the server — the
 * dev page, which answers out of its own form and has nothing to name when the backend it
 * is on reported no catalogue. A start on that is refused rather than guessed at.
 */
export type ConversationStartValues = {
  machine_id?: string;
  workspace_folder?: string | null;
  workspace_path_policy?: "home_relative" | "absolute" | "executor_default";
  backend_key: ConversationBackendKey;
  model: string | null;
  reasoning_effort: string | null;
};

/** What happened to a message, and which conversation it happened in.
 *
 * The id is null when a message that was to make a conversation did not land: there is no
 * conversation then, so there is nothing to open and nothing to hold on to.
 */
export type DeliveredMessage = PromptDeliveryFate & { conversation_id: string | null };

/** What later happened to an accepted owner message, read by its message ID. ``pending`` is
 * accepted and not settled yet, which includes a message the recipient is holding. */
export type OwnerSendOutcome = {
  message_id: string;
  conversation_id: string | null;
  outcome: "pending" | "delivered" | "refused" | "discarded" | "uncertain";
  refusal_reason: PromptDeliveryRefusalReason | null;
  reason: string | null;
};

/** A request the server answered with a refusal of the request itself.
 *
 * The conversation routes raise FastAPI's own errors, so what comes back is a `detail`
 * sentence rather than the planner error envelope. That sentence is the whole message
 * the server meant to send, so it is what this carries.
 */
export class ConversationWireError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ConversationWireError";
    this.status = status;
  }
}

/** Private owner submission. Error text never includes the submitted request body. */
export class CredentialRequestWireError extends Error {
  constructor(message: string, readonly stale: boolean) { super(message); this.name = 'CredentialRequestWireError'; }
}

export async function mutateCredentialRequest(
  requestId: string,
  action: 'save' | 'reject' | 'review' | 'retry-delivery',
  body?: { name: string; value: string | Record<string, string>; expected_revision: number | null }
): Promise<import('./view/contracts').CredentialRequestRowBody> {
  let response: Response;
  try {
    response = await clientFetch(`/api/credentials/requests/${encodeURIComponent(requestId)}/${action}`, {
      method: 'POST', ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    });
  } catch (error) {
    // No answer is not a refusal: the server can still save the value.
    if (error instanceof RequestLimitError) throw new CredentialRequestWireError('The server did not answer in time. Check the conversation before another attempt.', false);
    throw new CredentialRequestWireError('The server could not be reached.', false);
  }
  if (!response.ok) {
    let code: unknown;
    try { code = (await response.json()).error?.code; } catch { /* Never echo arbitrary server payloads into this private form. */ }
    throw new CredentialRequestWireError(
      action === 'save' ? 'Could not save. Try again.' : 'The request could not be completed. Try again.',
      response.status === 409 && code === 'stale_claim'
    );
  }
  try { return await response.json(); }
  catch { throw new CredentialRequestWireError('The result could not be read. Check the conversation before another attempt.', false); }
}

async function request<T>(path: string, init?: RequestInit, limitMs?: number): Promise<T> {
  if (init?.method && !["GET", "HEAD", "OPTIONS"].includes(init.method.toUpperCase())) {
    init = { ...init, headers: await mutationHeaders(init.headers) };
  }
  let response: Response;
  let raw: string;
  try {
    response = await clientFetch(`${CONVERSATION_BASE}${path}`, init, limitMs);
    raw = await response.text();
  } catch (error) {
    if (error instanceof RequestLimitError) throw new ConversationWireError(error.message, 0);
    throw new ConversationWireError("The server could not be reached.", 0);
  }
  if (response.ok) {
    if (raw === "") return {} as T;
    try {
      return JSON.parse(raw) as T;
    } catch {
      throw new ConversationWireError("The server sent something that is not JSON.", response.status);
    }
  }
  if (isDiagnosticExpiry(raw)) throw new DiagnosticExpiredError();
  throw new ConversationWireError(detailSentence(raw, response.status), response.status);
}

function detailSentence(raw: string, status: number): string {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && "detail" in parsed) {
      const detail = (parsed as { detail: unknown }).detail;
      if (typeof detail === "string" && detail !== "") return detail;
    }
    // Routes that raise a planner error answer in its envelope, `{error: {message}}`. Its
    // message is the sentence the server meant to send, so it is read the same way.
    if (parsed && typeof parsed === "object" && "error" in parsed) {
      const error = (parsed as { error: unknown }).error;
      const message = error && typeof error === "object" && "message" in error ? (error as { message: unknown }).message : null;
      if (typeof message === "string" && message !== "") return message;
    }
  } catch {
    // Not JSON. The status is all the server said.
  }
  return `The server answered ${status}.`;
}

function postJson(body: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  };
}

/** Reads asked for in the current task, by conversation. */
const readsThisTask = new Map<string, Promise<ConversationView>>();

/** The conversation's record.
 *
 * Callers that ask in the same task share one request. Parts of a screen that mount together
 * each ask for the record, and before this the Review screen read one conversation four times
 * for one click. No answer can arrive within one task, so a shared answer is never older than
 * the question of any caller. A caller in a later task sends its own request. */
export function readConversation(conversationId: string): Promise<ConversationView> {
  let read = readsThisTask.get(conversationId);
  if (!read) {
    read = request<ConversationView>(`/conversations/${encodeURIComponent(conversationId)}`);
    if (readsThisTask.size === 0) setTimeout(() => readsThisTask.clear(), 0);
    readsThisTask.set(conversationId, read);
  }
  // Each caller gets its own copy, so one caller's changes never reach another.
  return read.then(view => structuredClone(view));
}

/** The composer's typeahead menu, which is read on its own occasions.
 *
 * It used to arrive inside the record, where it was 97.4% of it - 66 KB of commands and
 * skills against about 950 bytes of conversation - and the record is re-read every time
 * the conversation gains a row. Watching an agent work for seventy seconds sent the same
 * closed menu 68 times. */
export async function readComposerCatalog(
  conversationId: string
): Promise<ComposerCatalogEntry[]> {
  const answer = await request<{ composer_catalog: ComposerCatalogEntry[] }>(
    `/conversations/${encodeURIComponent(conversationId)}/composer-catalog`
  );
  return answer.composer_catalog;
}

export async function advanceOwnerRead(
  conversationId: string,
  throughSequence: number
): Promise<number> {
  const answer = await request<{ owner_read_through_sequence: number }>(
    `/conversations/${encodeURIComponent(conversationId)}/owner-read`,
    postJson({ through_sequence: throughSequence })
  );
  return answer.owner_read_through_sequence;
}

export async function readEventsAfter(
  conversationId: string,
  after: number
): Promise<ConversationEvent[]> {
  const answer = await request<{ events: ConversationEvent[] }>(
    `/conversations/${encodeURIComponent(conversationId)}/events?after=${after}`
  );
  return answer.events;
}

/** The whole output of one finished tool call, which an open does not carry. */
export async function readToolCallDetail(
  conversationId: string,
  sequence: number,
  signal?: AbortSignal
): Promise<string | null> {
  const answer = await request<{ detail: string | null }>(
    `/conversations/${encodeURIComponent(conversationId)}/events/${sequence}/detail`, {signal}
  );
  return answer.detail;
}

export async function interruptConversation(conversationId: string): Promise<void> {
  await request<Record<string, never>>(
    `/conversations/${encodeURIComponent(conversationId)}/interrupt`,
    { method: "POST" }
  );
}

export async function killConversation(conversationId: string): Promise<void> {
  await request<Record<string, never>>(
    `/conversations/${encodeURIComponent(conversationId)}/kill`,
    { method: "POST" }
  );
}

export function answerPermissionAsk(
  conversationId: string,
  askId: string,
  optionId: string
): Promise<{ fate: AnswerFate }> {
  return request<{ fate: AnswerFate }>(
    `/conversations/${encodeURIComponent(conversationId)}/permission-answers`,
    postJson({ ask_id: askId, option_id: optionId })
  );
}

export async function answerUserInput(
  conversationId: string,
  requestId: string,
  answers: UserInputAnswers
): Promise<{ fate: AnswerFate }> {
  // The same answer draft keeps its identity across a lost response and retry.
  const identity = JSON.stringify([conversationId, requestId, Object.entries(answers).sort(([left], [right]) => left.localeCompare(right))]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
  const operationId = `answer-${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  return request<{ fate: AnswerFate }>(
    `/conversations/${encodeURIComponent(conversationId)}/user-input-answers`,
    postJson({ request_id: requestId, answers, operation_id: operationId })
  );
}

/** Throw away one message that is waiting, by the name this browser gave it.
 *
 * A false is an ordinary answer: a held message runs the moment the agent frees up, so
 * the one being cancelled may already have gone.
 */
export function discardHeldPrompt(
  conversationId: string,
  senderMessageId: string,
  /** The person took the message back into the composer to edit it: the record keeps no
   *  "Discarded" row for it. */
  forEdit = false
): Promise<{ discarded: boolean }> {
  return request<{ discarded: boolean }>(
    `/conversations/${encodeURIComponent(conversationId)}`
      + `/held-prompts/${encodeURIComponent(senderMessageId)}${forEdit ? "?for=edit" : ""}`,
    { method: "DELETE" }
  );
}

export function promoteHeldPrompt(
  conversationId: string,
  heldPromptId: string,
  mode: "send_now" | "steer"
): Promise<HeldPromptPromotionResult> {
  return request<HeldPromptPromotionResult>(
    `/conversations/${encodeURIComponent(conversationId)}`
      + `/held-prompts/${encodeURIComponent(heldPromptId)}/promote`,
    postJson({ mode })
  );
}

export async function readScopedBackends(
  selection: BackendScopeRequest, refresh = false
): Promise<BackendSnapshot[]> {
  const answer = await request<{backends: BackendSnapshot[]}>(
    `/backends${refresh ? "?refresh=true" : ""}`, postJson({ ticket_id: selection.ticket_id }), BACKEND_READ_LIMIT_MS
  );
  return answer.backends;
}

export function backendMachinePath(path: string, machineId?: string): string {
  return machineId === undefined ? path : `${path}${path.includes("?") ? "&" : "?"}machine_id=${encodeURIComponent(machineId)}`;
}

export async function readBackends(refresh = false, machineId?: string): Promise<BackendSnapshot[]> {
  const answer = await request<{ backends: BackendSnapshot[] }>(
    backendMachinePath(`/backends${refresh ? "?refresh=true" : ""}`, machineId), undefined, BACKEND_READ_LIMIT_MS
  );
  return answer.backends;
}

export function updateBackend(
  backendKey: ConversationBackendKey,
  machineId?: string
): Promise<BackendUpdateResult> {
  return request<BackendUpdateResult>(backendMachinePath(`/backends/${encodeURIComponent(backendKey)}/update`, machineId), {
    method: "POST"
  }, BACKEND_UPDATE_LIMIT_MS);
}

export type BackendSignInState =
  | "pending"
  | "awaiting_return_url"
  | "confirmed"
  | "unconfirmed"
  | "ended";

export type BackendSignIn = {
  session_id: string;
  state: BackendSignInState;
  /** Present only while in progress. A finished sign-in has no use for the code. */
  verification_url: string | null;
  user_code: string | null;
  started_at: string;
  deadline_at: string;
  detail: string | null;
  account_label: string | null;
};

export function startBackendSignIn(
  backendKey: ConversationBackendKey,
  machineId?: string
): Promise<{ sign_in: BackendSignIn }> {
  return request<{ sign_in: BackendSignIn }>(
    backendMachinePath(`/backends/${encodeURIComponent(backendKey)}/sign-in`, machineId),
    { method: "POST" }, BACKEND_SIGN_IN_LIMIT_MS
  );
}

export function readBackendSignIn(
  backendKey: ConversationBackendKey,
  machineId?: string
): Promise<{ sign_in: BackendSignIn | null }> {
  return request<{ sign_in: BackendSignIn | null }>(
    backendMachinePath(`/backends/${encodeURIComponent(backendKey)}/sign-in`, machineId)
  );
}

export function cancelBackendSignIn(
  backendKey: ConversationBackendKey,
  sessionId: string,
  machineId?: string
): Promise<{ sign_in: BackendSignIn }> {
  return request<{ sign_in: BackendSignIn }>(
    backendMachinePath(`/backends/${encodeURIComponent(backendKey)}/sign-in/${encodeURIComponent(sessionId)}`, machineId),
    { method: "DELETE" }
  );
}

/** Hand a sign-in waiting for its browser return address the address the browser ended on.
 *  The server refuses a session that is not the one in force. */
export function submitBackendSignInReturnUrl(
  backendKey: ConversationBackendKey,
  sessionId: string,
  returnUrl: string,
  machineId?: string
): Promise<{ sign_in: BackendSignIn }> {
  return request<{ sign_in: BackendSignIn }>(
    backendMachinePath(`/backends/${encodeURIComponent(backendKey)}/sign-in/${encodeURIComponent(sessionId)}/return-url`, machineId),
    postJson({ return_url: returnUrl }), BACKEND_SIGN_IN_LIMIT_MS
  );
}

export function setBackendModelEnabled(
  backendKey: ConversationBackendKey,
  modelId: string,
  enabled: boolean
): Promise<BackendModelEnablementResult> {
  return request<BackendModelEnablementResult>(
    `/backends/${encodeURIComponent(backendKey)}/models/${encodeURIComponent(modelId)}/enablement`,
    { ...postJson({ enabled }), method: "PUT" }
  );
}

export type ConversationTailHandlers = {
  onCommittedEvent: (event: ConversationEvent) => void;
  onLiveFrame: (frame: ConversationLiveFrame) => void;
  /** The tail ended. `dropped` is true when the socket went, which the connection card reports. */
  onTrouble: (dropped: boolean) => void;
};

/** Open the live tail from a position and return the way to close it.
 *
 * A tail that ends, for any reason, is closed and reported: reconnecting is a fetch from where
 * the reader actually got to, followed by a fresh tail, and that is the caller's business
 * rather than this one's. Resuming from the position this tail opened at would replay the
 * whole conversation over again.
 */
export function openConversationTail(
  conversationId: string,
  after: number,
  handlers: ConversationTailHandlers
): () => void {
  let closed = false;
  const stop = subscribeLive(
    { kind: "conversation_events", conversationId, params: { after: String(after) } },
    {
      frame: (event, data) => {
        if (event === COMMITTED_EVENT_STREAM_NAME) handlers.onCommittedEvent(data as ConversationEvent);
        else if (event === LIVE_FRAME_STREAM_NAME) handlers.onLiveFrame(data as ConversationLiveFrame);
      },
      lost: (loss) => {
        if (closed) return;
        closed = true;
        handlers.onTrouble(loss === "dropped");
      }
    }
  );
  return () => {
    closed = true;
    stop();
  };
}
