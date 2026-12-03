import type { TicketPresentation } from "../../../../server/tickets/logic/status_presentation.ts";
import type { CredentialRequestRowBody } from "../conversation/view/contracts.ts";
import type { ConversationActivity } from "../../../../server/conversation/activity.ts";
// Maintained by hand. It mirrors server/navigation/views/contracts.ts and server/navigation/contracts.ts.
export const WIRE_VERSION = 2;
export const VIEW_WIRE_VERSION = 3;
export const VIEW_PROJECTION_VERSION = 7;
export const SCHEMA_VERSION = 11;
export const SUPPORTED_SEMANTICS = "attention-knowledge-v11-recap-freshness";
export type RecordKind = "ticket" | "manager" | "chief" | "goal" | "conversation" | "address" | "totals" | "project";

export interface RecordKey {
  kind: "ticket" | "manager" | "chief" | "goal" | "conversation" | "address" | "totals" | "project";
  id: string;
}

export interface PrincipalValue {
  kind: string;
  id: string;
}

/** A Worker being prepared: its machine clones the Ticket workspace, then launches the agent. */
export interface WorkerSetup {
  step: "preparing_workspace" | "starting_worker";
  /** Unix seconds when setup began. */
  began_at: number;
  machine_id: string;
}

export interface TicketValue {
  title: string;
  recap: string;
  recap_preview: string;
  recap_updated_at: number | null;
  recap_stage_changed: boolean;
  worker_type: string | null;
  stage_label: string;
  ceiling_label?: string;
  workflow_label: string;
  stage: string;
  ticket_status: string;
  blocked: boolean;
  updated_at: number;
  created_at: number;
  worker_step_claim_out: boolean;
  deadline: string | null;
  project_id: string | null;
  manager_kind: string;
  manager_id: string | null;
  conversation_id: string | null;
  is_backlogged: boolean;
  ceiling: string;
  ceiling_holder: PrincipalValue;
  proposal_field: string | null;
  proposal_revision: number;
  proposal_created_at: number | null;
  stage_ownership: string | null;
  gating_field: string | null;
  terminal: boolean;
  locale: string;
  machine_id: string;
  /** Absent in an older stored record, which means no setup. */
  worker_setup?: WorkerSetup | null;
}

export interface NavigationTicketIntegrityIssue {
  reason: string;
}

export interface BrokenTicketValue {
  title: string;
  recap: string;
  recap_preview: string;
  recap_updated_at: number | null;
  recap_stage_changed: boolean;
  worker_type: string | null;
  stage: string;
  ticket_status: "errored";
  integrity_error: NavigationTicketIntegrityIssue;
  deadline: string | null;
  project_id: string | null;
  manager_kind: string;
  manager_id: string | null;
  conversation_id: string | null;
  locale: string;
  machine_id: string;
  updated_at: number;
  created_at: number;
  is_backlogged: boolean;
}

export interface ManagerValue {
  sidebar_position: number;
  updated_at: number;
  title: string;
  recap: string;
  recap_preview: string;
  recap_updated_at: number | null;
  created_at: number;
  project_id: string;
  settled: boolean;
  conversation_id: string | null;
}

export interface GoalValue {
  holder_kind: "chief" | "manager";
  holder_id: string | null;
  title: string;
  active: boolean;
  completed: boolean;
  created_at: number;
  updated_at: number;
}

export interface GoalRecord {
  kind: "goal";
  id: string;
  value: GoalValue;
}

export interface ChiefValue {
  label: string;
  conversation_id: string | null;
}

export interface RawTurnValue {
  identity: string;
  turn_number: number;
  status: string;
}

export interface TurnStatusCounts {
  intent: number;
  running: number;
}

export interface RequestStatusCounts {
  pending: number;
  answering: number;
}

export interface AttemptStatusCounts {
  intent: number;
  unknown: number;
}

