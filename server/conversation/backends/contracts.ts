import type { ExecutorCancellation } from '../cancellations.ts';
/**
 * Backend children report facts. The core owns delivery and queue semantics.
 *
 * Every backend error carries the backend's own error text in `message` and the original
 * error as the standard `cause`. A failed turn carries that text in `error_summary`. The
 * core records the text with the refusal or the failed turn, and logs it once.
 *
 * Event rules every child keeps:
 * 1. Every in-turn event carries its `TurnToken`. Only `VendorSessionCursorRebound`,
 *    `ComposerCatalogReported`, `SystemNoticeReported`, `BackgroundTaskStarted`, `BackgroundTaskEnded`,
 *    `NativeTimersReported`, `AgentTurnStarted` and `BackendStreamEnded` carry null.
 * 2. Every accepted `write_prompt` and agent-started turn produces exactly one `TurnEnded` for its token.
 *    `start_agent_turn` returns a core-owned token, or null when another turn owns the conversation.
 * 3. Live deltas (`AgentMessageDelta`, `ModelThinkingHappened`, `ToolCallProgress`) are never
 *    stored. Facts are stored.
 * 4. `TurnEnded.child_disposition` says whether the child can take another prompt. A driver says
 *    `broken` when its wire or process has ended. The core retires a broken local child at turn
 *    end. A `child_disposition` other than `'broken'` reads as `'reusable'`. The wire schema does
 *    not check this field.
 * 5. An ask is answerable only through the child that raised it.
 * 6. `ToolCallStarted.tool_kind` is one of `TOOL_KINDS`. The raw tool name stays in `title`.
 *    Readers accept any string, because stored rows keep old values.
 */
