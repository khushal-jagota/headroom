import { supervisor_agent_state, type TicketPresentation } from '../../../../server/tickets/logic/status_presentation';
import { EXTERNAL_LOCALE } from "../ticketMachines";
import type { TicketValue, WorkerSetup, TicketRecord, ManagerRecord, ProjectRecord, AddressRecord, ViewWindow, ViewCounts, ViewContentReference, ViewSettledManagerRecord } from './contracts';
import type { EffectiveNavigationView, KnownFact, ConversationKnowledge } from './knowledge';
import type { AgentState } from '../types';
import type { WorkspaceTicket, WorkspaceManager, WorkspaceSettledManager, WorkspaceChief } from '../workspaceRail';
import type { ConversationSignal } from '../conversationSignal';
import type { WorkspaceMessageConversation } from '../types';

export type NavigationTicket = WorkspaceTicket & Pick<TicketValue,'created_at' | 'terminal' | 'is_backlogged'>;
export type NavigationWorkspacePresentation = {
  readonly tickets: NavigationTicket[];
  readonly managers: WorkspaceManager[];
  readonly settledManagers:WorkspaceSettledManager[];
  readonly chief: WorkspaceChief | null;
  readonly messages: WorkspaceMessageConversation[];
  readonly conversationSignals: ReadonlyMap<string,Partial<ConversationSignal>>;
};
const value = (fact: KnownFact<boolean> | undefined): boolean | null => fact && fact.state !== 'unknown' ? fact.value : null;
function signal(knowledge: ConversationKnowledge | undefined): Partial<ConversationSignal> {
  const working=value(knowledge?.working), message=value(knowledge?.message_for_owner);
  return {...(working === null ? {} : {working}),...(message === null ? {} : {message_for_owner:message})};
}
/** A Ticket's conversation facts, with the server's word that its Worker is being set up. */
function ticketSignal(knowledge: ConversationKnowledge | undefined, presentation: TicketPresentation): Partial<ConversationSignal> {
  return presentation.agent_state === 'setting_up' ? {...signal(knowledge),setting_up:true} : signal(knowledge);
}
/** A Manager's state, from its conversation's activity as the server decides it. Unknown
 *  runtime never becomes an idle fact. */
function conversationAgentState(knowledge: ConversationKnowledge | undefined): AgentState | null {
  const activity=knowledge?.activity;
  return activity && activity.state !== 'unknown' ? supervisor_agent_state(activity.value) : null;
}
/** What the server decided about a Ticket, copied as sent. Every Ticket the view sends carries it. */
function decided(row: object): TicketPresentation {
  const value=row as TicketPresentation;
  return {group:value.group,awaiting_approval:value.awaiting_approval,awaiting_agent_approval:value.awaiting_agent_approval,assigned:value.assigned,agent_state:value.agent_state};
}