export interface LifecycleSummary {
  latest_turn: RawTurnValue | null;
  turn_status_counts: TurnStatusCounts;
  request_status_counts: RequestStatusCounts;
  attempt_status_counts: AttemptStatusCounts;
}

export interface SignalBits {
  working: boolean;
  message_for_owner: boolean;
}

export interface CompleteAttention {
  /** What the agent is doing now: the one answer every surface draws. */
  activity: ConversationActivity;
  signal: SignalBits;
  awaiting_answer: boolean;
  last_turn_failed: boolean;
}

export interface DurableSignal {
  message_for_owner: boolean;
  last_turn_failed: boolean;
}

export interface CurrentAttentionKnowledge {
  current: CompleteAttention;
  durable: DurableSignal;
}

export type AttentionKnowledge = CurrentAttentionKnowledge;

/** An ask in the conversation route's shape, so a Review card can answer it from the window. */
export type PendingAsk =
  | {
      kind: "permission";
      ask_id: string;
      title: string;
      detail: string | null;
      options: Array<{ option_id: string; label: string; option_kind: string }>;
    }
  | {
      kind: "user_input";
      request_id: string;
      questions: Array<{
        question_id: string;
        header: string;
        question: string;
        options: Array<{ label: string; description: string }>;
        multi_select: boolean;
        allow_other: boolean;
      }>;
    }
  | {
      /** A key request the owner has not answered. It waits after its turn ends. */
      kind: "credential_request";
      request: CredentialRequestRowBody;
    };

export interface ConversationValue {
  first_unread_owner_message_at: number | null;
  /** When the waiting ask was raised: the newest question or permission ask, or the key request
   *  that waits. A stored record from before the field has none. */
  latest_ask_at?: number | null;
  /** The newest message to the owner. A stored record from before the field has none. */
  latest_owner_message_sequence?: number | null;
  /** The ask that waits on the owner, while it waits and fits the record. */
  pending_ask?: PendingAsk | null;
  latest_sequence: number;
  owner_read_through_sequence: number;
  latest_agent_activity_sequence: number;
  latest_agent_activity_at: number | null;
  error_acknowledged_through_sequence: number;
  lifecycle_summary: LifecycleSummary;
  attention: AttentionKnowledge;
}

export interface AddressValue {
  owner_kind: "ticket" | "manager" | "chief";
  owner_id: string;
  conversation_id: string;
  current: boolean;
  parent_kind: "manager" | "chief" | null;
  parent_id: string | null;
}

export interface TotalsValue {
  child_count: number;
  distinct_conversation_count: number;
}

export interface ProjectValue {
  name: string;
}

export interface TicketRecord {
  kind: "ticket";
  id: string;
  value: TicketValue | BrokenTicketValue;
}

export interface ManagerRecord {
  kind: "manager";
  id: string;
  value: ManagerValue;
}

export interface ChiefRecord {
  kind: "chief";
  id: string;
  value: ChiefValue;
}

export interface ConversationRecord {
  kind: "conversation";
  id: string;
  value: ConversationValue;
}

export interface AddressRecord {
  kind: "address";
  id: string;
  value: AddressValue;
}

export interface TotalsRecord {
  kind: "totals";
  id: string;
  value: TotalsValue;
}

export interface ProjectRecord {
  kind: "project";
  id: string;
  value: ProjectValue;
}

export type NavigationRecord = TicketRecord | ManagerRecord | ChiefRecord | GoalRecord | ConversationRecord | AddressRecord | TotalsRecord | ProjectRecord;

export interface Continuity {
  scope: string;
  schema_version: number;
  semantics: "attention-knowledge-v11-recap-freshness";
  epoch: string;
  revision: string;
}

export interface Snapshot {
  scope: string;
  schema_version: number;
  semantics: "attention-knowledge-v11-recap-freshness";
  epoch: string;
  revision: string;
  records: Array<NavigationRecord>;
}

