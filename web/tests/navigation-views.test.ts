import {describe,it,expect,vi} from 'vitest';
import {applyFrame} from '../src/lib/navigation/views/applyFrame';
import {rescopeFromSnapshots} from '../src/lib/navigation/views/rescopeFrame';
import {createNavigationPresentationCache,navigationWorkingAgentCount} from '../src/lib/navigation/presentation';
import {WORK_ITEM_TICKET_GROUPS,type WorkItemTicketFacts} from '../src/lib/workItemPresentation';
import {ticketsCardGroups,ticketsCardRows,ticketsCardWindow} from '../src/lib/ticketsCard';
import {createScopedNavigationOwner,viewWindow,defaultViewRequest} from '../src/lib/navigation/views/owner';
import type {CurrentViewSnapshot,ViewFrame,ViewRequest} from '../src/lib/navigation/contracts';
import type {ViewTransport} from '../src/lib/navigation/views/transport';
import {remainingReviewSummary,reviewFinalStatus} from '../src/lib/review/return';
import {authority,continuity,conversation} from './support/navigation/fixtures';

function snapshot(request:ViewRequest,revision='0',name='one'):CurrentViewSnapshot {
  const source=conversation('c');
  return {event:'snapshot',wire_version:3,projection_version:8,view_id:`view-${request.scope_generation}`,
    scope_generation:request.scope_generation,ordering_generation:'fixture',coverage:{...continuity,revision},
    content_version:name,mode:'current',authority:authority(),
    content:{records:[{kind:'project',id:'p',value:{name}},{kind:'conversation',id:'c',value:{first_unread_owner_message_at:source.value.first_unread_owner_message_at,attention:source.value.attention,owner_read_through_sequence:0,error_acknowledged_through_sequence:0}}],windows:[],counts:{running_conversations:1,out_claims:0,review:0,unread:0,settled:0}}};
}
function fixture(options:{reconnectDelayMs?:number}={reconnectDelayMs:100000}) {
  const connections:{request:ViewRequest;send:(frame:ViewFrame)=>void;error:()=>void;dropped:()=>void;signal:AbortSignal;closed:boolean}[]=[];
  const transport:ViewTransport={
    snapshot:async(request)=>snapshot(request),
    connect(request,callbacks,signal){const connection={request,send:callbacks.frame,error:callbacks.error,dropped:callbacks.dropped,signal,closed:false};connections.push(connection);return()=>connection.closed=true;},
  };
  const owner=createScopedNavigationOwner({transport,...options});
  return {owner,connections,transport};
}
const flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};
describe('bounded navigation owner',()=>{
  it('retains a failed demanded-scope warning through active updates and emits same-content recovery',async()=>{
    vi.useFakeTimers();
    const {owner,connections}=fixture({});let notifications=0;const stop=owner.subscribe(()=>notifications++);
    try {
      const started=owner.start(),active=connections[0],initial=snapshot(active.request);
      active.send(initial);await started;
      owner.setDemand('selected',{selected:{kind:'ticket',id:'next'},windows:[]});await flush();
      const failed=connections[1];failed.error();
      expect(owner.getState()).toMatchObject({connection:'subscribed',health:{state:'reconnecting'},effective:{runtimeCurrent:true}});
      active.send({...initial,event:'checkpoint',previous_coverage:initial.coverage,coverage:{...continuity,revision:'1'}});
      active.send(snapshot(active.request,'1'));
      expect(owner.getState().health).toEqual({state:'reconnecting'});
      await vi.advanceTimersByTimeAsync(1500);const replacement=connections[2];
      const before=notifications;
      replacement.send({...snapshot(replacement.request,'1'),view_id:initial.view_id});
      expect(notifications).toBe(before+1);
      expect(owner.getState().health).toBeNull();
      failed.send(snapshot(failed.request));failed.error();active.error();
      expect(owner.getState().health).toBeNull();
      const generation=owner.getState().generation,next=owner.recover(),latest=connections[3];
      latest.send({...snapshot(latest.request,'1'),view_id:initial.view_id});await next;
      expect(owner.getState().generation).toBe(generation);
      replacement.error();expect(owner.getState().health).toBeNull();
    } finally {stop();owner.dispose();vi.useRealTimers();}
  });
  it('supplies the global working count beyond resident pointers and preserves unknown through runtime loss',async()=>{
    const {owner,connections}=fixture();
    try {
      expect(navigationWorkingAgentCount(null)).toBeNull();
      expect(navigationWorkingAgentCount(undefined)).toBeNull();
      const started=owner.start();const source=connections[0];const initial=snapshot(source.request);
      initial.content.records.push({kind:'chief',id:'chief',value:{label:'Chief',conversation_id:'c'}});
      initial.content.counts.running_conversations=7;
      source.send(initial);await started;
      const count=()=>navigationWorkingAgentCount(owner.getState().effective);
      expect(count()).toBe(7);
      let revision=0;
      for(const total of [9,0,6]) {
        const previous=owner.getState().publication!;
        source.send({event:'patch',wire_version:3,projection_version:8,view_id:initial.view_id,
          scope_generation:initial.scope_generation,ordering_generation:initial.ordering_generation,authority:initial.authority,
          coverage:{...continuity,revision:String(++revision)},previous_coverage:previous.continuity,
          content_version:`count-${revision}`,previous_content_version:previous.view!.contentVersion,
          upserts:[],evictions:[],windows:[],counts:{...initial.content.counts,running_conversations:total}});
        expect(count()).toBe(total);
        expect(owner.getState().publication!.records).toEqual(initial.content.records);
      }
      source.error();
      expect(count()).toBeNull();
      expect(owner.getState().effective!.runtimeCurrent).toBe(false);
      expect(owner.getState().publication!.view!.counts.running_conversations).toBe(6);
      const recovering=owner.recover();
      expect(count()).toBeNull();
      const replacement=snapshot(connections[1].request,'5','recovered');
      replacement.content.counts.running_conversations=12;
      connections[1].send(replacement);await recovering;
      expect(count()).toBe(12);
    } finally {owner.dispose();}
  });
  // Distinct risk: a dropped socket is the connection card's to report. Navigation must not show
  // its own warning for it, and must subscribe again at once with no timer.
  it('subscribes again at once after a dropped socket, without a navigation warning',async()=>{
    const {owner,connections}=fixture();
    try{
      const started=owner.start();const source=connections[0];source.send(snapshot(source.request));await started;
      source.dropped();
      expect(owner.getState().health).toBeNull();
      expect(owner.getState().effective!.runtimeCurrent).toBe(false);
      expect(connections).toHaveLength(2);
      connections[1].send(snapshot(connections[1].request,'1'));
      expect(owner.getState()).toMatchObject({connection:'subscribed',health:null,effective:{runtimeCurrent:true}});
    } finally {owner.dispose();}
  });
  it('advances a checkpoint without selector work and publishes changed content',async()=>{
    const {owner,connections}=fixture();let notifications=0;const stop=owner.subscribe(()=>notifications++);
    try{
      const started=owner.start();const source=connections[0];const initial=snapshot(source.request);source.send(initial);await started;
      const before=notifications;
      const checkpoint={...initial,event:'checkpoint' as const,previous_coverage:initial.coverage,coverage:{...continuity,revision:'1'}};
      source.send(checkpoint);
      expect(notifications).toBe(before);expect(owner.getState().publication!.continuity.revision).toBe('1');
      source.send({...checkpoint,event:'patch',previous_coverage:checkpoint.coverage,coverage:{...continuity,revision:'2'},content_version:'two',previous_content_version:'one',upserts:[{kind:'project',id:'p',value:{name:'two'}}],evictions:[],windows:[],counts:initial.content.counts});
      expect(owner.getState().publication!.continuity.revision).toBe('2');
    }finally{stop();owner.dispose();}
  });
  it('settles cancelled startup and coalesces scope changes; queued obsolete replies cannot repopulate a replaced view',async()=>{
    const {owner,connections}=fixture();
    try{
      const first=owner.start();const cancelled=expect(first).rejects.toThrow('Obsolete');
      owner.setDemand('selected',{selected:{kind:'ticket',id:'a'},windows:[]});
      owner.setDemand('selected',{selected:{kind:'ticket',id:'b'},windows:[]});
      await flush();await cancelled;expect(connections).toHaveLength(2);expect(connections[0].closed).toBe(true);
      connections[1].send(snapshot(connections[1].request,'2','new'));
      connections[0].send(snapshot(connections[0].request,'99','obsolete'));
      expect(owner.getState().publication!.records[0].value).toEqual({name:'new'});
      expect(owner.getState().connection).toBe('subscribed');
    }finally{owner.dispose();}
  });
  it('keeps accepted signals during deliberate scope admission and atomic handoff',async()=>{
    const {owner,connections}=fixture();
    try{
      const started=owner.start();connections[0].send(snapshot(connections[0].request,'1'));await started;
      const original=owner.getState();
      owner.setDemand('selected',{selected:{kind:'ticket',id:'next'},windows:[]});await flush();
      expect(owner.getState()).toBe(original);expect(connections[0].closed).toBe(false);
      expect(owner.getState().effective!.runtimeCurrent).toBe(true);
      expect(owner.getState().effective!.conversations.get('c')!.working).toMatchObject({state:'fresh',value:true});
      connections[1].send(snapshot(connections[1].request,'0'));
      expect(owner.getState()).toBe(original); // Pending source coverage is behind the active view.
      owner.setDemand('selected',{selected:{kind:'ticket',id:'newest'},windows:[]});await flush();
      expect(connections[1].closed).toBe(true);
      connections[1].send(snapshot(connections[1].request,'9','obsolete'));
      expect(owner.getState()).toBe(original);
      connections[2].send(snapshot(connections[2].request,'2','new'));
      expect(connections[0].closed).toBe(true);expect(owner.getState().generation).toBe(original.generation+1);
      expect(owner.getState().effective!.runtimeCurrent).toBe(true);
      expect(owner.getState().effective!.conversations.get('c')!.working).toMatchObject({state:'fresh',value:true});

    }finally{owner.dispose();}
  });
  // Distinct gap: the scope change on the same stream. A patch of the old scope can still arrive
  // before the rescope answer, and the answer keeps the rows that the page already holds.
  it('changes scope on the active stream and keeps the rows it holds',async()=>{
    const updates:ViewRequest[]=[];const connections:{request:ViewRequest;send:(frame:ViewFrame)=>void}[]=[];
    const transport:ViewTransport={snapshot:async(request)=>snapshot(request),
      connect(request,callbacks){connections.push({request,send:callbacks.frame});return Object.assign(()=>{},{update:(next:ViewRequest)=>{updates.push(next);return true;}});}};
    const owner=createScopedNavigationOwner({transport,reconnectDelayMs:100000});
    try{
      const started=owner.start();const initial=snapshot(connections[0].request,'1');
      const window=(id:string)=>({window_id:id,request:viewWindow('unread'),members:[{kind:'project' as const,id:'p'}],total:1,previous:null,next:null,forward_overlap:null,backward_overlap:null});
      initial.content.windows=[window('held')];connections[0].send(initial);await started;
      owner.setDemand('selected',{selected:{kind:'ticket',id:'next'},windows:[]});await flush();
      expect(connections).toHaveLength(1);expect(updates).toHaveLength(1);
      const base={wire_version:3 as const,projection_version:8 as const,ordering_generation:initial.ordering_generation,authority:initial.authority,
        windows:[],window_order:['held'],counts:initial.content.counts,evictions:[]};
      connections[0].send({...base,event:'patch',view_id:initial.view_id,scope_generation:initial.scope_generation,
        coverage:{...continuity,revision:'2'},previous_coverage:initial.coverage,content_version:'old-scope',previous_content_version:initial.content_version,
        upserts:[{kind:'project',id:'p',value:{name:'renamed'}}]});
      expect(owner.getState().publication!.records.find(row=>row.kind==='project')!.value).toEqual({name:'renamed'});
      const added={kind:'project' as const,id:'q',value:{name:'added'}};
      connections[0].send({...base,event:'rescope',view_id:'view-next',scope_generation:updates[0].scope_generation,
        coverage:{...continuity,revision:'3'},previous_coverage:{...continuity,revision:'2'},content_version:'new-scope',previous_content_version:'old-scope',upserts:[added],
        windows:[window('new')],window_order:['new','held']});
      const publication=owner.getState().publication!;
      expect(publication.view!.scopeGeneration).toBe(updates[0].scope_generation);
      expect(publication.records.map(row=>row.id).sort()).toEqual(['c','p','q']);
      expect(publication.view!.windows.map(item=>item.window_id)).toEqual(['new','held']);
      expect(owner.getState()).toMatchObject({connection:'subscribed',error:null});
    }finally{owner.dispose();}
  });
  it('replaces lean/full records under one key',async()=>{
    const {owner,connections}=fixture();
    const presentationFor=createNavigationPresentationCache();
    try {
      expect(defaultViewRequest().projection_version).toBe(8);
      const started=owner.start();
      const initial=snapshot(connections[0].request);
      const lean={kind:'manager' as const,id:'settled',value:{title:'Settled',created_at:1,updated_at:1,settled:true as const,conversation_id:'c'}};
      initial.content.records.push(lean);
      connections[0].send(initial);await started;
      const first=presentationFor(owner.getState().effective!);
      expect(first.settledManagers.map(item=>item.id)).toEqual(['settled']);
      expect(first.rawManagersById.has('settled')).toBe(false);
      expect(first.managersById.has('settled')).toBe(false);
      expect(first.settledManagers[0]).not.toHaveProperty('recap');
      expect(first.settledManagers[0].updated_at).toBe(1);
      const full={...lean,value:{...lean.value,recap:'Retained for selection',recap_preview:'Retained',project_id:'p',recap_reference:null}};
      const patch:ViewFrame={event:'patch',wire_version:3,projection_version:8,view_id:initial.view_id,
        scope_generation:initial.scope_generation,ordering_generation:initial.ordering_generation,authority:initial.authority,
        coverage:{...continuity,revision:'1'},previous_coverage:initial.coverage,content_version:'full',previous_content_version:initial.content_version,
        upserts:[full],evictions:[],windows:[],counts:initial.content.counts};
      connections[0].send(patch);
      const promoted=presentationFor(owner.getState().effective!);
      expect(promoted.rawManagersById.get('settled')?.value.recap).toBe('Retained for selection');
      expect(promoted.managersById.get('settled')?.project).toBe('one');
      expect(promoted.settledManagers).toHaveLength(0);
      connections[0].send({...patch,coverage:{...continuity,revision:'2'},previous_coverage:patch.coverage,
        content_version:'lean-again',previous_content_version:'full',upserts:[lean]});
      const demoted=presentationFor(owner.getState().effective!);
      expect(owner.getState().publication!.records.filter(row=>row.kind==='manager')).toHaveLength(1);
      expect(demoted.rawManagersById.has('settled')).toBe(false);
      expect(demoted.settledManagers).toHaveLength(1);
    } finally {owner.dispose();}
  });
  it('rejects excess request bytes without retaining the bad demand',()=>{
    const {owner}=fixture();
    try {
      const before=owner.getRequest();
      expect(()=>owner.setDemand('bad',{selected:{kind:'ticket',id:'x'.repeat(128*1024)},windows:[]})).toThrow('request is too large');
      expect(owner.getRequest()).toBe(before);
      owner.setDemand('other',{windows:[]});expect(owner.getRequest()).toBe(before);
    }finally{owner.dispose();}
  });
  it('bounds combined open surfaces without mutating demand or shrinking sidebar headers',()=>{
    const {owner}=fixture();
    try{
      const windows=[viewWindow('settled',null,{limit:60}),...['active','backlogged','done'].map(child_filter=>viewWindow('children',{kind:'chief',id:'chief'},{child_filter:child_filter as 'active'|'backlogged'|'done',limit:30})),...Array.from({length:8},(_,i)=>viewWindow('rail_tickets',{kind:'manager',id:`o${i}`},{limit:60}))];
      const before=JSON.stringify(windows);owner.setDemand('rail',{windows});const request=owner.getRequest();
      expect(request.windows.reduce((total,row)=>total+row.limit,0)).toBeLessThanOrEqual(256);
      expect(request.windows.filter(row=>row.section==='children').every(row=>row.limit>0)).toBe(true);
      expect(JSON.stringify(windows)).toBe(before);expect(defaultViewRequest().windows).toHaveLength(3);
      owner.setDemand('rail',undefined);
      const ordinary={kind:'manager' as const,id:'ordinary'};
      const full=[viewWindow('children',ordinary,{child_filter:'active',limit:0}),...WORK_ITEM_TICKET_GROUPS.map(g=>viewWindow('children',ordinary,{child_filter:'active',group:g.key,limit:60})),...(['backlogged','done'] as const).map(child_filter=>viewWindow('children',ordinary,{child_filter,limit:60})),...Array.from({length:60},(_,i)=>viewWindow('rail_tickets',{kind:'manager',id:`parent${i}`},{limit:60})),viewWindow('settled',null,{limit:60}),...Array.from({length:60},(_,i)=>viewWindow('unread',{kind:'manager',id:`settled${i}`},{limit:60}))];
      owner.setDemand('full',{windows:full});
      expect(owner.getRequest().windows).toHaveLength(full.length + defaultViewRequest().windows.length);
      expect(owner.getRequest().windows.reduce((n,w)=>n+w.limit,0)).toBeLessThanOrEqual(256);
      expect(owner.getRequest().windows.filter(w=>['rail_parents','settled'].includes(w.section)).map(w=>w.limit)).toEqual([60,60]);
      // Additional Chief count/page scopes exercise pressure beyond the ordinary
      // document. The count-only surface remains present and explicit intent admits it.
      owner.setDemand('chief',{windows:windows.filter(w=>w.section==='children')});
      const withheld=owner.getRequest().windows.find(w=>w.section==='unread'&&w.owner&&w.limit===0)!;
      expect(withheld).toBeDefined();owner.prioritizeWindow(withheld);
      expect(owner.getRequest().windows[0].owner).toEqual(withheld.owner);
      expect(owner.getRequest().windows[0].limit).toBeGreaterThan(0);
      expect(owner.getRequest().windows.reduce((n,w)=>n+w.limit,0)).toBeLessThanOrEqual(256);

    }finally{owner.dispose();}
  });
});

