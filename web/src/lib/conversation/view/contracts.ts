// Maintained by hand. It mirrors server/conversation/views/contracts.ts.
import type { ConversationActivity } from "../../../../../server/conversation/activity.ts";
export const VIEW_PROTOCOL_VERSION = 1;
export const VIEW_PROJECTION_VERSION = 8;

/** How much of a conversation to read. Team is Focus with the messages between agents and the
 *  proposals and decisions that this agent made. */
export type ConversationViewLens = "focus" | "team" | "full";

/** Every lens this home reads. A snapshot names them, so a client offers only those. */
export const CONVERSATION_VIEW_LENSES: readonly ConversationViewLens[] = ["focus", "team", "full"];

export type ViewRowKind = "agent_turn_started" | "background_task_started" | "background_task_ended" | "credential_request" | "prompt" | "prompt_refused" | "prompt_uncertain" | "prompt_discarded" | "agent_message" | "message_to_agent" | "tool_call" | "permission_ask" | "user_input" | "model_changed" | "token_usage" | "context_compacted" | "safety_check_refused" | "command_reply" | "system_notice" | "ticket_created" | "proposal_filed" | "proposal_decided" | "turn_ended" | "turn_stopped";

export type AskDeadReason = "turn_ended" | "no_ending_recorded";

export interface ViewTextPiece {
  piece: "text";
  text: string;
}

export interface ViewImagePiece {
  piece: "image";
  stored_file_id: string;
  media_type: string;
  file_name: string | null;
  /** The picture's size as the sender saw it, when it was measured. */
  width?: number;
  height?: number;
}

export interface ViewFilePiece {
  piece: "file";
  stored_file_id: string;
  media_type: string;
  file_name: string;
  byte_count: number;
  /** A video's or picture's size as the sender saw it, when it was measured. */
  width?: number;
  height?: number;
}

export type ViewMessagePiece = ViewTextPiece | ViewImagePiece | ViewFilePiece;

export type PromptDeliveryMode = "queue" | "send_now" | "steer";

/** Who sent or receives a message: the owner, the Chief, a Manager or a Ticket. */
export interface ViewPrincipal {
  kind: string;
  id: string;
}

export interface AgentTurnStartedRowBody {
  kind: "agent_turn_started";
  reason: string;
}

/** A background task, one row from start to end: its ending settles it. */
export interface BackgroundTaskStartedRowBody {
  kind: "background_task_started";
  task_id: string;
  task_description: string;
  /** How it ended, or null while it runs. */
  task_status: string | null;
  /** Codex runs a subagent as a background task. */
  launches_subagent: boolean;
}

export interface BackgroundTaskEndedRowBody {
  kind: "background_task_ended";
  task_id: string;
  task_description: string;
  task_status: string;
}

export interface PromptRowBody {
  kind: "prompt";
  content: Array<ViewMessagePiece>;
  sender_label: string;
  /** Null for Panels' own prompts. */
  sender: ViewPrincipal | null;
  mode: PromptDeliveryMode;
  sent_at_unix_milliseconds: number;
  /** Present when the prompt opens or resumes a Ticket's Worker step. */
  worker_step?: ViewWorkerStepOpener;
}

/** A Worker step opener, split: the decisions it carries, then the Worker brief. */
export interface ViewWorkerStepOpener {
  decisions: Array<ViewStepDecision>;
  /** The opener's words after its decisions. Full shows them folded. Openers recorded before
   *  decisions were recorded keep their whole text here, notes included. */
  brief: string;
  /** Pictures and files that belong to no shown decision, such as an old opener's. */
  brief_attachments: Array<ViewMessagePiece>;
}

/** A decision on a Ticket proposal: "Sent back Wireframe", by whom, and the note. */
export interface ViewStepDecision {
  decision: "approve" | "send_back";
  field_label: string;
  decided_by: ViewPrincipal;
  decided_by_label: string;
  note: string | null;
  /** The pictures and files sent with the note. */
  attachments: Array<ViewMessagePiece>;
  /** Focus shows the owner's decisions that carry a note. Full shows every decision. */
  in_focus: boolean;
}

export type PromptDeliveryRefusalReason = "no_such_conversation" | "backend_did_not_start" | "model_resolution_failed" | "session_did_not_load" | "write_to_backend_failed" | "no_running_turn_to_steer_into" | "backend_cannot_steer" | "command_cannot_join_running_turn" | "remote_steer_not_delivered" | "running_turn_changed_before_steer" | "running_turn_cannot_accept_steer" | "message_cannot_be_steered" | "backend_rejected_steer" | "backend_rejected_prompt";

export interface RefusedPromptRowBody {
  kind: "prompt_refused";
  content: Array<ViewMessagePiece>;
  sender_label: string;
  sender: ViewPrincipal | null;
  reason: PromptDeliveryRefusalReason;
  refusal_detail: string | null;
}