import type {
  AnswerFate,
  ComposerCatalogEntry,
  PromptDeliveryMode,
  PromptDeliveryRefusalReason,
  ResolvedConversationStart,
} from '../contracts.ts';
import type {
  ConversationTurnEnding,
  PermissionAskOption,
  PlanEntry,
  ToolCallStatus,
  UserInputAnswer,
  UserInputQuestion,
} from '../events.ts';
import type { MessageContent } from '../message_content.ts';
import type { SelectionChange } from '../logic/run_choice.ts';
import type { ConversationMessageFiles } from '../message_files.ts';
import type { StopOptions } from '../../lifecycle/contracts.ts';
import type { TurnToken as WireTurnToken } from '../../executor/wire.generated.ts';
import type { ChildCommand as WireChildCommand } from '../../executor/wire.generated.ts';
import type { LocalChildIdentity } from '../local_child_contracts.ts';
export interface TurnToken {
  readonly conversation_id: string;
  readonly turn_number: number;
}
export interface ChildReference {
  readonly executor_incarnation: string;
  readonly child_id: string;
  readonly conversation_id: string;
}
export class BackendAdapterError extends Error {}
export class BackendSpawnFailed extends BackendAdapterError {}
export class BackendInitializationTimeout extends BackendSpawnFailed {}
export class SessionLoadFailed extends BackendAdapterError {}
/** Only a check that ran and rejected continuity raises this error. */
export class SessionContinuityFailed extends SessionLoadFailed {}
export class PromptWriteRefused extends BackendAdapterError {}
export class PromptWriteFailed extends BackendAdapterError {}
export class RemoteCommandUncertain extends PromptWriteFailed {}
export class DeliveryCancelled extends Error {}
export class BackendPromptRejected extends BackendAdapterError {}
export class PermissionAnswerWriteFailed extends BackendAdapterError {}
export class UserInputAnswerWriteFailed extends BackendAdapterError {}
export class NeedsRebind extends BackendAdapterError {
  readonly failed_child_recovery: boolean;
  constructor(message: string, options: { failed_child_recovery?: boolean; cause?: unknown } = {}) {
    super(message, 'cause' in options ? { cause: options.cause } : undefined);
    this.failed_child_recovery = options.failed_child_recovery ?? false;
  }
}
export class BackendPromptAccepted {
  readonly composed_content_delivered: boolean;
  readonly agent_acceptance_proven: boolean;
  constructor(values: { composed_content_delivered: boolean; agent_acceptance_proven?: boolean }) {
    this.composed_content_delivered = values.composed_content_delivered;
    this.agent_acceptance_proven = values.agent_acceptance_proven ?? false;
  }
}
export class BackendSteerAccepted {
  readonly composed_content_delivered: boolean;
  constructor(values: { composed_content_delivered?: boolean } = {}) {
    this.composed_content_delivered =
      values.composed_content_delivered === undefined ? true : values.composed_content_delivered;
  }
}
export class BackendSteerRefused {
  readonly refusal_reason: PromptDeliveryRefusalReason;
  /** The backend's own text for this refusal, when it gave one. */
  readonly refusal_detail: string | null;
  constructor(values: {
    refusal_reason: PromptDeliveryRefusalReason;
    refusal_detail?: string | null;
  }) {
    this.refusal_reason = values.refusal_reason;
    this.refusal_detail = values.refusal_detail ?? null;
  }
}
export class BackendSteerUncertain {
  readonly composed_content_delivered: boolean | null;
  readonly not_delivered: Promise<boolean> | null;
  constructor(
    values: {
      composed_content_delivered?: boolean | null;
      not_delivered?: Promise<boolean> | null;
    } = {},
  ) {
    this.composed_content_delivered =
      values.composed_content_delivered === undefined ? true : values.composed_content_delivered;
    this.not_delivered = values.not_delivered === undefined ? null : values.not_delivered;
  }
}
export class BackendPermissionAsk {
  readonly ask_id: string;
  readonly title: string;
  readonly detail: string | null;
  readonly reason: string | null;
  readonly options: readonly PermissionAskOption[];
  /** Allow choices the agent offered that Panels does not show, because the agent did not say
   * what the tool will touch. Only Dangerous mode can choose one. */
  readonly withheld_options: readonly PermissionAskOption[];
  constructor(values: {
    ask_id: string;
    title: string;
    detail: string | null;
    reason?: string | null;
    options: readonly PermissionAskOption[];
    withheld_options?: readonly PermissionAskOption[];
  }) {
    this.ask_id = values.ask_id;
    this.title = values.title;
    this.detail = values.detail;
    this.reason = values.reason ?? null;
    this.options = values.options;
    this.withheld_options = values.withheld_options ?? [];
  }
}
export class BackendUserInputRequest {
  readonly request_id: string;
  readonly questions: readonly UserInputQuestion[];
  constructor(values: { request_id: string; questions: readonly UserInputQuestion[] }) {
    this.request_id = values.request_id;
    this.questions = values.questions;
  }
}
export class RetainedBackendRun {
  /** Exact existing remote prompt whose native admission lacks a committed receipt. */
  readonly pending_prompt: WireChildCommand | null;
  readonly reference: ChildReference;
  readonly turn: WireTurnToken;
  readonly delivery_uncertain: boolean;
  readonly retirement_confirmed: boolean;
  readonly stop_requested: boolean;
  readonly incarnation_current: boolean;
  constructor(values: {
    pending_prompt?: WireChildCommand | null;
    reference: ChildReference;
    turn: WireTurnToken;
    delivery_uncertain: boolean;
    retirement_confirmed: boolean;
    stop_requested?: boolean;
    incarnation_current?: boolean;
  }) {
    this.pending_prompt = values.pending_prompt ?? null;
    this.reference = values.reference;
    this.turn = values.turn;
    this.delivery_uncertain = values.delivery_uncertain;
    this.retirement_confirmed = values.retirement_confirmed;
    this.stop_requested = values.stop_requested === undefined ? false : values.stop_requested;
    this.incarnation_current =
      values.incarnation_current === undefined ? false : values.incarnation_current;
  }
}
export class AgentMessageDelta {
  readonly text_delta: string;
  constructor(values: { text_delta: string }) {
    this.text_delta = values.text_delta;
  }
}
export class ModelThinkingHappened {
  declare private readonly _ModelThinkingHappened: void;
}
export class AgentMessageCompleted {
  readonly content: MessageContent;
  constructor(values: { content: MessageContent }) {
    this.content = values.content;
  }
}
export class CommandReplyReported {
  readonly reply_text: string;
  constructor(values: { reply_text: string }) {
    this.reply_text = values.reply_text;
  }
}
/** ACP ToolKind (`@agentclientprotocol/sdk` types.gen.d.ts), including switch_mode. */
export const TOOL_KINDS = [
  'read',
  'edit',
  'delete',
  'move',
  'search',
  'execute',
  'think',
  'fetch',
  'switch_mode',
  'other',
] as const;
export type ToolKind = (typeof TOOL_KINDS)[number];
export class ToolCallStarted {
  readonly tool_call_id: string;
  readonly title: string;
  readonly tool_kind: string;
  readonly detail: string | null;
  constructor(values: {
    tool_call_id: string;
    title: string;
    tool_kind: string;
    detail?: string | null;
  }) {
    this.tool_call_id = values.tool_call_id;
    this.title = values.title;
    this.tool_kind = values.tool_kind;
    this.detail = values.detail === undefined ? null : values.detail;
  }
}
export class ToolCallProgress {
  readonly tool_call_id: string;
  readonly detail: string;
  constructor(values: { tool_call_id: string; detail: string }) {
    this.tool_call_id = values.tool_call_id;
    this.detail = values.detail;
  }
}
export class ToolCallFinished {
  readonly tool_call_id: string;
  readonly tool_call_status: ToolCallStatus;
  readonly detail: string | null;
  constructor(values: {
    tool_call_id: string;
    tool_call_status: ToolCallStatus;
    detail?: string | null;
  }) {
    this.tool_call_id = values.tool_call_id;
    this.tool_call_status = values.tool_call_status;
    this.detail = values.detail === undefined ? null : values.detail;
  }
}
export class PlanUpdated {
  readonly entries: readonly PlanEntry[];
  constructor(values: { entries: readonly PlanEntry[] }) {
    this.entries = values.entries;
  }
}
export class TokenUsageReported {
  readonly context_input_tokens: number | null;
  readonly input_tokens: number | null;
  readonly output_tokens: number | null;
  readonly cached_input_tokens: number | null;
  readonly cost_usd: number | null;
  constructor(
    values: {
      context_input_tokens?: number | null;
      input_tokens?: number | null;
      output_tokens?: number | null;
      cached_input_tokens?: number | null;
      cost_usd?: number | null;
    } = {},
  ) {
    this.context_input_tokens = values.context_input_tokens ?? null;
    this.input_tokens = values.input_tokens === undefined ? null : values.input_tokens;
    this.output_tokens = values.output_tokens === undefined ? null : values.output_tokens;
    this.cached_input_tokens =
      values.cached_input_tokens === undefined ? null : values.cached_input_tokens;
    this.cost_usd = values.cost_usd === undefined ? null : values.cost_usd;
  }
}
export class ContextCompacted {
  declare private readonly _ContextCompacted: void;
}
export class PermissionAskRaised {
  readonly ask: BackendPermissionAsk;
  constructor(values: { ask: BackendPermissionAsk }) {
    this.ask = values.ask;
  }
}
export class UserInputRequested {
  readonly request: BackendUserInputRequest;
  constructor(values: { request: BackendUserInputRequest }) {
    this.request = values.request;
  }
}
export class UserInputFailed {
  readonly request_id: string;
  readonly detail: string;
  constructor(values: { request_id: string; detail: string }) {
    this.request_id = values.request_id;
    this.detail = values.detail;
  }
}
export type ChildDisposition = 'reusable' | 'broken';
export class TurnEnded {
  readonly ending: ConversationTurnEnding;
  readonly error_summary: string | null;
  readonly standard_error_tail: string | null;
  /** Whether this child can take another prompt. Absent (an older Mac) means 'reusable'. */
  readonly child_disposition: ChildDisposition;
  constructor(values: {
    ending: ConversationTurnEnding;
    error_summary?: string | null;
    standard_error_tail?: string | null;
    child_disposition?: ChildDisposition;
  }) {
    this.ending = values.ending;
    this.error_summary = values.error_summary === undefined ? null : values.error_summary;
    this.standard_error_tail =
      values.standard_error_tail === undefined ? null : values.standard_error_tail;
    this.child_disposition = values.child_disposition === 'broken' ? 'broken' : 'reusable';
  }
}
export class VendorSessionCursorRebound {
  readonly vendor_session_cursor: string;
  constructor(values: { vendor_session_cursor: string }) {
    this.vendor_session_cursor = values.vendor_session_cursor;
  }
}
/** A persistent system line, including notices outside a model turn. */
export class SystemNoticeReported {
  readonly notice_text: string;
  constructor(values: { notice_text: string }) {
    this.notice_text = values.notice_text;
  }
}
export class ComposerCatalogReported {
  readonly composer_catalog: readonly ComposerCatalogEntry[];
  constructor(values: { composer_catalog: readonly ComposerCatalogEntry[] }) {
    this.composer_catalog = values.composer_catalog;
  }
}
export class AgentTurnStarted {
  readonly reason: string;
  /** The backend's own scheduler started this turn. The Ticket turn rule applies to it. */
  readonly native_timer: boolean;
  constructor(values: { reason: string; native_timer?: boolean }) {
    this.reason = values.reason;
    this.native_timer = values.native_timer ?? false;
  }
}
/**
 * Whether a timer that the agent scheduled with its backend's own tool can still fire in this
 * child. True after a successful scheduling call, and whenever the backend says so. False only
 * when the backend says that no timer is left.
 */
