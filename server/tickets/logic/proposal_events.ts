/** The facts that an agent's own chat keeps when it files or decides a proposal. */
import {
  ProposalDecidedEventPayload,
  ProposalFiledEventPayload,
} from '../../conversation/events.ts';
import type { Ticket } from '../contracts.ts';

/** The field's name in this Ticket's workflow, such as "What Changes". */
function field_label(ticket: Ticket, field: string): string {
  return ticket.workflow.fields.find((candidate) => candidate.id === field)?.label ?? field;
}

/** The agent filed the proposal for the Stage that the Ticket was at. */
export function proposal_filed_event(
  ticket: Ticket,
  filed_stage: string,
): ProposalFiledEventPayload {
  const field =
    ticket.workflow.stages.find((stage) => stage.id === filed_stage)?.gating_field ?? filed_stage;
  return new ProposalFiledEventPayload({
    ticket_id: ticket.id,
    ticket_title: ticket.title,
    field_label: field_label(ticket, field),
  });
}

/** The agent approved or sent back the proposal for this field. */
export function proposal_decided_event(
  ticket: Ticket,
  field: string,
  decision: 'approve' | 'send_back',
): ProposalDecidedEventPayload {
  return new ProposalDecidedEventPayload({
    ticket_id: ticket.id,
    ticket_title: ticket.title,
    field_label: field_label(ticket, field),
    decision,
  });
}