export interface UndeliveredPromptRowBody {
  kind: "prompt_uncertain" | "prompt_discarded";
  content: Array<ViewMessagePiece>;
  sender_label: string;
  sender: ViewPrincipal | null;
}

export interface AgentMessageRowBody {
  kind: "agent_message";
  content: Array<ViewMessagePiece>;
  to_owner: boolean;
}

/** A message this agent sent to another agent with `panels send-message`. */
export interface MessageToAgentRowBody {
  kind: "message_to_agent";
  content: Array<ViewMessagePiece>;
  recipient: ViewPrincipal;
  /** Why Panels could not deliver it, or null when it was delivered or queued. */
  delivery_failure: string | null;
}

export interface ToolCallRowBody {
  kind: "tool_call";
  tool_call_id: string;
  title: string;
  tool_kind: string;
  detail: string | null;
  started_detail: string | null;
  capped_detail_sequence: number | null;
  status: "running" | "completed" | "failed";
  /** A subagent launch: its own row, in Full and Focus. */
  launches_subagent: boolean;
}

export interface PermissionAskOption {
  option_id: string;
  label: string;
  option_kind: string;
}

export interface PermissionRowBody {
  kind: "permission_ask";
  ask_id: string;
  title: string;
  detail: string | null;
  reason?: string | null;
  options: Array<PermissionAskOption>;
  state: "live" | "answered" | "dead";
  dead_reason: AskDeadReason | null;
  answered_option_label: string | null;
  answer_fate: "saved" | "applied" | "unconfirmed";
  /** Dangerous mode gave the answer. No person chose it. */
  answered_by_dangerous_mode?: boolean;
}

export interface UserInputOption {
  label: string;
  description: string;
}

export interface UserInputQuestion {
  question_id: string;
  header: string;
  question: string;
  options: Array<UserInputOption>;
  multi_select: boolean;
  allow_other: boolean;
}

export interface UserInputAnswer {
  question_id: string;
  answers: Array<string>;
  attachments?: Array<ViewImagePiece | ViewFilePiece>;
}

export interface UserInputRowBody {
  kind: "user_input";
  request_id: string;
  questions: Array<UserInputQuestion>;
  state: "live" | "answered" | "failed" | "dead";
  dead_reason: AskDeadReason | null;
  answers: Array<UserInputAnswer> | null;
  failure_detail: string | null;
  answer_fate: "saved" | "applied" | "unconfirmed";
}

export interface ModelRowBody {
  kind: "model_changed";
  model: string | null;
  reasoning_effort: string | null;
}

export interface UsageRowBody {
  kind: "token_usage";
  input_tokens: number | null;
  output_tokens: number | null;
  cached_input_tokens: number | null;
  cost_usd: number | null;
}

export type ConversationTurnEnding = "completed" | "failed" | "interrupted";

export type AutomaticCompactionResult = "not_compacted";

export interface TurnEndingRowBody {
  kind: "turn_ended";
  ending: ConversationTurnEnding;
  error_summary: string | null;
  automatic_compaction_result: AutomaticCompactionResult | null;
}

export interface MarkerRowBody {
  kind: "context_compacted" | "turn_stopped";
}

export interface SafetyCheckRefusedRowBody { kind: "safety_check_refused"; tool_call_id: string; tool_name: string; reason: string | null; }

export interface CommandReplyRowBody {
  kind: "command_reply";
  reply_text: string;
}

export interface TicketCreatedRowBody {
  kind: "ticket_created";
  ticket_id: string;
  title: string;
}

/** This agent filed a proposal: "Proposal filed · What Changes" on a Ticket. */
export interface ProposalFiledRowBody {
  kind: "proposal_filed";
  ticket_id: string;
  /** The Ticket's title when the proposal was filed. */
  ticket_title: string;
  field_label: string;
}

/** This agent approved or sent back a proposal on a Ticket. */
export interface ProposalDecidedRowBody {
  kind: "proposal_decided";
  ticket_id: string;
  /** The Ticket's title when the decision was made. */
  ticket_title: string;
  field_label: string;
  decision: "approve" | "send_back";
}

export interface SystemNoticeRowBody {
  kind: "system_notice";
  notice_text: string;
}

export interface RequestReplacement {
  credential_id: string;
  name: string;
  revision: number;
}

export type CredentialScheme = "local";

export interface CredentialReferenceBody {
  scheme: CredentialScheme;
  name: string;
}

export type CredentialRequestAuthKind = "bearer" | "header" | "fields";

/** One named value a fields request asks for. A file field takes a file's text, such as a .p8 key. */
export interface RequestField {
  name: string;
  file: boolean;
}

