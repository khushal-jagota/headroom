import { describe,it,expect } from 'vitest';
import { createNavigationPresentationCache } from '../src/lib/navigation/presentation';
import { createNavigationCollection } from './support/navigation/collection';
import { createNavigationKnowledge } from '../src/lib/navigation/knowledge';
import { currentSnapshot,continuity,conversation } from './support/navigation/fixtures';
import type { TicketRecord,NavigationRecord,ViewRecord } from '../src/lib/navigation/contracts';
import { buildWorkspaceRail } from '../src/lib/workspaceRail';

const ticket:(TicketRecord & {value:import('../src/lib/navigation/contracts').TicketValue})={kind:'ticket',id:'a',value:{title:'A',recap:'',recap_preview:'',recap_updated_at:null,recap_stage_changed:false,worker_type:'coding',stage_label:'Plan',workflow_label:'Coding',stage:'needs_plan',ticket_status:'empty',blocked:false,created_at:1,updated_at:1,worker_step_claim_out:false,deadline:null,project_id:'p',manager_kind:'manager',manager_id:'parent',conversation_id:'a-conversation',is_backlogged:false,ceiling:'needs_plan',ceiling_holder:{kind:'owner',id:'owner'},gating_field:'plan',proposal_field:null,proposal_id:0,proposal_created_at:null,stage_ownership:'worker',terminal:false,machine_id:'ee17b608-a449-4966-a808-a791ba7df1c7',locale:'external'}};
const records:NavigationRecord[]=[ticket,conversation('a-conversation'),{kind:'manager',id:'parent',value:{sidebar_position:0,title:'Parent',recap:'',recap_preview:'',recap_updated_at:null,created_at:1,updated_at:1,project_id:'p',settled:false,conversation_id:null}},{kind:'project',id:'p',value:{name:'Project'}}];