/** One coherent source view, including the canonical bounded preview strings. */
export function navigationWorkspacePresentation(view: EffectiveNavigationView): NavigationPresentation {
  const records=view.publication.records;
  const conversationSignals=new Map([...view.conversations].map(([id,knowledge])=>[id,signal(knowledge)]));
  const rawTicketsById=new Map<string,TicketRecord>();
  const rawManagersById=new Map<string,ManagerRecord>();
  const rawSettledManagersById=new Map<string,ViewSettledManagerRecord>();
  const rawProjectsById=new Map<string,ProjectRecord>();
  const addressesByConversation=new Map<string,AddressRecord[]>();
  let chiefRecord:Extract<(typeof records)[number],{kind:'chief'}> | undefined;
  for(const record of records) {
    if(record.kind==='ticket') rawTicketsById.set(record.id,record);
    else if(record.kind==='manager') {
      if('recap' in record.value)rawManagersById.set(record.id,{kind:record.kind,id:record.id,value:record.value});
      else rawSettledManagersById.set(record.id,{kind:record.kind,id:record.id,value:record.value});
    }
    else if(record.kind==='project') rawProjectsById.set(record.id,record);
    else if(record.kind==='chief') chiefRecord=record;
    else if(record.kind==='address') {const addresses=addressesByConversation.get(record.value.conversation_id) ?? [];addresses.push(record);addressesByConversation.set(record.value.conversation_id,addresses);}
  }
  const projects=new Map([...rawProjectsById].map(([id,record])=>[id,record.value]));
  // Rail members carry the shared order. Other loaded Managers remain available to detail consumers.
  const railMembers=view.publication.view?.windows.find(window=>window.request.section==='rail_parents')?.members ?? [];
  const railIds=new Set(railMembers.map(key=>key.id));
  const managerRecords=[...railMembers.flatMap(key=>{
    const record=rawManagersById.get(key.id);return record ? [record] : [];
  }),...[...rawManagersById.values()].filter(record=>!railIds.has(record.id))];
  const managersById=new Map([...managerRecords,...rawSettledManagersById.values()].map(record=>[record.id,record.value]));
  const tickets: NavigationTicket[]=[...rawTicketsById.values()].flatMap<NavigationTicket>(record=>{
    if(record.kind!=='ticket') return [];
    const row=record.value;
    const knowledge=row.conversation_id === null ? undefined : view.conversations.get(row.conversation_id);
    if('integrity_error' in row) {
      const parent=row.manager_kind==='chief' ? null : row.manager_id;
      return [{id:record.id,machine_id:row.machine_id,locale:row.locale === EXTERNAL_LOCALE ? EXTERNAL_LOCALE : 'vps' as const,created_at:row.created_at,terminal:false,title:row.title,stage:row.stage,worker_type:row.worker_type,
        ticket_status:'errored',is_backlogged:row.is_backlogged,blocked:false,integrity_error:row.integrity_error,
        activity_at:row.updated_at,conversation_id:row.conversation_id,conversation_signal:signal(knowledge),
        awaiting_reply:value(knowledge?.message_for_owner),awaiting_answer:value(knowledge?.awaiting_answer),
        ...decided(row),gating_field:null,recap:row.recap,recap_updated_at:row.recap_updated_at,recap_preview:row.recap_preview,
        manager:parent===null ? {kind:'chief',id:'chief'} : {kind:'manager',id:parent},
        manager_id:parent,manager_title:parent===null ? null : managersById.get(parent)?.title ?? null}];
    }
    const parent=row.manager_kind==='chief' ? null : row.manager_id;
    const workerSetup=row.worker_setup ?? null;
    return [{id:record.id,machine_id:row.machine_id,locale:row.locale === EXTERNAL_LOCALE ? EXTERNAL_LOCALE : "vps" as const,created_at:row.created_at,terminal:row.terminal,title:row.title,stage:row.stage,stage_label:row.stage_label,ceiling:row.ceiling,ceiling_label:row.ceiling_label,ceiling_holder:row.ceiling_holder,
      ceiling_holder_name:row.ceiling_holder.kind === "manager" ? managersById.get(row.ceiling_holder.id)?.title : undefined,
      stage_ownership:row.stage_ownership,worker_type:row.worker_type,
      ticket_status:row.ticket_status,is_backlogged:row.is_backlogged,blocked:row.blocked,
      activity_at:row.updated_at,conversation_id:row.conversation_id,conversation_signal:ticketSignal(knowledge,decided(row)),worker_setup:workerSetup,
      awaiting_reply:value(knowledge?.message_for_owner),awaiting_answer:value(knowledge?.awaiting_answer),
      ...decided(row),
      gating_field:row.gating_field,recap:row.recap,recap_updated_at:row.recap_updated_at,recap_reference:'recap_reference' in row ? row.recap_reference as ViewContentReference|null : null,recap_preview:row.recap_preview,
      manager:parent === null ? {kind:'chief',id:'chief'} : {kind:'manager',id:parent},
      manager_id:parent,manager_title:parent === null ? null : managersById.get(parent)?.title ?? null}];
  });
  const ticketsByParent=new Map<string,NavigationTicket[]>();
  const ticketMastheadsById=new Map<string,NavigationTicketMasthead>();
  for(const ticket of tickets) {
    const key=ticket.manager?.kind==='manager' ? `manager:${ticket.manager.id}` : 'chief:chief';
    const siblings=ticketsByParent.get(key) ?? [];
    siblings.push(ticket);ticketsByParent.set(key,siblings);
    const raw=rawTicketsById.get(ticket.id)!.value;
    const parent=raw.manager_id===null ? undefined : rawManagersById.get(raw.manager_id);
    if(raw.manager_id!==null && !parent) continue;
    const projectId=raw.manager_id===null ? raw.project_id : parent!.value.project_id;
    if(projectId!==null && !rawProjectsById.has(projectId)) continue;
    ticketMastheadsById.set(ticket.id,{id:ticket.id,machine_id:ticket.machine_id,locale:ticket.locale ?? "vps",title:raw.title,worker_type:raw.worker_type,workflow_label:'workflow_label' in raw ? raw.workflow_label : undefined,
      manager:parent ? parent.value.title : chiefRecord?.value.label ?? 'Chief of Staff',
      managerOwner:parent ? {kind:'manager',id:parent.id} : {kind:'chief'},
      conversation_id:raw.conversation_id,conversation_signal:signal(raw.conversation_id===null ? undefined : view.conversations.get(raw.conversation_id)),
      worker_setup:ticket.worker_setup ?? null});
  }
  const managers: WorkspaceManager[]=managerRecords.map(record=>{
    const row=record.value;
    const knowledge=row.conversation_id === null ? undefined : view.conversations.get(row.conversation_id);
    return {id:record.id,title:row.title,created_at:row.created_at,updated_at:row.updated_at,
      settled:row.settled,project_id:row.project_id,project:projects.get(row.project_id)?.name,
      recap:row.recap,recap_updated_at:row.recap_updated_at,recap_reference:'recap_reference' in row ? row.recap_reference as ViewContentReference|null : null,recap_preview:row.recap_preview,conversation_id:row.conversation_id,
      conversation_signal:signal(knowledge),tickets:ticketsByParent.get(`manager:${record.id}`) ?? [],
      awaiting_reply:value(knowledge?.message_for_owner),awaiting_answer:value(knowledge?.awaiting_answer),
      awaiting_approval:false,awaiting_agent_approval:false,assigned:false,agent_state:conversationAgentState(knowledge)};
  });
  const settledManagers:WorkspaceSettledManager[]=[...rawSettledManagersById.values()].map(record=>{
    const row=record.value;
    const knowledge=row.conversation_id === null ? undefined : view.conversations.get(row.conversation_id);
    return {id:record.id,...row,conversation_signal:signal(knowledge),tickets:ticketsByParent.get(`manager:${record.id}`) ?? [],
      awaiting_reply:value(knowledge?.message_for_owner),awaiting_answer:value(knowledge?.awaiting_answer),
      awaiting_approval:false,awaiting_agent_approval:false,assigned:false,agent_state:conversationAgentState(knowledge)};
  });
  const chief=chiefRecord?.kind==='chief' ? {
    label:chiefRecord.value.label,conversation_id:chiefRecord.value.conversation_id,
    conversation_signal:signal(chiefRecord.value.conversation_id === null ? undefined : view.conversations.get(chiefRecord.value.conversation_id)),
    awaiting_reply:chiefRecord.value.conversation_id === null ? null : value(view.conversations.get(chiefRecord.value.conversation_id)?.message_for_owner),
  } : null;
  const byTicket=new Map(tickets.map(ticket=>[ticket.id,ticket]));
  const messages: WorkspaceMessageConversation[]=[];
  const seen=new Set<string>();
  // Preserve exact address membership before deduplication. Current addresses win within an owner.
  const addresses=[...addressesByConversation.values()].flat().sort((a,b)=>Number(b.value.current)-Number(a.value.current) || compareIdentity(a.id,b.id));
  for(const record of addresses) {
    const address=record.value;
    const knowledge=view.conversations.get(address.conversation_id);
    if(value(knowledge?.message_for_owner)!==true) continue;
    const key=`${address.owner_kind}:${address.owner_id}:${address.conversation_id}`;
    if(seen.has(key)) continue;
    const ticket=byTicket.get(address.owner_id), item=managersById.get(address.owner_id);
    const parentId=address.parent_kind==='chief' ? 'chief' : address.parent_id;
    const parent=parentId === null ? undefined : managersById.get(parentId);
    const title=address.owner_kind==='ticket' ? ticket?.title : address.owner_kind==='manager' ? item?.title : chief?.label;
    if(title===undefined) continue;
    seen.add(key);
    messages.push({kind:address.owner_kind==='manager' ? 'manager' : address.owner_kind,
      id:address.owner_id,title,conversationId:address.conversation_id,conversationSignal:signal(knowledge),
      parentId,parentTitle:parentId==='chief' ? chief?.label ?? null : parent?.title ?? null,
      settled:address.owner_kind==='manager' ? item?.settled === true : parent?.settled === true});
  }
  const addressesById=new Map([...addressesByConversation.values()].flat().map(record=>[record.id,record]));
  const unreadConversationIdsByWindow=new Map<string,ReadonlySet<string>>();
  for(const window of view.publication.view?.windows ?? []) {
    if(window.request.section!=='unread')continue;
    const ids=new Set<string>();
    for(const key of window.members) {
      const address=key.kind==='address' ? addressesById.get(key.id) : undefined;
      if(address)ids.add(address.value.conversation_id);
    }
    unreadConversationIdsByWindow.set(window.window_id,ids);
  }
  return {tickets,managers,settledManagers,chief,messages,conversationSignals,rawTicketsById,rawManagersById,rawProjectsById,
    ticketsById:byTicket,managersById:new Map(managers.map(item=>[item.id,item])),
    ticketsByParent,ticketMastheadsById,addressesByConversation,
    unreadConversationIdsByWindow,
    viewWindows:view.publication.view?.windows ?? [],globalCounts:view.publication.view?.counts ?? null};
}