export interface RequestCredential {
  id: string;
  reference: CredentialReferenceBody;
  auth_kind: CredentialRequestAuthKind;
  revision: number;
}

export type RequestDeliveryStatus = "pending" | "started" | "queued" | "injected" | "refused" | "uncertain" | "canceled";

export interface RequestDelivery {
  attempt_id: string;
  status: RequestDeliveryStatus;
  refusal_reason: string | null;
}

export interface CredentialRequestRowBody {
  kind: "credential_request";
  request_id: string;
  name: string;
  provider: string;
  use: string;
  auth_kind: CredentialRequestAuthKind;
  header_name: string | null;
  /** The named values a fields request asks for, in order. Absent or null for bearer and header requests. */
  fields?: RequestField[] | null;
  help: string | null;
  help_url: string | null;
  replacement: RequestReplacement | null;
  state: "pending" | "saved" | "replaced" | "rejected" | "reused";
  credential: RequestCredential | null;
  delivery: RequestDelivery | null;
}

export type ViewRowBody = AgentTurnStartedRowBody | BackgroundTaskStartedRowBody | BackgroundTaskEndedRowBody | CredentialRequestRowBody | PromptRowBody | RefusedPromptRowBody | UndeliveredPromptRowBody | AgentMessageRowBody | MessageToAgentRowBody | ToolCallRowBody | PermissionRowBody | UserInputRowBody | ModelRowBody | UsageRowBody | TurnEndingRowBody | MarkerRowBody | CommandReplyRowBody | SafetyCheckRefusedRowBody | SystemNoticeRowBody | TicketCreatedRowBody | ProposalFiledRowBody | ProposalDecidedRowBody;

export interface ViewBodyReference {
  body_id: string;
  version: string;
  byte_count: number;
  media_type: "application/json" | "text/markdown" | "text/plain";
}

export interface InlineRowBody {
  kind: "inline";
  value: ViewRowBody;
}

export interface DeferredRowBody {
  kind: "deferred";
  reference: ViewBodyReference;
}

export type DeliveredRowBody = InlineRowBody | DeferredRowBody;

export interface ViewOrder {
  sequence: number;
  slot: number;
}

export interface ConversationViewRow {
  kind: "row";
  key: string;
  row_kind: ViewRowKind;
  order: ViewOrder;
  source_sequence: number;
  sender_message_id: string | null;
  changed_through_sequence: number;
  created_at: number;
  turn_key: string | null;
  work_group_key: string | null;
  fold_rule: "never" | "earlier_message" | "work";
  body: DeliveredRowBody;
}

export interface ConversationViewTurn {
  kind: "turn";
  key: string;
  order: ViewOrder;
  changed_through_sequence: number;
  settled: boolean;
  stopped: boolean;
  started_at_unix_milliseconds: number | null;
  ending: ConversationTurnEnding | null;
  duration_seconds: number | null;
  tool_call_count: number;
  folded_message_count: number;
  latest_message_key: string | null;
  is_latest: boolean;
}

export interface ConversationViewWorkGroup {
  kind: "work_group";
  key: string;
  order: ViewOrder;
  changed_through_sequence: number;
  turn_key: string | null;
  entry_count: number;
  latest_entry_key: string;
  settled: boolean;
  /** Full only: the run's calls counted by kind, in the order each kind first appears, and
   *  how many failed. A closed run says what it did from this, without its calls. */
  call_summary?: ViewWorkGroupCallSummary;
}

export interface ViewWorkGroupCallSummary {
  kinds: Array<{ kind: string; count: number }>;
  failed_count: number;
}

export type ConversationViewItem = ConversationViewRow | ConversationViewTurn | ConversationViewWorkGroup;

export interface ViewHistoryScope {
  kind: "timeline" | "turn" | "work_group";
  key: string | null;
}

export interface ViewPageCursor {
  projection_version: number;
  lens: ConversationViewLens;
  scope: ViewHistoryScope;
  order: ViewOrder;
}

export interface ViewCoverage {
  through_sequence: number;
}

export interface ConversationViewPage {
  conversation_id: string;
  protocol_version: number;
  projection_version: number;
  lens: ConversationViewLens;
  scope: ViewHistoryScope;
  items: Array<ConversationViewItem>;
  older: ViewPageCursor | null;
  newer: ViewPageCursor | null;
  body_bytes: number;
}

export interface ViewRequestIdentity {
  kind: "permission" | "user_input";
  request_id: string;
  row_key: string;
  source_sequence: number;
}

export interface ViewLiveOutput {
  runtime_epoch: string;
  turn_key: string;
  version: number;
  byte_count: number;
  reference: ViewBodyReference;
}

export interface ViewRestText {
  kind: "prompt" | "agent_turn_started" | "agent_message" | "streaming_agent_message";
  sender_label: string | null;
  excerpt: string;
}