// A page switch and open-group demand used to take every row from Manager cards.
it('keeps sidebar pages under heavy Chief demand and admits only the rows closed groups can show',()=>{
  const {owner}=fixture();
  try{
    const chief={kind:'chief' as const,id:'chief'};
    const managers=['wren','proposals'].map(id=>({kind:'manager' as const,id}));
    owner.setDemand('rail',{windows:managers.map((manager,index)=>
      viewWindow('rail_tickets',manager,{limit:60,anchor:`sidebar-${index}`,direction:'before'}))});
    const sidebar=()=>owner.getRequest().windows.filter(w=>w.section==='rail_tickets');
    const managerPage=viewWindow('children',managers[0],{child_filter:'active',group:'assigned',limit:60});
    owner.setDemand('page',{selected:managers[0],windows:[managerPage]});
    const originalSidebar=sidebar();
    expect(originalSidebar.filter(w=>w.owner?.kind==='manager').every(w=>w.limit>=3)).toBe(true);

    const chiefWindow=(key:typeof WORK_ITEM_TICKET_GROUPS[number]['key'],open:boolean,anchor:string|null=null)=>
      ticketsCardWindow(chief,key,key==='assigned'?2:95,open,{anchor,direction:'after'});
    const unread=viewWindow('unread',chief,{limit:60});
    const closed=WORK_ITEM_TICKET_GROUPS.map(({key})=>chiefWindow(key,key==='assigned','old-page'));
    owner.setDemand('page',{selected:chief,windows:[...closed,unread]});
    const windows=owner.getRequest().windows;
    expect(sidebar()).toEqual(originalSidebar);
    expect(windows.filter(w=>w.section==='children'&&w.limit>0).map(w=>[w.group,w.anchor]))
      .toEqual([['awaiting_approval',null],['assigned','old-page']]);
    expect(windows.find(w=>w.group==='assigned')!.limit).toBe(2);
    expect(windows.filter(w=>w.section==='children')).toHaveLength(closed.length);
    expect(windows.find(w=>w.section==='unread'&&w.owner?.kind==='chief')!.limit).toBeGreaterThan(0);

    const approval={id:'approval',group:'awaiting_approval',awaiting_approval:true} as WorkItemTicketFacts;
    const message={id:'unread',group:'agent',conversation_signal:{message_for_owner:true}} as WorkItemTicketFacts;
    const folders={total:95,tickets:[]};
    const groups=ticketsCardGroups([
      {key:'awaiting_approval',total:95,tickets:[approval]},
      {key:'agent',total:95,tickets:[]},
    ],folders,folders,[message]);
    expect(groups.map(g=>[g.key,g.total,ticketsCardRows(g,false).map(row=>row.id)])).toEqual([
      ['awaiting_approval',95,['approval']],['agent',95,['unread']],['backlog',95,[]],['done',95,[]],
    ]);

    const open=WORK_ITEM_TICKET_GROUPS.map(({key})=>chiefWindow(key,true,key==='agent'?'next-page':null));
    owner.setDemand('page',{selected:chief,windows:[...open,unread]});
    owner.prioritizeWindow(open.find(w=>w.group==='agent'));
    const heavy=owner.getRequest().windows;
    expect(sidebar()).toEqual(originalSidebar);
    expect(heavy.filter(w=>w.owner?.kind==='chief'&&w.section!=='rail_tickets').every(w=>w.limit>0)).toBe(true);
    expect(heavy.find(w=>w.group==='agent')).toMatchObject({anchor:'next-page',direction:'after'});
    expect(heavy.reduce((sum,w)=>sum+w.limit,0)).toBe(256);

    owner.setDemand('page',{selected:managers[0],windows:[managerPage]});
    expect(sidebar()).toEqual(originalSidebar);
  }finally{owner.dispose();}
});