export interface RevisionBatch {
  scope: string;
  schema_version: number;
  semantics: "attention-knowledge-v11-recap-freshness";
  epoch: string;
  base_revision: string;
  revision: string;
  upserts: Array<NavigationRecord>;
  deletes: Array<RecordKey>;
}

export interface JournalPage {
  scope: string;
  schema_version: number;
  semantics: "attention-knowledge-v11-recap-freshness";
  epoch: string;
  revision: string;
  batches: Array<RevisionBatch>;
  has_more: boolean;
}

export type ResetReason = "invalid_cursor" | "incompatible_continuity" | "expired_history" | "future_cursor" | "journal_gap" | "subscriber_overflow";

export interface Cursor {
  scope: string;
  schema_version: number;
  semantics: "attention-knowledge-v11-recap-freshness";
  epoch: string;
  revision: string;
  wire_version: 2;
}

export interface CurrentAvailability {
  state: "current";
  generation: string;
  reason: null;
}

export interface SignalPermit {
  scope: string;
  runtime_epoch: string;
  installation_id: string;
  generation: string;
}

export interface CurrentAuthority {
  delivery_session_id: string;
  availability: CurrentAvailability;
  permit: SignalPermit;
}

export interface CurrentSnapshotResponse {
  wire_version: 2;
  mode: "current";
  authority: CurrentAuthority;
  cursor: string;
  snapshot: Snapshot;
}

export type SnapshotResponse = CurrentSnapshotResponse;

export interface BatchEnvelope {
  wire_version: 2;
  authority: CurrentAuthority;
  batch: RevisionBatch;
}

export interface Reset {
  wire_version: 2;
  reason: "invalid_cursor" | "incompatible_continuity" | "expired_history" | "future_cursor" | "journal_gap" | "subscriber_overflow";
  snapshot_url: string;
}

export interface ReplayPage {
  batches: Array<RevisionBatch>;
  has_more: boolean;
}

export type ViewSection = "rail_parents" | "rail_tickets" | "children" | "settled" | "unread" | "review" | "goals";

export type ViewGroup = "all" | "awaiting_approval" | "awaiting_answer" | "assigned" | "awaiting_reply" | "errored" | "backlog" | "agent" | "status_awaiting_approval" | "empty" | "blocked" | "done";

export interface ViewOwner {
  kind: "chief" | "manager" | "ticket" | "goal";
  id: string;
}

export interface ViewWindowRequest {
  section: "rail_parents" | "rail_tickets" | "children" | "settled" | "unread" | "review" | "goals";
  owner: ViewOwner | null;
  group: "all" | "awaiting_approval" | "awaiting_answer" | "assigned" | "awaiting_reply" | "errored" | "backlog" | "agent" | "status_awaiting_approval" | "empty" | "blocked" | "done";
  child_filter: "all" | "active" | "backlogged" | "done";
  anchor: string | null;
  direction: "after" | "before";
  limit: number;
}

export interface ReviewHistoryKey {
  kind: "ticket" | "conversation";
  id: string;
}

export interface ReviewSummary {
  skipped: number;
  new: number;
}

export interface ViewRequest {
  projection_version: 7;
  scope_generation: number;
  locale: string;
  selected: ViewOwner | null;
  selected_conversation_id: string | null;
  review_conversation_ids: Array<string>;
  review_skipped_keys: Array<ReviewHistoryKey>;
  review_priority_keys: Array<ReviewHistoryKey>;
  windows: Array<ViewWindowRequest>;
}

export interface ViewContentReference {
  owner: ViewOwner;
  version: string;
  utf8_bytes: number;
}

