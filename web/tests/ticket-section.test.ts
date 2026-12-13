import { describe, expect, it } from 'vitest';
import type { TicketDetail } from '../src/lib/types';
import { finalApprovalFor, type WorkerTypeManifest } from '../src/lib/lifecycle';
import type { TicketRecord } from '../src/lib/navigation/contracts';
import { createNavigationCollection } from './support/navigation/collection';
import { createNavigationKnowledge } from '../src/lib/navigation/knowledge';
import { settledFieldEdit, ticketSection, ticketSectionFacts, ticketSectionHeading, ticketSectionFieldState, ticketSectionRunLabel } from '../src/lib/ticketSection';
import { currentSnapshot, continuity, conversation } from './support/navigation/fixtures';

const record:(TicketRecord & {value:import('../src/lib/navigation/contracts').TicketValue})={kind:'ticket',id:'ticket',value:{title:'Ticket',recap:'',recap_preview:'',recap_updated_at:null,recap_stage_changed:false,worker_type:'coding',stage_label:'Plan',workflow_label:'Coding',stage:'needs_plan',
  gating_field:'plan',stage_ownership:'worker',terminal:false,ticket_status:'awaiting_approval',blocked:false,created_at:1,updated_at:2,
  worker_step_claim_out:false,deadline:null,project_id:null,manager_kind:'chief',manager_id:null,
  conversation_id:'conversation',is_backlogged:false,ceiling:'needs_plan',ceiling_holder:{kind:'chief',id:'chief'},
  proposal_field:'plan',proposal_created_at:1,proposal_id:2,machine_id:'75a49e78-97de-4e28-8dc5-79646761c46f',locale:'en'}};
const configuration:WorkerTypeManifest={worker_type:'coding',label:'Coding',stages:[
  {id:'needs_plan',label:'Plan',gating_field:'plan',ownership_mode:'worker',is_terminal:false},
  {id:'done',label:'Done',gating_field:null,ownership_mode:null,is_terminal:true}],
  fields:[{id:'plan',label:'Plan'}],advance:{needs_plan:'done'},ceiling_range:['needs_plan','done'],default_ceiling:'needs_plan',
  worker_profile_id:'coding',default_backend:'codex',default_model:null,default_reasoning_effort:null};
const detail:TicketDetail={id:'ticket',title:'Ticket',worker_type:'coding',stage:'needs_plan',ceiling:'needs_plan',
  ceiling_holder:{kind:'chief',id:'chief'},ticket_status:'awaiting_approval',is_backlogged:false,blocked:false,manager_id:null,
  conversation_id:'conversation',conversation_history:[],employee_backend:'codex',employee_launch_model:null,
  employee_launch_reasoning_effort:null,employee_configuration_editable:false,manager_title:null,
  field_values:{},pending_proposal:{field:'plan',body:'Exact body',proposed_by:'agent',created_at:1,proposal_id:2}};