function compareIdentity(a:string,b:string):number { return a<b ? -1 : a>b ? 1 : 0; }

/** Workspace-wide count. A scoped view supplies its exact total without a resident-row scan. */
export function navigationWorkingAgentCount(view:EffectiveNavigationView | null | undefined):number | null {
  if(!view?.runtimeCurrent)return null;
  const counts=view.publication.view?.counts;
  if(counts)return counts.running_conversations;
  const pointers=new Set<string>();
  for(const record of view.publication.records) {
    if((record.kind==='ticket' || record.kind==='manager' || record.kind==='chief') && record.value.conversation_id!==null) {
      pointers.add(record.value.conversation_id);
    }
  }
  let count=0;
  for(const id of pointers) {
    const fact=view.conversations.get(id)?.working;
    if(!fact || fact.state!=='fresh')return null;
    if(fact.value)count+=1;
  }
  return count;
}

export function reviewProposalIdentity(item: import('../types').NavigationReviewProposalItem): string {
  return JSON.stringify([item.ticket_id,item.field,item.proposal_field,item.waiting_since,item.proposal_id]);
}

/** Summary identity admits the body; detail and manifest cannot rewrite the queue. */
export function reviewProposalDetailMatches(item: import('../types').NavigationReviewProposalItem, detail: Pick<import('../types').TicketDetail,'id' | 'pending_proposal'>): boolean {
  const proposal = detail.pending_proposal;
  return detail.id === item.ticket_id && proposal !== null && proposal.field === item.proposal_field
    && proposal.created_at === item.waiting_since && proposal.proposal_id === item.proposal_id;
}