export class NativeTimersReported {
  readonly timers_can_fire: boolean;
  constructor(values: { timers_can_fire: boolean }) {
    this.timers_can_fire = values.timers_can_fire;
  }
}
export class BackgroundTaskStarted {
  readonly task_id: string;
  readonly task_description: string;
  declare readonly run_id?: string;
  declare readonly tool_call_id?: string;
  constructor(values: {
    run_id?: string;
    tool_call_id?: string;
    task_id: string;
    task_description: string;
  }) {
    this.task_id = values.task_id;
    if (values.run_id !== undefined) this.run_id = values.run_id;
    if (values.tool_call_id !== undefined) this.tool_call_id = values.tool_call_id;
    this.task_description = values.task_description;
  }
}
export class BackgroundTaskEnded {
  readonly task_id: string;
  readonly task_status: string;
  declare readonly run_id?: string;
  constructor(values: { run_id?: string; task_id: string; task_status: string }) {
    this.task_id = values.task_id;
    if (values.run_id !== undefined) this.run_id = values.run_id;
    this.task_status = values.task_status;
  }
}
export class BackendStreamEnded {
  declare private readonly _BackendStreamEnded: void;
}

export type BackendSteerOutcome =
  BackendSteerAccepted | BackendSteerRefused | BackendSteerUncertain;