describe('Ticket section presentation',()=>{
  it('shows final approval and completion without a Consequences stage',()=>{
    const pending=ticketSection(detail,configuration)!;
    expect(finalApprovalFor(pending.lifecycle, pending.record.value.stage)).toBe(true);
    expect(pending.lifecycle.advance.needs_plan).toBe('done');
    const completed=ticketSection({...detail,stage:'done',ceiling:'done',ticket_status:'empty',pending_proposal:null,field_values:{plan:'Exact body'}},configuration)!;
    expect(completed.record.value).toMatchObject({stage:'done',terminal:true,gating_field:null,proposal_field:null});
    expect(ticketSectionFieldState(completed,null,'plan')).toBe('completed');
  });
  it('uses the loaded detail without a matching navigation or configuration tuple',()=>{
    const changed={...detail,stage:'done',pending_proposal:null};
    expect(ticketSection(changed,configuration)).toMatchObject({detail:changed,record:{value:{stage:'done',terminal:true,gating_field:null}}});
    const olderProposal={...detail,pending_proposal:{...detail.pending_proposal!,proposal_id:1}};
    expect(ticketSection(olderProposal,configuration)?.detail).toBe(olderProposal);
    const changedConfiguration={...configuration,stages:configuration.stages.map(stage=>({...stage,gating_field:null}))};
    expect(ticketSection(detail,changedConfiguration)?.record.value.gating_field).toBeNull();
  });
  it('reprojects held section knowledge after same-publication runtime loss without erasing durable facts',()=>{
    const adapter=createNavigationCollection(),knowledge=createNavigationKnowledge();
    try {
      const unread=conversation('conversation',0,true,false);
      unread.value.attention.current!.awaiting_answer=false;
      adapter.publishSnapshot(currentSnapshot({...continuity,records:[record,unread]}),'section');
      const view=knowledge.accept(adapter.getPublication()!),section=ticketSection(detail,configuration)!;
      expect(ticketSectionHeading(section,view)).toBe('Waiting at');
      expect(ticketSectionFieldState(section,view,'plan')).toBe('current-awaiting-approval');
      const lost=knowledge.loseRuntime()!;
      expect(lost.publication).toBe(view.publication);
      // Runtime loss does not remove the loaded section.
      expect(ticketSection(detail,configuration)).toBeDefined();
      expect(ticketSectionHeading(section,lost)).toBe('Waiting at');
      expect(ticketSectionFieldState(section,lost,'plan')).toBe('current-awaiting-approval');
      // The server's last decision stays; only the conversation facts become unknown.
      expect(ticketSectionFacts(section,lost)).toMatchObject({group:'status_awaiting_approval',awaiting_reply:true,awaiting_answer:null,
        conversation_signal:{message_for_owner:true}});
      expect(ticketSectionFacts(section,{...lost,conversations:new Map()}).conversation_signal).toEqual({});
    } finally {adapter.destroy();}
  });
  it('shows when a busy Worker needs an answer and when work resumes',()=>{
    const adapter=createNavigationCollection(),knowledge=createNavigationKnowledge();
    try {
      const section=ticketSection({...detail,ticket_status:'agent_owned',pending_proposal:null},configuration)!;
      const held={...record,value:{...record.value,ticket_status:'agent_owned',proposal_field:null,proposal_created_at:null,proposal_id:0}};
      const idle=conversation('conversation',0,false,false);
      idle.value.attention.current!.activity='idle';
      idle.value.attention.current!.signal.working=false;
      idle.value.attention.current!.awaiting_answer=false;
      adapter.publishSnapshot(currentSnapshot({...continuity,records:[held,idle]}),'held-idle');
      expect(ticketSectionHeading(section,knowledge.accept(adapter.getPublication()!))).toBe('At');
      const ask=conversation('conversation',0,false,false);
      adapter.publishSnapshot(currentSnapshot({...continuity,revision:'1',records:[held,ask]}),'held-ask');
      expect(ticketSectionHeading(section,knowledge.accept(adapter.getPublication()!))).toBe('Waiting for your answer at');
      const resumed=conversation('conversation',0,false,false);
      resumed.value.attention.current!.activity='working';
      resumed.value.attention.current!.awaiting_answer=false;
      adapter.publishSnapshot(currentSnapshot({...continuity,revision:'2',records:[held,resumed]}),'held-working');
      expect(ticketSectionHeading(section,knowledge.accept(adapter.getPublication()!))).toBe('Currently working on');
      // Until the live view holds the Ticket, the page shows it as resting.
      expect(ticketSectionHeading(section,null)).toBe('Waiting at');
    } finally {adapter.destroy();}
  });
  it('names a blocked Ticket with a parked proposal as blocked in the heading and the stage marker',()=>{
    const adapter=createNavigationCollection(),knowledge=createNavigationKnowledge();
    try {
      // A live blocker outranks the proposal: the server's status is blocked.
      const blocked={...record,value:{...record.value,ticket_status:'blocked',blocked:true,ceiling_holder:{kind:'owner',id:'owner'}}};
      adapter.publishSnapshot(currentSnapshot({...continuity,records:[blocked]}),'blocked');
      const view=knowledge.accept(adapter.getPublication()!);
      const section=ticketSection({...detail,ticket_status:'blocked',blocked:true,ceiling_holder:{kind:'owner',id:'owner'}},configuration)!;
      expect(ticketSectionHeading(section,view)).toBe('Blocked on');
      expect(ticketSectionFieldState(section,view,'plan')).toBe('current-waiting');
      expect(ticketSectionRunLabel(section,view)).toBeNull();
    } finally {adapter.destroy();}
  });
  it('sends a settled-field edit with the exact text it replaces',()=>{
    expect(settledFieldEdit('plan','New plan','Exact body\n')).toEqual({
      field_values:{plan:'New plan'},replaced_field_values:{plan:'Exact body\n'}});
    expect(settledFieldEdit('plan','First text','')).toEqual({field_values:{plan:'First text'},replaced_field_values:{plan:''}});
  });
});