/** Retained metadata never retains authority for a conversation fact. */
export function navigationConversationSignal(view:EffectiveNavigationView | null | undefined,conversationId:string | null):Partial<ConversationSignal> {
  return signal(conversationId===null ? undefined : view?.conversations.get(conversationId));
}

/** Masthead facts never become an actionable TicketDetail. */
export type NavigationTicketMasthead = {
  readonly machine_id?:string;
  readonly locale:import("../ticketMachines").TicketLocale;
  readonly id:string;
  readonly title:string;
  readonly worker_type:string | null;
  readonly workflow_label?:string;
  /** The name of the Ticket's Manager, or the Chief's name for a Chief Ticket. */
  readonly manager:string;
  /** Whose avatar leads that name. */
  readonly managerOwner:{readonly kind:'chief'} | {readonly kind:'manager';readonly id:string};
  readonly conversation_id:string | null;
  readonly conversation_signal:Partial<ConversationSignal>;
  /** Ticket-level: the Worker can be setting up before any conversation exists. */
  readonly worker_setup:WorkerSetup | null;
};
export function navigationTicketMasthead(view:EffectiveNavigationView,id:string):NavigationTicketMasthead | undefined {
  return navigationWorkspacePresentation(view).ticketMastheadsById.get(id);
}

export type NavigationPresentationIndexes = {
  readonly unreadConversationIdsByWindow:ReadonlyMap<string,ReadonlySet<string>>;
  readonly addressesByConversation:ReadonlyMap<string,readonly AddressRecord[]>;
  readonly rawTicketsById:ReadonlyMap<string,TicketRecord>;
  readonly rawManagersById:ReadonlyMap<string,ManagerRecord>;
  readonly rawProjectsById:ReadonlyMap<string,ProjectRecord>;
  readonly ticketsById:ReadonlyMap<string,NavigationTicket>;
  readonly managersById:ReadonlyMap<string,WorkspaceManager>;
  readonly ticketsByParent:ReadonlyMap<string,readonly NavigationTicket[]>;
  readonly ticketMastheadsById:ReadonlyMap<string,NavigationTicketMasthead>;
};
export type NavigationPresentation = NavigationWorkspacePresentation & NavigationPresentationIndexes & {
  readonly viewWindows:readonly ViewWindow[];
  readonly globalCounts:ViewCounts | null;
};

/** Provider lifetime owns this cache; a knowledge-only change has a different key. */
export function createNavigationPresentationCache() {
  const cache=new WeakMap<EffectiveNavigationView,NavigationPresentation>();
  return (view:EffectiveNavigationView):NavigationPresentation => {
    let result=cache.get(view);
    if(!result) {result=navigationWorkspacePresentation(view);cache.set(view,result);}
    return result;
  };
}

// Held section metadata reuses the same per-fact presentation rules.
export { value as navigationKnownBoolean };

/** Membership comes from the server window, not dependency rows resident for another surface. */
export function navigationWindow(view:NavigationPresentation|null|undefined,section:ViewWindow['request']['section'],owner:ViewWindow['request']['owner']=null,childFilter:ViewWindow['request']['child_filter']='all',group:ViewWindow['request']['group']='all'):ViewWindow|undefined {
  return view?.viewWindows.find(window=>window.request.section===section && window.request.owner?.kind===owner?.kind && window.request.owner?.id===owner?.id && window.request.child_filter===childFilter && window.request.group===group);
}