export interface ViewRestDelivery {
  kind: "prompt_refused" | "prompt_uncertain" | "prompt_discarded";
  sender_label: string;
  refusal_reason: PromptDeliveryRefusalReason | null;
  refusal_detail_excerpt: string | null;
}

export interface ViewRestTool {
  kind: "tool_call";
  tool_call_id: string;
  title: string;
  tool_kind: string;
  body: DeliveredRowBody;
}

export type ViewRestEvent = ViewRestText | ViewRestDelivery | ViewRestTool | TurnEndingRowBody | MarkerRowBody;

export interface ViewPlanProgress {
  total_count: number;
  completed_count: number;
  current_position: number | null;
  current_text_excerpt: string | null;
  has_unfinished_entry: boolean;
}

export interface ViewRestFacts {
  latest_happened: ViewRestEvent | null;
  latest_turn: ConversationViewTurn | null;
  /** The task's own turn, even if Focus omits its head. Null duration while live. */
  background_work?: {
    key: string;
    started_at_unix_milliseconds: number;
    duration_seconds: number | null;
    hidden_in_focus: boolean;
  };
  latest_tool: ViewRestTool | null;
  permission_title_excerpt: string | null;
  latest_owner_message_sequence: number;
  latest_owner_message_preview: string | null;
  last_boundary_failed: boolean;
  plan_progress: ViewPlanProgress;
}

export interface ViewBackgroundTask {
  task_id: string;
  task_description: string;
}

export interface ConversationViewStatus {
  diagnostics_expired: boolean;
  runtime_epoch: string;
  revision: number;
  activity_at_unix_milliseconds: number | null;
  /** Changes when a message waiting for this conversation is admitted, held or settled.
   *  Read the conversation's held prompts and pending messages again when it does. */
  waiting_messages_revision: number;
  rest: ViewRestFacts;
  authority: "current" | "unknown";
  /** What the agent is doing now: the one answer every surface draws. Null without authority. */
  activity: ConversationActivity | null;
  turn_key: string | null;
  turn_running: boolean | null;
  stopped_without_ending: boolean;
  background_tasks: Array<ViewBackgroundTask>;
  pending_permission: ViewRequestIdentity | null;
  pending_user_input: ViewRequestIdentity | null;
  plan: ViewBodyReference | null;
  live_output: ViewLiveOutput | null;
  live_tool_key: string | null;
  live_tool_progress: ViewBodyReference | null;
}

export interface ConversationViewSnapshot {
  page: ConversationViewPage;
  coverage: ViewCoverage;
  status: ConversationViewStatus;
  /** The lenses this home reads. An older home omits it and reads Focus and Full. */
  supported_lenses?: Array<ConversationViewLens>;
}

export interface ViewRetainedRange {
  scope: ViewHistoryScope;
  first: ViewOrder;
  last: ViewOrder;
}

export interface ViewScopeChanges {
  scope: ViewHistoryScope;
  item_keys: Array<string>;
  removed_keys: Array<string>;
}

export interface ViewTailChanges {
  kind: "changes";
  conversation_id: string;
  protocol_version: number;
  projection_version: number;
  lens: ConversationViewLens;
  from_sequence: number;
  coverage: ViewCoverage;
  upserts: Array<ConversationViewItem>;
  scope_changes: Array<ViewScopeChanges>;
  removed_keys: Array<string>;
  invalidated_scopes: Array<ViewHistoryScope>;
  status: ConversationViewStatus;
}

/** On one ordered subscription only. The first frame always carries a full status. */
export type ViewTailDelta = Omit<ViewTailChanges, "status"> & {
  status_delta: Partial<ConversationViewStatus>;
};

export interface ViewTailStatus {
  kind: "status";
  conversation_id: string;
  lens: ConversationViewLens;
  coverage: ViewCoverage;
  status: ConversationViewStatus;
}

export interface ViewTailReset {
  kind: "reset";
  reason: "gap" | "overflow" | "projection_changed" | "runtime_changed";
}

export type ConversationViewTail = ViewTailChanges | ViewTailDelta | ViewTailStatus | ViewTailReset;

export interface ViewBodyChunk {
  reference: ViewBodyReference;
  offset: number;
  text: string;
  next_offset: number | null;
}

export type PlanEntryStatus = "pending" | "in_progress" | "completed";

export interface PlanEntry {
  text: string;
  status: PlanEntryStatus;
}

export interface ViewPlanBody {
  entries: Array<PlanEntry>;
}

export interface ViewMessageReceipt {
  sender_message_id: string;
  source_sequence: number;
  fate: "prompt" | "prompt_refused" | "prompt_uncertain" | "prompt_discarded";
}

export interface ViewMessageReceipts {
  conversation_id: string;
  coverage: ViewCoverage;
  receipts: Array<ViewMessageReceipt>;
}