export type BackendEventValue =
  | AgentMessageDelta
  | ModelThinkingHappened
  | AgentMessageCompleted
  | CommandReplyReported
  | ToolCallStarted
  | ToolCallProgress
  | ToolCallFinished
  | PlanUpdated
  | TokenUsageReported
  | ContextCompacted
  | PermissionAskRaised
  | UserInputRequested
  | UserInputFailed
  | TurnEnded
  | VendorSessionCursorRebound
  | SystemNoticeReported
  | ComposerCatalogReported
  | AgentTurnStarted
  | BackgroundTaskStarted
  | BackgroundTaskEnded
  | NativeTimersReported
  | BackendStreamEnded;
export interface BackendEventSink {
  /** Retain activation until its token is installed. Child shutdown cancels the receipt wait. */
  start_agent_turn?(
    reason: string,
    signal?: AbortSignal,
    options?: { native_timer: boolean },
  ): Promise<TurnToken | null>;
  /**
   * The core applies the Ticket rule to native timer turns and decodes `NativeTimersReported`.
   * Without it, a refused timer turn may only mean an older home, so the child lets it run.
   */
  admits_native_timers?(): boolean;
  report(turn: TurnToken | null, event: BackendEventValue): Promise<void>;
  record_local_child_supervision?(path: string): Promise<void>;
  record_local_child_custody?(identity: LocalChildIdentity): Promise<void>;
}
export type SteerFilePreparation =
  | { kind: 'ready'; command_id: string }
  | { kind: 'unavailable' }
  | { kind: 'refused'; reason: string };

