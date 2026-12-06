/**
 * What each Ticket decision does to its stage, fields, proposal, ceiling and holder. Pure: the
 * write layer applies a Decision, and these functions only compute it.
 */
import { OWNER, legacyActor, PlannerError, type Principal } from '../../../core/contracts.ts';
import type { WorkflowDefinition } from '../../../worker_types/contracts.ts';
import type { Ticket, TicketFieldApproval } from '../../contracts.ts';
import * as admission from '../admission.ts';
import { same_principal } from '../review_transfer.ts';
import * as stages from './stages.ts';
import { approval_onward, edited_ceiling } from './review.ts';
export type Decision = Pick<
  Ticket,
  'field_values' | 'field_approvals' | 'pending_proposal' | 'stage' | 'ceiling' | 'ceiling_holder'
>;
export function from_ticket(ticket: Ticket): Decision {
  return {
    field_values: { ...ticket.field_values },
    field_approvals: { ...ticket.field_approvals },
    pending_proposal: ticket.pending_proposal,
    stage: ticket.stage,
    ceiling: ticket.ceiling,
    ceiling_holder: ticket.ceiling_holder,
  };
}
/** Agents may propose only the current stage's field, and never on a terminal stage. */
export function check_agent_proposal(
  stage: string,
  field: string,
  {
    worker_type_definition: d,
  }: {
    worker_type_definition: WorkflowDefinition;
  },
): void {
  const s = stages.stage_definition(d, stage);
  if (s.is_terminal)
    throw new PlannerError('validation', 'no proposals on a terminal ticket', { stage });
  if (s.gating_field === null)
    throw new PlannerError('validation', 'ticket stage has no proposal field', { stage });
  if (field !== s.gating_field)
    throw new PlannerError('validation', 'agents may propose only the current gating field', {
      field,
      gating_field: s.gating_field,
      stage,
    });
}
type Definition = {
  worker_type_definition: WorkflowDefinition;
};
function accept_gating(
  ticket: Ticket,
  field: string,
  body: string,
  next_ceiling: string | null,
  next_holder: Principal | null,
  d: WorkflowDefinition,
  approval: TicketFieldApproval | null = null,
): Decision {
  const target = stages.advance_target(d, ticket.stage);
  if (target === null) throw new PlannerError('validation', 'stage has no advance target');
  const approvals = { ...ticket.field_approvals };
  delete approvals[field];
  if (approval !== null) approvals[field] = approval;
  return {
    ...from_ticket(ticket),
    field_values: { ...ticket.field_values, [field]: body },
    field_approvals: approvals,
    pending_proposal: null,
    stage: target,
    ceiling: next_ceiling ?? ticket.ceiling,
    ceiling_holder: next_ceiling === null ? ticket.ceiling_holder : next_holder!,
  };
}
export function decide_file_proposal(
  ticket: Ticket,
  o: Definition & {
    body: string;
    principal: Principal;
    now: number;
    parked_destination: Principal | null;
  },
): Decision {
  admission.validate_body(o.body, 'proposal body');
  const field = stages.gating_field(o.worker_type_definition, ticket.stage);
  if (field === null) throw new PlannerError('validation', 'ticket stage has no proposal field');
  check_agent_proposal(ticket.stage, field, o);
  if (o.parked_destination === null)
    return accept_gating(ticket, field, o.body, null, null, o.worker_type_definition, {
      method: 'auto_accept',
      principal: null,
      display_label: 'Auto-accepted',
    });
  return {
    ...from_ticket(ticket),
    pending_proposal: {
      field,
      body: o.body,
      proposed_by: legacyActor(o.principal),
      created_at: o.now,
    },
    ceiling_holder: o.parked_destination,
  };
}
function pending(ticket: Ticket, field: string, d: WorkflowDefinition) {
  if (ticket.pending_proposal === null)
    throw new PlannerError('not_found', 'no pending proposal', { ticket_id: ticket.id });
  if (field !== ticket.pending_proposal.field || field !== stages.gating_field(d, ticket.stage))
    throw new PlannerError('validation', 'proposal field is not the current gate', { field });
  return ticket.pending_proposal;
}
export function decide_accept(
  ticket: Ticket,
  o: Definition & {
    field: string;
    next_ceiling: string | null;
    next_holder: Principal | null;
    approval: TicketFieldApproval;
  },
): Decision {
  const proposal = pending(ticket, o.field, o.worker_type_definition);
  const onward = approval_onward({
    stage: ticket.stage,
    holder: ticket.ceiling_holder,
    next_ceiling: o.next_ceiling,
    next_holder: o.next_holder,
    workflow: o.worker_type_definition,
  });
  return accept_gating(
    ticket,
    o.field,
    proposal.body,
    onward.ceiling,
    onward.ceiling_holder,
    o.worker_type_definition,
    o.approval,
  );
}
export function decide_complete_user_owned_gate(
  ticket: Ticket,
  o: Definition & {
    field: string;
    new_body: string;
    principal: Principal;
  },
): Decision {
  admission.validate_body(o.new_body, 'field value');
  const d = o.worker_type_definition;
  const s = stages.stage_definition(d, ticket.stage);
  if (s.is_terminal)
    throw new PlannerError('validation', 'terminal tickets have no gate to complete', {
      field: o.field,
    });
  require_field(d, o.field);
  if (ticket.field_values[o.field] !== undefined)
    throw new PlannerError('validation', 'field is already settled', { field: o.field });
  if (o.field !== s.gating_field)
    throw new PlannerError('validation', 'only the current user-owned gate can be completed', {
      field: o.field,
      gating_field: s.gating_field,
      stage: ticket.stage,
    });
  if (stages.stage_ownership_mode(ticket.stage, o) !== 'user')
    throw new PlannerError(
      'agent_forbidden',
      'only a user-owned stage can be completed with a direct value',
      { field: o.field, stage: ticket.stage },
    );
  if (ticket.pending_proposal !== null)
    throw new PlannerError(
      'validation',
      'a pending proposal must be resolved before direct completion',
      { field: o.field },
    );
  if (ticket.step_attempt?.state === 'active')
    throw new PlannerError('already_running', 'ticket control is active', {
      ticket_id: ticket.id,
      step_attempt_state: ticket.step_attempt.state,
    });
  const target = stages.advance_target(d, ticket.stage);
  if (target === null) throw new PlannerError('validation', 'stage has no advance target');
  return accept_gating(ticket, o.field, o.new_body, target, o.principal, d);
}
function require_field(d: WorkflowDefinition, field: string): void {
  if (!d.fields.some((f) => f.id === field))
    throw new PlannerError('validation', 'unknown ticket field', { field });
}
export function decide_edit_settled_field(
  ticket: Ticket,
  o: Definition & {
    field: string;
    new_body: string;
  },
): Decision {
  admission.validate_body(o.new_body, 'field value');
  require_field(o.worker_type_definition, o.field);
  if (ticket.field_values[o.field] === undefined)
    throw new PlannerError(
      'validation',
      'field has no settled value to edit; a Stage still waiting for its answer is completed, not edited',
      { field: o.field },
    );
  if (!stages.field_is_passed(o.field, ticket.stage, o))
    throw new PlannerError('validation', 'field is not yet passed', { field: o.field });
  const approvals = { ...ticket.field_approvals };
  if (ticket.field_values[o.field] !== o.new_body) delete approvals[o.field];
  return {
    ...from_ticket(ticket),
    field_values: { ...ticket.field_values, [o.field]: o.new_body },
    field_approvals: approvals,
  };
}
export function decide_reject(
  ticket: Ticket,
  o: Definition & {
    principal: Principal;
    has_guidance: boolean;
  },
): Decision {
  if (ticket.step_attempt?.state === 'active')
    throw new PlannerError(
      'already_running',
      'the ticket worker is already revising this proposal',
    );
  if (stages.stage_definition(o.worker_type_definition, ticket.stage).is_terminal)
    throw new PlannerError('validation', 'terminal tickets cannot be rejected');
  if (o.has_guidance && ticket.conversation_id === null)
    throw new PlannerError('validation', 'ticket has no existing worker session');
  const field = stages.gating_field(o.worker_type_definition, ticket.stage);
  if (field === null) throw new PlannerError('validation', 'ticket has no approval item to reject');
  pending(ticket, field, o.worker_type_definition);
  return {
    ...from_ticket(ticket),
    pending_proposal: null,
    ceiling_holder: same_principal(o.principal, OWNER) ? OWNER : ticket.ceiling_holder,
  };
}
export function decide_set_ceiling(
  ticket: Ticket,
  o: Definition & {
    ceiling: string;
  },
): Decision {
  const ceiling = edited_ceiling({
    ticket_id: ticket.id,
    stage: ticket.stage,
    ceiling: ticket.ceiling,
    has_pending_proposal: ticket.pending_proposal !== null,
    requested: o.ceiling,
    workflow: o.worker_type_definition,
  });
  return { ...from_ticket(ticket), ceiling };
}
export function decide_set_ceiling_holder(ticket: Ticket, holder: Principal): Decision {
  return { ...from_ticket(ticket), ceiling_holder: holder };
}