// Page previews answer scope changes from HTTP snapshots. A frame the page refuses leaves the Tickets box empty.
describe('rescope from two snapshots',()=>{
  it('moves the page to the new view and holds exactly the new rows',()=>{
    const before=snapshot({scope_generation:1} as ViewRequest,'3','one');
    const after=snapshot({scope_generation:5} as ViewRequest,'4','two');
    after.content.records=[{kind:'project',id:'q',value:{name:'two'}}] as typeof after.content.records;
    const applied=applyFrame(before,rescopeFromSnapshots(before,after));
    expect(applied).toEqual(after);
  });
});

// The final page needs both counts: a total alone cannot distinguish new and skipped work.
describe('final review summary',()=>{
  it('distinguishes the five approved summary states',()=>{
    expect(reviewFinalStatus({new:1,skipped:2})).toEqual(['3 to review.','1 new, 2 skipped.']);
    expect(reviewFinalStatus({new:0,skipped:2})).toEqual(['2 skipped.','Nothing new.']);
    expect(reviewFinalStatus({new:2,skipped:0})).toEqual(['2 new.','Ready to review.']);
    expect(reviewFinalStatus({new:0,skipped:0})).toEqual(['All clear.','Nothing to review.']);
    expect(reviewFinalStatus(null)).toEqual(['Unavailable.','Review can’t load right now.']);
  });
  it('removes completed cards from the correct cohort before the server refresh',()=>{
    expect(remainingReviewSummary({new:2,skipped:2},1,2)).toEqual({new:1,skipped:0});
    expect(remainingReviewSummary({new:1,skipped:0},1,0)).toEqual({new:0,skipped:0});
    expect(remainingReviewSummary(null,1,0)).toBeNull();
  });
});