/** The server's decision about a Ticket goes out with it. A stored record does not hold it. */
export interface ViewTicketValue extends TicketPresentation {
  title: string;
  recap: string;
  recap_preview: string;
  recap_updated_at: number | null;
  recap_stage_changed: boolean;
  worker_type: string | null;
  stage_label: string;
  ceiling_label?: string;
  workflow_label: string;
  stage: string;
  ticket_status: string;
  blocked: boolean;
  updated_at: number;
  created_at: number;
  worker_step_claim_out: boolean;
  deadline: string | null;
  project_id: string | null;
  manager_kind: string;
  manager_id: string | null;
  conversation_id: string | null;
  is_backlogged: boolean;
  ceiling: string;
  ceiling_holder: PrincipalValue;
  proposal_field: string | null;
  proposal_revision: number;
  proposal_created_at: number | null;
  stage_ownership: string | null;
  gating_field: string | null;
  terminal: boolean;
  locale: string;
  machine_id: string;
  recap_reference: ViewContentReference | null;
}

export interface ViewBrokenTicketValue extends TicketPresentation {
  title: string;
  recap: string;
  recap_preview: string;
  recap_updated_at: number | null;
  recap_stage_changed: boolean;
  worker_type: string | null;
  stage: string;
  ticket_status: "errored";
  integrity_error: NavigationTicketIntegrityIssue;
  deadline: string | null;
  project_id: string | null;
  manager_kind: string;
  manager_id: string | null;
  conversation_id: string | null;
  locale: string;
  machine_id: string;
  updated_at: number;
  created_at: number;
  is_backlogged: boolean;
  recap_reference: ViewContentReference | null;
}

export interface ViewManagerValue {
  sidebar_position: number;
  updated_at: number;
  title: string;
  recap: string;
  recap_preview: string;
  recap_updated_at: number | null;
  created_at: number;
  project_id: string;
  settled: boolean;
  conversation_id: string | null;
  recap_reference: ViewContentReference | null;
}

export interface ViewSettledManagerValue {
  title: string;
  created_at: number;
  updated_at: number;
  settled: true;
  conversation_id: string | null;
}

export interface ViewConversationValue {
  first_unread_owner_message_at: number | null;
  latest_ask_at?: number | null;
  latest_owner_message_sequence?: number | null;
  pending_ask?: PendingAsk | null;
  owner_read_through_sequence: number;
  error_acknowledged_through_sequence: number;
  attention: AttentionKnowledge;
}

export interface ViewTicketRecord {
  kind: "ticket";
  id: string;
  value: ViewTicketValue | ViewBrokenTicketValue;
}

export interface ViewManagerRecord {
  kind: "manager";
  id: string;
  value: ViewManagerValue;
}

export interface ViewSettledManagerRecord {
  kind: "manager";
  id: string;
  value: ViewSettledManagerValue;
}

export interface ViewConversationRecord {
  kind: "conversation";
  id: string;
  value: ViewConversationValue;
}

export type ViewRecord = ViewTicketRecord | ViewManagerRecord | ViewSettledManagerRecord | ViewConversationRecord | ChiefRecord | GoalRecord | AddressRecord | ProjectRecord;

export interface ViewWindow {
  window_id: string;
  request: ViewWindowRequest;
  members: Array<RecordKey>;
  total: number;
  previous: string | null;
  next: string | null;
  forward_overlap: string | null;
  backward_overlap: string | null;
}

export interface ViewCounts {
  running_conversations: number;
  out_claims: number;
  review: number;
  unread: number;
  settled: number;
}

export interface ReviewConversationContext {
  conversation_id: string;
  canonical_address_id: string | null;
}

export interface ViewContent {
  records: Array<ViewRecord>;
  windows: Array<ViewWindow>;
  counts: ViewCounts;
  review_context: Array<ReviewConversationContext>;
  review_summary: ReviewSummary;
}

export interface ViewIdentity {
  wire_version: 3;
  projection_version: 7;
  view_id: string;
  scope_generation: number;
  ordering_generation: string;
  coverage: Continuity;
  content_version: string;
}

