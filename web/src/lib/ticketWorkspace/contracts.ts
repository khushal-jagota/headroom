// Maintained by hand. It mirrors server/tickets/contracts.ts.
import type { LaunchConfiguration } from "../../../../server/drivers/core/launch_configuration.ts";
import type { TicketLocale } from "../../../../server/tickets/contracts.ts";

export interface WorkspaceProposal {
  field: string;
  body: string;
  proposed_by: string;
  created_at: number;
  proposal_id: number;
}

export interface WorkspaceBlocker {
  ticket_id: string;
  title: string;
  stage: string;
  href: string;
}

export interface WorkspaceBlockers {
  blocked_by: Array<WorkspaceBlocker>;
}

export interface WorkspaceFieldSummary {
  byte_count: number;
  revision: string;
}

export interface UnresolvedDecisionFeedback {
  decision_id: string;
  status: "uncertain" | "refused" | "discarded";
  message: string;
}

export interface WorkflowControlStage {
  id: string;
  label: string;
  gating_field: string | null;
  is_terminal: boolean;
  ownership_mode: "worker" | "user" | null;
}

export interface WorkflowControlsManifest {
  worker_type: string | null;
  label: string;
  stages: Array<WorkflowControlStage>;
  fields: Array<WorkerTypeManifestField>;
  advance: Record<string, string>;
  ceiling_range: Array<string>;
  default_ceiling: string;
  worker_profile_id: string | null;
}

export interface WorkerTypeManifestField {
  id: string;
  label: string;
}

export interface ValidWorkspaceTicket extends LaunchConfiguration<string, string | null> {
  id: string;
  title: string;
  worker_type: string | null;
  workflow: WorkflowControlsManifest;
  locale: TicketLocale;
  machine_id: string;
  employee_configuration_editable: boolean;
  stage: string;
  ticket_status: string;
  worker_error_reason?: string;
  is_backlogged: boolean;
  blocked: boolean;
  blocker_summary: WorkspaceBlockers;
  ceiling: string;
  ceiling_holder: Principal;
  manager: Principal;
  deadline: string | null;
  starting_branch: string | null;
  project_id: string | null;
  project: string | null;
  manager_id: string | null;
  manager_title: string | null;
  conversation_id: string | null;
  recap: string;
  /** The resource body carries the recap's two times; the plain HTTP answer omits them. */
  recap_updated_at?: number | null;
  recap_stage_changed?: boolean;
  recap_requested_at?: number | null;
  record_sha256: string;
  field_values: Record<string, string>;
  field_summaries: Record<string, WorkspaceFieldSummary>;
  field_approvals: Record<string, TicketFieldApproval>;
  unresolved_decision_feedback: Array<UnresolvedDecisionFeedback>;
  pending_proposal: WorkspaceProposal | null;
  created_at: number;
  updated_at: number;
}

export interface Principal {
  kind: "owner" | "chief" | "manager" | "ticket" | "unidentified";
  id: string;
}

export interface TicketFieldApproval {
  method: "explicit_accept" | "auto_accept" | "unknown";
  principal: Principal | null;
  display_label: string;
}

export interface WorkspaceFieldBody {
  ticket_id: string;
  field: string;
  value: string;
  revision: string;
}

export interface BrokenTicketProjection {
  recap: string;
  recap_updated_at: number | null;
  recap_stage_changed: boolean;
  id: string;
  title: string;
  worker_type: string;
  stage: string;
  ticket_status: "errored";
  integrity_error: TicketIntegrityIssue;
}

export interface TicketIntegrityIssue {
  reason: string;
}

export type WorkspaceTicket = ValidWorkspaceTicket | BrokenTicketProjection;