describe('application presentation',()=>{
  it('carries recap times into Ticket and Manager hover facts',()=>{
    const collection=createNavigationCollection(),knowledge=createNavigationKnowledge(),presentationFor=createNavigationPresentationCache();
    const timed=records.map(row=>row.kind==='ticket' ? {...row,value:{...row.value,recap:'Same recap',recap_updated_at:101}}
      : row.kind==='manager' ? {...row,value:{...row.value,recap:'Manager recap',recap_updated_at:102}} : row);
    try {
      collection.publishSnapshot(currentSnapshot({...continuity,records:timed}),'recap-times');
      const presentation=presentationFor(knowledge.accept(collection.getPublication()!));
      expect(presentation.ticketsById.get('a')?.recap_updated_at).toBe(101);
      const rail=buildWorkspaceRail(presentation.tickets,presentation.managers);
      expect(rail.items.find(item=>item.id==='parent')?.recap_updated_at).toBe(102);
    } finally {collection.destroy();}
  });

  it('shares one effective result and parent indexes while knowledge-only loss/read changes invalidate it',()=>{
    const collection=createNavigationCollection(),knowledge=createNavigationKnowledge(),presentationFor=createNavigationPresentationCache();
    try {
      collection.publishSnapshot(currentSnapshot({...continuity,records}),'initial');
      const view=knowledge.accept(collection.getPublication()!);
      const first=presentationFor(view);
      expect(presentationFor(view)).toBe(first);
      expect(first.managersById.get('parent')?.tickets[0]).toBe(first.ticketsById.get('a'));
      expect(first.ticketsByParent.get('manager:parent')?.[0]).toBe(first.ticketsById.get('a'));
      expect(first.ticketMastheadsById.get('a')?.project).toBe('Project');
      expect(first.ticketMastheadsById.get('a')?.locale).toBe('external');
      const missingParent={...view,publication:{...view.publication,records:view.publication.records.filter(record=>record.kind!=='manager')}};
      expect(presentationFor(missingParent).ticketMastheadsById.has('a')).toBe(false);
      expect(createNavigationPresentationCache()(view)).not.toBe(first);
      const lost=knowledge.loseRuntime()!;
      const next=presentationFor(lost);
      expect(lost.publication).toBe(view.publication);
      expect(next).not.toBe(first);
      expect(next.tickets[0].conversation_signal?.working).toBeUndefined();
      const read=knowledge.invalidateDurableFact('a-conversation','message_for_owner',10)!;
      expect(read.publication).toBe(view.publication);
      expect(presentationFor(read).tickets[0].conversation_signal?.message_for_owner).toBeUndefined();
      expect(presentationFor(read)).not.toBe(next);
      // A receipt beats a stale sidebar read position but never hides a newer message.
      const withMessage = (sequence: number) => knowledge.accept({...view.publication,
        records: records.map(row => row.kind === 'conversation'
          ? {...row, value: {...row.value, latest_owner_message_sequence: sequence}} : row)});
      expect(presentationFor(withMessage(11)).tickets[0].awaiting_reply).toBe(true);
      knowledge.loseRuntime();
      const confirmed = knowledge.invalidateDurableFact('a-conversation','message_for_owner',11)!;
      expect(presentationFor(confirmed).tickets[0].awaiting_reply).toBe(false);
      expect(presentationFor(withMessage(11)).tickets[0].awaiting_reply).toBe(false);
      expect(presentationFor(withMessage(12)).tickets[0].awaiting_reply).toBe(true);
      // Settled messages retain historical done/blocked Tickets, even when the
      // Ticket has no current conversation pointer and is absent from groups.
      const historicalRecords:NavigationRecord[]=[...records.map(record=>record.kind==='ticket' && !('integrity_error' in record.value)
        ? {...record,value:{...record.value,stage:'done',terminal:true,blocked:true,conversation_id:null}}
        : record.kind==='manager' ? {...record,value:{...record.value,settled:true}} : record),
        conversation('history'),{kind:'address',id:'historical-address',value:{owner_kind:'ticket',owner_id:'a',
          conversation_id:'history',current:false,parent_kind:'manager',parent_id:'parent'}}];
      collection.publishSnapshot(currentSnapshot({...continuity,revision:'1',records:historicalRecords}),'historical');
      const historical=presentationFor(knowledge.accept(collection.getPublication()!));
      expect(historical.messages.find(row=>row.parentId==='parent')?.conversationId).toBe('history');

      collection.publishSnapshot(currentSnapshot({...continuity,revision:'2',records:historicalRecords.map(record=>
        record.kind==='conversation' && record.id==='history' ? conversation('history',0,false) : record)}),'quiet-historical');
      const quiet=presentationFor(knowledge.accept(collection.getPublication()!));
      expect(quiet.messages.find(row=>row.parentId==='parent')).toBeUndefined();

    } finally {collection.destroy();}
  });

  it('shares parent unread windows independently of the bounded global page and clears their read facts',()=>{
    const collection=createNavigationCollection(),knowledge=createNavigationKnowledge(),presentationFor=createNavigationPresentationCache();
    try {
      collection.publishSnapshot(currentSnapshot({...continuity,records}),'base');
      const base=collection.getPublication()!;
      const history=conversation('history');
      const window={window_id:'parent-unread',request:{section:'unread' as const,owner:{kind:'manager' as const,id:'parent'},group:'all' as const,child_filter:'all' as const,anchor:null,direction:'after' as const,limit:60},
        members:[{kind:'address' as const,id:'history-address'}],total:7,previous:null,next:'more',forward_overlap:null,backward_overlap:null};
      const scopedRecords=[...base.records.filter(row=>row.kind!=='totals').map(row=>row.kind==='ticket' ? {...row,value:{...row.value,recap_reference:null,stage:'done',conversation_id:null}}
        : row.kind==='manager' ? {...row,value:{...row.value,recap:'Parent recap',recap_reference:null,settled:true}} : row),
        history,{kind:'address',id:'history-address',value:{owner_kind:'ticket',owner_id:'a',conversation_id:'history',current:false,parent_kind:'manager',parent_id:'parent'}},
        {kind:'manager',id:'lean',value:{title:'Lean row',created_at:2,updated_at:2,settled:true,conversation_id:null}}] as ViewRecord[];
      const publication={...base,records:scopedRecords,view:{id:'scoped',scopeGeneration:1,contentVersion:'one',orderingGeneration:'fixture',
        windows:[window,{...window,window_id:'global-unread',request:{...window.request,owner:null,limit:0},members:[],total:7}],counts:{running_conversations:1,out_claims:0,review:0,unread:7,settled:2}}};
      const effective=knowledge.accept(publication),first=presentationFor(effective);
      expect(presentationFor(effective)).toBe(first);
      expect(first.unreadConversationIdsByWindow.get('parent-unread')).toEqual(new Set(['history']));
      expect(first.unreadConversationIdsByWindow.get('global-unread')).toEqual(new Set());
      expect(first.viewWindows[0].total).toBe(7);
      expect(first.viewWindows[0].next).toBe('more');
      expect(first.ticketMastheadsById.get('a')?.project).toBe('Project');
      expect(first.rawManagersById.get('parent')?.value.recap).toBe('Parent recap');
      const rail=buildWorkspaceRail(first.tickets,[...first.managers,...first.settledManagers]);
      expect(rail.settledItems.find(item=>item.id==='lean')).not.toHaveProperty('recap');
      expect(rail.settledItems.find(item=>item.id==='lean')).not.toHaveProperty('projectId');
      const read=knowledge.invalidateDurableFact('history','message_for_owner',20)!;
      const next=presentationFor(read);
      expect(next).not.toBe(first);
    } finally {collection.destroy();}
  });


});