export interface CurrentViewSnapshot {
  wire_version: 3;
  projection_version: 7;
  view_id: string;
  scope_generation: number;
  ordering_generation: string;
  coverage: Continuity;
  content_version: string;
  event: "snapshot";
  mode: "current";
  authority: CurrentAuthority;
  content: ViewContent;
}

export type ViewSnapshot = CurrentViewSnapshot;

export interface ViewPatch {
  wire_version: 3;
  projection_version: 7;
  view_id: string;
  scope_generation: number;
  ordering_generation: string;
  coverage: Continuity;
  content_version: string;
  event: "patch";
  authority: CurrentAuthority;
  previous_coverage: Continuity;
  previous_content_version: string;
  upserts: Array<ViewRecord>;
  evictions: Array<RecordKey>;
  windows: Array<ViewWindow>;
  counts: ViewCounts;
  review_context: Array<ReviewConversationContext>;
  review_summary: ReviewSummary;
}

export interface ViewCheckpoint {
  wire_version: 3;
  projection_version: 7;
  view_id: string;
  scope_generation: number;
  ordering_generation: string;
  coverage: Continuity;
  content_version: string;
  event: "checkpoint";
  authority: CurrentAuthority;
  previous_coverage: Continuity;
}

export interface ViewReset {
  event: "reset";
  wire_version: 3;
  view_id: string;
  scope_generation: number;
  reason: "authority_changed" | "source_changed" | "overflow" | "view_unavailable";
}

/** The answer to a scope change on the same subscription: a patch that also moves the view and scope. */
export interface ViewRescope extends Omit<ViewPatch, "event"> {
  event: "rescope";
  /** Present when `windows` holds only the changed windows: the identities of all windows, in order. */
  window_order?: Array<string>;
}

export type ViewFrame = ViewSnapshot | ViewPatch | ViewRescope | ViewCheckpoint | ViewReset;

export interface ReviewProposalItem {
  review_item_type: "proposal";
  ticket_id: string;
  field: string;
  title: string;
  waiting_since: number;
}

export interface NavigationReviewProposalItem {
  review_item_type: "proposal";
  ticket_id: string;
  field: string;
  title: string;
  waiting_since: number;
  proposal_field: string;
  proposal_revision: number;
}

export interface ReviewMessageItem {
  review_item_type: "message";
  conversation_id: string;
  address_id: string;
  owner_kind: "ticket" | "manager" | "chief";
  owner_id: string;
  title: string;
  waiting_since: number;
  /** The newest message to the owner in this conversation. The device's skip list reads it to tell a changed card. */
  latest_sequence?: number | null;
  recap: string;
  recap_reference: ViewContentReference | null;
}

export interface ReviewTicketItem {
  review_item_type: "ticket";
  ticket_id: string;
  title: string;
  waiting_since: number;
  proposal: ReviewProposalItem | null;
  messages: Array<ReviewMessageItem>;
}

/** A question, permission ask or key request waits on an answer only the owner can give. */
export interface ReviewAskItem {
  review_item_type: "ask";
  conversation_id: string;
  /** The Manager's or Chief's canonical address, which is how the queue holds this card. A Ticket's ask is held by the Ticket. */
  address_id: string | null;
  owner_kind: "ticket" | "manager" | "chief";
  owner_id: string;
  title: string;
  waiting_since: number;
  recap: string;
  recap_reference: ViewContentReference | null;
  /** The ask as the conversation's record names it. Null when the record does not carry it. */
  pending_ask: PendingAsk | null;
}

export interface NavigationReviewTicketItem {
  review_item_type: "ticket";
  ticket_id: string;
  title: string;
  waiting_since: number;
  proposal: NavigationReviewProposalItem | null;
  messages: Array<ReviewMessageItem>;
  ask: ReviewAskItem | null;
}

export type ReviewItem = ReviewTicketItem | ReviewMessageItem;

export type NavigationReviewItem = NavigationReviewTicketItem | ReviewMessageItem | ReviewAskItem;
