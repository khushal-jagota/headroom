import type { TicketValue } from './navigation/contracts';
import type { EffectiveNavigationView } from './navigation/knowledge';
import type { TicketDetail } from './types';
import type { WorkflowManifest } from './lifecycle';
import { buildLifecycle, ticketStageVisualStateFor, type Lifecycle } from './lifecycle';
import { navigationKnownBoolean, navigationConversationSignal } from './navigation/presentation';
import type { TicketPresentation } from '../../../server/tickets/logic/status_presentation';
import type { FieldStageVisualState } from './ui';

export type TicketSection = {
  readonly record: {readonly id:string; readonly value:Pick<TicketValue,
    'stage'|'gating_field'|'stage_ownership'|'terminal'|'ticket_status'|'ceiling'|'ceiling_holder'|
    'is_backlogged'|'blocked'|'conversation_id'|'proposal_field'|'proposal_created_at'|'proposal_id'|'worker_setup'>};
  readonly detail: TicketDetail;
  readonly lifecycle: Lifecycle;
};

/** Render the loaded Ticket directly. The server decides whether an action is valid. */
export function ticketSection(detail:TicketDetail | undefined,configuration:WorkflowManifest | undefined):TicketSection | undefined {
  if(!detail || !configuration) return undefined;
  const lifecycle=buildLifecycle(configuration),stage=configuration.stages.find(stage=>stage.id===detail.stage);
  return {detail,lifecycle,record:{id:detail.id,value:{
    stage:detail.stage,gating_field:stage?.gating_field ?? null,stage_ownership:stage?.ownership_mode ?? null,
    terminal:stage?.is_terminal ?? false,ticket_status:detail.ticket_status ?? 'empty',
    ceiling:detail.ceiling,ceiling_holder:detail.ceiling_holder,is_backlogged:detail.is_backlogged ?? false,
    blocked:detail.blocked ?? false,conversation_id:detail.conversation_id,
    proposal_field:detail.pending_proposal?.field ?? null,proposal_created_at:detail.pending_proposal?.created_at ?? null,
    proposal_id:detail.pending_proposal?.proposal_id ?? 0,worker_setup:detail.worker_setup ?? null,
  }}};
}

/** The PATCH body for an edit of a settled field. It names the text the edit replaces, the
 *  settled text the editor showed when editing began, and the server refuses the edit when the
 *  field changed since. */
export function settledFieldEdit(field:string,body:string,replaced:string):{field_values:Record<string,string>;replaced_field_values:Record<string,string>} {
  return {field_values:{[field]:body},replaced_field_values:{[field]:replaced}};
}

/** What the server decided about this Ticket. The page always asks the live view for its
 *  Ticket. Until that view arrives, the page shows the Ticket as resting. */
const RESTING:TicketPresentation={group:'empty',awaiting_approval:false,awaiting_agent_approval:false,assigned:false,agent_state:'idle'};
function decided(section:TicketSection,view:EffectiveNavigationView | null | undefined):TicketPresentation {
  const live=view?.publication.records.find(record=>record.kind==='ticket' && record.id===section.record.id);
  if(!live) return RESTING;
  const value=live.value as TicketPresentation;
  return {group:value.group,awaiting_approval:value.awaiting_approval,awaiting_agent_approval:value.awaiting_agent_approval,assigned:value.assigned,agent_state:value.agent_state};
}

/** The server's decision, with the conversation facts the live view knows. */
export function ticketSectionFacts(section:TicketSection,view:EffectiveNavigationView | null | undefined) {
  const row=section.record.value;
  const knowledge=row.conversation_id===null ? undefined : view?.conversations.get(row.conversation_id);
  return {
    ...decided(section,view),
    awaiting_reply:navigationKnownBoolean(knowledge?.message_for_owner),
    awaiting_answer:navigationKnownBoolean(knowledge?.awaiting_answer),
    ticket_status:row.ticket_status,
    conversation_signal:navigationConversationSignal(view,row.conversation_id),
  };
}

export function ticketSectionHeading(section:TicketSection,view:EffectiveNavigationView | null | undefined):string {
  const row=section.record.value,facts=ticketSectionFacts(section,view);
  switch(facts.group) {
    case 'awaiting_approval': case 'status_awaiting_approval': return 'Waiting at';
    case 'blocked': return 'Blocked on';
    case 'errored': return 'Error working on';
    case 'assigned': return 'Your step:';
  }
  return row.stage==='needs_brief' ? 'Waiting for'
    : facts.agent_state==='setting_up' ? 'Setting up'
    : facts.agent_state==='running_command' ? 'Running command for'
    : facts.agent_state==='working' ? 'Currently working on'
    : facts.group==='agent' || row.gating_field==='consequences' ? 'At' : 'Waiting at';
}

export function ticketSectionRunLabel(section:TicketSection,view:EffectiveNavigationView | null | undefined):string | null {
  const group=ticketSectionFacts(section,view).group;
  return group==='awaiting_approval' ? 'Awaiting approval' : group==='assigned' ? "You're on it" : null;
}

const MARKER_STATUS:Partial<Record<TicketPresentation['group'],string>>={
  awaiting_approval:'awaiting_approval',status_awaiting_approval:'awaiting_approval',assigned:'assigned',errored:'errored',agent:'agent_owned',
};
/** The stage marker shows the same group as the heading. */
export function ticketSectionFieldState(section:TicketSection,view:EffectiveNavigationView | null | undefined,field:string):FieldStageVisualState {
  const row=section.record.value,group=ticketSectionFacts(section,view).group;
  return ticketStageVisualStateFor(section.lifecycle,{ticketStage:row.stage,ticketStatus:MARKER_STATUS[group] ?? row.ticket_status,fieldName:field,
    fieldHasProposal:row.proposal_field===field && group!=='blocked'});
}