// A silent scope can outlive a healthy socket. These cases cover the deadline and handoff,
// which the stream-only fixture above cannot establish.
describe('navigation scope deadlines',()=>{
  it('uses a snapshot after a silent in-place rescope and ignores the retired stream',async()=>{
    vi.useFakeTimers();
    const connections:{request:ViewRequest;send:(frame:ViewFrame)=>void;closed:boolean}[]=[];
    const reads:ViewRequest[]=[];
    const transport:ViewTransport={snapshot:async(request)=>{reads.push(request);return snapshot(request,'2','fallback');},
      connect(request,callbacks){const c={request,send:callbacks.frame,closed:false};connections.push(c);return Object.assign(()=>{c.closed=true;},{update:()=>true});}};
    const owner=createScopedNavigationOwner({transport});
    try {
      const started=owner.start();connections[0].send(snapshot(connections[0].request,'1'));await started;
      owner.setDemand('selected',{selected:{kind:'ticket',id:'s'},windows:[]});await flush();
      const recovery=owner.recover();const scope=owner.getRequest();
      expect(owner.getState().publication!.view!.scopeGeneration).not.toBe(scope.scope_generation);
      await vi.advanceTimersByTimeAsync(15000);await recovery;
      expect(reads).toEqual([scope]);expect(connections[0].closed).toBe(true);
      expect(owner.getState().publication!.records[0].value).toEqual({name:'fallback'});
      connections[0].send(snapshot(connections[0].request,'99','late'));
      expect(owner.getState().publication!.records[0].value).toEqual({name:'fallback'});
      expect(connections[1].request).toEqual(scope);
    } finally {owner.dispose();vi.useRealTimers();}
  });
  it('rejects a stalled snapshot and permits a retry',async()=>{
    vi.useFakeTimers();
    const connections:{request:ViewRequest;send:(frame:ViewFrame)=>void}[]=[];
    const transport:ViewTransport={snapshot:()=>new Promise(()=>{}),connect(request,callbacks){connections.push({request,send:callbacks.frame});return Object.assign(()=>{},{update:()=>true});}};
    const owner=createScopedNavigationOwner({transport,reconnectDelayMs:100000});
    try {
      const started=owner.start();connections[0].send(snapshot(connections[0].request));await started;
      const recovery=owner.recover();const failed=expect(recovery).rejects.toThrow('snapshot timed out');
      await vi.advanceTimersByTimeAsync(30000);await failed;
      expect(owner.getState().error).not.toBeNull();
      expect(owner.getState().publication!.records[0].value).toEqual({name:'one'});
      const retry=owner.recover();connections.at(-1)!.send(snapshot(owner.getRequest(),'1','retry'));await retry;
      expect(owner.getState().error).toBeNull();expect(owner.getState().publication!.records[0].value).toEqual({name:'retry'});
    } finally {owner.dispose();vi.useRealTimers();}
  });
  it('rejects a late snapshot after a newer scope takes over',async()=>{
    vi.useFakeTimers();
    const connections:{request:ViewRequest;send:(frame:ViewFrame)=>void}[]=[];let finish!:(value:CurrentViewSnapshot)=>void;
    const transport:ViewTransport={snapshot:()=>new Promise(resolve=>{finish=resolve;}),connect(request,callbacks){connections.push({request,send:callbacks.frame});return Object.assign(()=>{},{update:()=>true});}};
    const owner=createScopedNavigationOwner({transport});
    try {
      const started=owner.start();connections[0].send(snapshot(connections[0].request));await started;
      owner.setDemand('selected',{selected:{kind:'ticket',id:'old'},windows:[]});await flush();
      const oldScope=owner.getRequest();const old=owner.recover();const rejected=expect(old).rejects.toThrow('Obsolete');
      await vi.advanceTimersByTimeAsync(15000);
      expect(owner.recover()).toBe(old); // A second caller shares the in-flight snapshot.
      owner.setDemand('selected',{selected:{kind:'ticket',id:'new'},windows:[]});await flush();
      const next=owner.recover();connections.at(-1)!.send(snapshot(owner.getRequest(),'2','new'));await next;
      finish(snapshot(oldScope,'99','late'));await rejected;
      expect(owner.getState().publication!.records[0].value).toEqual({name:'new'});
    } finally {owner.dispose();vi.useRealTimers();}
  });
  it('bounds the initial stream and a replacement stream with no update support',async()=>{
    vi.useFakeTimers();
    const {owner,connections}=fixture();
    try {
      const started=owner.start();await vi.advanceTimersByTimeAsync(15000);await started;
      expect(owner.getState().effective!.runtimeCurrent).toBe(true);
      // The fixture has no in-place update, so this opens a second pending stream.
      owner.setDemand('selected',{selected:{kind:'ticket',id:'next'},windows:[]});await flush();
      const recovery=owner.recover();await vi.advanceTimersByTimeAsync(15000);await recovery;
      expect(owner.getState().publication!.view!.scopeGeneration).toBe(owner.getRequest().scope_generation);
      expect(connections.length).toBeGreaterThan(2);
    } finally {owner.dispose();vi.useRealTimers();}
  });
});