export type CancellationResult = 'published' | 'unconfirmed' | 'publication_failed';
export interface PendingCancellation {
  readonly completion: Promise<CancellationResult>;
}
export interface BackendChild {
  /** A child with this reference receives prompts through the durable executor mailbox. */
  readonly reference?: ChildReference;
  readonly stop_outside_lock: boolean;
  /** Same value only for the same workspace and session, when process exit ends all turn work. */
  readonly process_session_identity?: string;
  /** Refuse a CLI below the backend's feature floor before any launch record is written. */
  confirm_cli_compatible?(): Promise<void>;
  local_child_identity?(): Promise<LocalChildIdentity | null>;
  withdraw_delivery(): Promise<boolean>;
  detach(options?: StopOptions): Promise<void>;
  /** Actual already-started stop work, without an observer deadline. */
  settled?(): Promise<void>;
  /** Observe a retained pending prompt after a home restart, without another send.
   * The exact stored command supplies the result. Original sender and receipt
   * metadata cannot be reconstructed here. Native acceptance and cancellation
   * follow write_prompt's contract.
   */
  resume_prompt_admission?(turn: TurnToken): Promise<BackendPromptAccepted>;
  /** Observe the original machine start if the home restarted before its reply. */
  observe_session_load?(): Promise<void>;
  /** Optional, read-only check on the execution machine. Reject if the original account,
   * workspace, saved session or usable history cannot be verified. Declare
   * requiresVerifiedResume so the home waits for the result before dispatch. */
  check_resume?(start: ResolvedConversationStart, cursor: string): Promise<void>;
  start(
    resolved_start: ResolvedConversationStart,
    options: {
      vendor_session_cursor: string | null;
      /** Opted-in drivers must wait before opening a thread or inspecting the checkout. */
      before_thread?: () => Promise<void>;
      require_session_load?: boolean;
    },
  ): Promise<void>;
  /** Resolves only after native acceptance, never merely mailbox placement.
   * Proven pre-send failures use PromptWriteRefused. Possible sends retain
   * PromptWriteFailed uncertainty. Acceptance proof is a separate fact.
   */
  write_prompt(
    turn_token: TurnToken,
    content: MessageContent,
    options: {
      sender_label: string;
      sender_content: MessageContent;
      sender_message_count?: number;
      mode: PromptDeliveryMode;
      /** The whole model and effort to run this turn with, or null to keep what runs. */
      selection_change: SelectionChange | null;
      automatic_compaction?: boolean;
    },
  ): Promise<BackendPromptAccepted>;
  supports_steer_file_preparation?(): boolean;
  prepare_steer_files?(
    turn: TurnToken,
    content: MessageContent,
    existing_command_id?: string,
  ): Promise<SteerFilePreparation>;
  steer(
    turn_token: TurnToken,
    content: MessageContent,
    options: {
      sender_content?: MessageContent | null;
      sender_label: string;
      prepared_files_command_id?: string;
    },
  ): Promise<BackendSteerOutcome>;
  cancel_running_turn(
    cancellation?: ExecutorCancellation,
  ): Promise<void | boolean | CancellationResult | PendingCancellation>;
  observe_cancellation?(cancellation: ExecutorCancellation): Promise<CancellationResult>;
  answer_permission_ask(
    ask_id: string,
    option_id: string,
    options?: { answer_id?: string | null; turn_token?: TurnToken | null },
  ): Promise<AnswerFate>;
  answer_user_input(
    request_id: string,
    answers: readonly UserInputAnswer[],
    options?: { answer_id?: string | null; turn_token?: TurnToken | null },
  ): Promise<AnswerFate>;
  stop(options?: StopOptions, cancellation?: ExecutorCancellation): Promise<void>;
}
export interface BackendChildFactory {
  /** The child can initialize its transport in a prepared Ticket home while Git runs. */
  readonly can_overlap_checkout?: boolean;
  (options: {
    resolved_start: ResolvedConversationStart;
    event_sink: BackendEventSink;
    message_files: ConversationMessageFiles;
  }): BackendChild;
}
export interface RetainedBackendChildFactory extends BackendChildFactory {
  recover(
    reference: ChildReference,
    options?: { event_sink?: BackendEventSink | null },
  ): BackendChild | null;
  retained_runs(): readonly RetainedBackendRun[];
}
