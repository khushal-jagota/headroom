// One Ticket, read by every screen that says whose it is and whether a worker has it.
//
// The server decides once (`decide_ticket_presentation`, the real rule). Each helper returns the words
// or the mark a reader actually sees from that one decision, so a test here fails when a screen
// stops showing what the server decided — not when a function is renamed.
import { decide_ticket_presentation } from "../../../server/tickets/logic/status_presentation";
import { WORK_ITEM_TICKET_GROUPS, type WorkItemTicketFacts } from "../../src/lib/workItemPresentation";
import { railMark } from "../../src/lib/railMark";
import { ticketSection, ticketSectionFieldState } from "../../src/lib/ticketSection";
import type { WorkflowManifest } from "../../src/lib/lifecycle";
import type { EffectiveNavigationView } from "../../src/lib/navigation/knowledge";
import type { TicketDetail } from "../../src/lib/types";
import type { FieldStageVisualState } from "../../src/lib/ui";

/** The server's inputs: the Ticket's stored facts and its conversation's facts. */
export type TicketFacts = {
  stage: string;
  ticket_status: string;
  stage_ownership: "worker" | "user";
  ceiling_holder: { kind: string; id: string };
  is_backlogged: boolean;
  blocked: boolean;
  working: boolean;
  last_turn_failed: boolean;
  awaiting_answer: boolean;
};

export function ticketFacts(overrides: Partial<TicketFacts> = {}): TicketFacts {
  return {
    stage: "needs_brief",
    ticket_status: "empty",
    stage_ownership: "worker",
    ceiling_holder: { kind: "owner", id: "owner" },
    is_backlogged: false,
    blocked: false,
    working: false,
    last_turn_failed: false,
    awaiting_answer: false,
    ...overrides
  };
}

// A Worker type whose Brief belongs to the worker, which is how most shipped types declare it.
const MANIFEST: WorkflowManifest = {
  worker_type: "coding",
  label: "Coding",
  stages: [
    { id: "needs_brief", label: "Brief", gating_field: "brief", is_terminal: false, ownership_mode: "worker" },
    { id: "needs_plan", label: "Plan", gating_field: "plan", is_terminal: false, ownership_mode: "worker" },
    { id: "done", label: "Done", gating_field: null, is_terminal: true, ownership_mode: null }
  ],
  advance: { needs_brief: "needs_plan", needs_plan: "done" },
  fields: [{ id: "brief", label: "Brief" }, { id: "plan", label: "Plan" }],
  ceiling_range: ["needs_brief", "needs_plan"],
  default_ceiling: "needs_brief",
  worker_profile_id: "panels-worker-coding"
};

function decided(facts: TicketFacts) {
  const stage = MANIFEST.stages.find((entry) => entry.id === facts.stage)!;
  return decide_ticket_presentation(
    { ...facts, gating_field: stage.gating_field, terminal: stage.is_terminal },
    { signal: { working: facts.working, message_for_owner: false }, awaiting_answer: facts.awaiting_answer, last_turn_failed: facts.last_turn_failed },
    false
  );
}

function row(facts: TicketFacts): WorkItemTicketFacts {
  return { id: "t_reading", title: "One Ticket", stage: facts.stage, ticket_status: facts.ticket_status,
    conversation_signal: { working: facts.working, message_for_owner: false }, ...decided(facts) };
}

/** The name of the mark the Ticket's sidebar row shows, or null for an idle row with no mark. */
export function workspaceMark(facts: TicketFacts): string | null {
  return railMark(row(facts))?.name ?? null;
}

/** The heading the Ticket sits under on the Manager page. */
export function managerHeading(facts: TicketFacts): string {
  const { group } = decided(facts);
  return WORK_ITEM_TICKET_GROUPS.find((definition) => definition.key === group)?.label ?? group;
}

/** The mark on the Ticket's own page, against the field its Stage is gated on. */
export function ticketPageMark(facts: TicketFacts): FieldStageVisualState {
  const detail = { id: "t_reading", title: "One Ticket", worker_type: "coding", stage: facts.stage, ceiling: "needs_plan",
    ceiling_holder: facts.ceiling_holder, ticket_status: facts.ticket_status, is_backlogged: facts.is_backlogged,
    blocked: facts.blocked, conversation_id: null, pending_proposal: null } as unknown as TicketDetail;
  const section = ticketSection(detail, MANIFEST)!;
  const view = { publication: { records: [{ kind: "ticket", id: "t_reading", value: decided(facts) }] },
    conversations: new Map() } as unknown as EffectiveNavigationView;
  const field = MANIFEST.stages.find((entry) => entry.id === facts.stage)?.gating_field ?? "brief";
  return ticketSectionFieldState(section, view, field);
}
