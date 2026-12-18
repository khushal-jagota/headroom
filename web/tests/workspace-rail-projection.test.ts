import { describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import type { BoardCard, BoardManager, ManagerWorkspaceTicket } from "../src/lib/types";
import { buildLifecycle, type WorkerTypeManifest } from "../src/lib/lifecycle";
import { buildWorkspaceRail, refreshWorkspaceRailSignals, stabilizeWorkspaceRail, workspaceWorkerStage, workspaceListRecap } from "../src/lib/workspaceRail";
import { railDomMatches } from "./support/workspaceRailDom";
import { createRailMotionController, type WorkspaceRailPresentation } from "../src/lib/workspaceRailMotion";
import { SPRINGS } from "../src/lib/motion/springs";

const quiet = {
  awaiting_reply: false, awaiting_answer: false, awaiting_approval: false,
  awaiting_agent_approval: false, assigned: false, agent_state: "idle" as const
};
const card = (id: string, values: Partial<BoardCard> = {}): BoardCard & ManagerWorkspaceTicket => ({
  id, title: id, recap:"", recap_preview:"", is_backlogged:false, activity_at: 0, stage: "needs_implementation",
  ticket_status: "agent_owned", group: "agent", worker_type: "coding", manager_id: null,
  ...quiet, ...values
} as BoardCard & ManagerWorkspaceTicket);
const item = (id: string, values: Partial<BoardManager> = {}): BoardManager => ({
  id, title: id, recap: "",recap_preview: "", created_at: 1, updated_at:1, tickets: [], conversation_id: null,
  ...quiet, ...values
});

describe("manager rail projection", () => {
  it("keeps active empty and completed managers until explicit Settle", () => {
    const rail = buildWorkspaceRail([], [
      item("empty"), item("complete", { tickets: [card("done", { stage: "done", ticket_status: "empty", group: "done" })] }),
      item("settled", { settled: true, tickets: [card("question", { awaiting_answer: true, group: "awaiting_answer" })] })
    ]);
    expect(rail.items.map((row) => row.id)).toEqual(["empty", "complete"]);
    expect(rail.items.every((row) => !row.rested && !row.settled)).toBe(true);
    expect(rail.settledItems.map((row) => row.id)).toEqual(["settled"]);
    expect(rail.settledItems[0].groups[0].key).toBe("dot");
  });

  it("keeps Chief ownership distinct and retains complete child facts", () => {
    const rail = buildWorkspaceRail([
      card("legacy-chief", { assigned: true, group: "assigned" }),
      card("explicit-chief", { manager: { kind: "chief", id: "chief" }, awaiting_reply: true }),
      card("ordinary", { manager: { kind: "manager", id: "ordinary" }, manager_id: "ordinary", assigned: true, group: "assigned" })
    ], [item("ordinary", { tickets: [
      card("complete-child", { awaiting_approval: true, group: "awaiting_approval" }), card("agent-child"),
      card("historical", { stage: "done", ticket_status: "empty", group: "done" })
    ] })]);
    expect(rail.chiefGroups.flatMap((group) => group.cards.map((row) => row.id))).toEqual(["legacy-chief", "explicit-chief"]);
    expect(rail.items[0].groups.flatMap((group) => group.cards.map((row) => row.id))).toEqual(["complete-child", "agent-child", "historical"]);
    expect(rail.items[0].tickets).toHaveLength(3);
    expect(rail.items[0].conversationSignal).toBeUndefined();
  });

  // The server decides membership (its rail window leaves out backlogged and done Tickets) and
  // each row's group. The card orders rows by the mark each row shows (lib/railMark.ts), so a
  // row's place and its mark cannot disagree: the risk is a row that sorts by its server group
  // while it shows another mark, such as a working Ticket with an unread message.
  it("orders each card by the mark its rows show, newest first within a mark", () => {
    const rows = [
      card("idle", {activity_at:90}),
      card("agent-review", {group:"status_awaiting_approval", awaiting_agent_approval:true, activity_at:80}),
      card("working", {conversation_signal:{working:true, message_for_owner:false}, activity_at:70}),
      card("parked-working", {group:"status_awaiting_approval", awaiting_agent_approval:true, conversation_signal:{working:true, message_for_owner:false}, activity_at:65}),
      card("error", {group:"errored", agent_state:"errored", activity_at:60}),
      card("paired", {group:"assigned", assigned:true, activity_at:50}),
      card("answer-old", {group:"awaiting_answer", awaiting_answer:true, activity_at:5}),
      card("working-message", {conversation_signal:{working:true, message_for_owner:true}, activity_at:40}),
      card("approval-message", {group:"awaiting_approval", awaiting_approval:true, conversation_signal:{working:false, message_for_owner:true}, activity_at:1}),
      card("approval", {group:"awaiting_approval", awaiting_approval:true, activity_at:2}),
      card("approval-new", {group:"awaiting_approval", awaiting_approval:true, activity_at:30}),
    ];
    expect(buildWorkspaceRail(rows).chiefGroups.map((group) => [group.key, group.cards.map((row) => row.id)])).toEqual([
      ["review", ["approval-new", "approval"]], ["approval_message", ["approval-message"]],
      ["dot", ["working-message", "answer-old"]], ["paired", ["paired"]], ["errored", ["error"]],
      ["working", ["working", "parked-working"]], ["agent_review", ["agent-review"]], ["idle", ["idle"]]]);
  });

  it("keeps original records and moves a row when its mark changes", () => {
    const rows = [
      card("working", { awaiting_reply:true, conversation_signal:{working:true,message_for_owner:true} }),
      card("quiet", { ticket_status:"empty", group:"empty", awaiting_reply:true, conversation_signal:{working:false,message_for_owner:true} }),
      card("approval", { awaiting_reply:true, awaiting_approval:true, group:"awaiting_approval" }),
      card("answer", { awaiting_reply:true, awaiting_answer:true, group:"awaiting_answer" }),
      card("assigned", { awaiting_reply:true, assigned:true, group:"assigned" }),
      card("error", { awaiting_reply:true, agent_state:"errored", group:"errored" }),
      card("recent", {activity_at:20}),
      card("tie-b", {title:"Same", activity_at:10}),
      card("tie-a", {title:"Same", activity_at:10})
    ];
    const originals = structuredClone(rows);
    const before = buildWorkspaceRail(rows);
    const categories = (groups: typeof before.chiefGroups) => groups.map((group) => [group.key, group.cards.map((row) => row.id)]);
    expect(categories(before.chiefGroups)).toEqual([["review", ["approval"]], ["dot", ["answer", "quiet", "working"]],
      ["paired", ["assigned"]], ["errored", ["error"]], ["idle", ["recent", "tie-a", "tie-b"]]]);
    const withManagers = buildWorkspaceRail(rows, [item("active", {tickets:rows}),
      item("settled", {tickets:rows, settled:true})]);
    for (const groups of [withManagers.items[0].groups, withManagers.settledItems[0].groups]) {
      expect(groups).toEqual(before.chiefGroups);
      for (const row of rows) expect(groups.flatMap((group) => group.cards).find((entry) => entry.id === row.id)).toBe(row);
    }
    expect(rows).toEqual(originals);
    // Read messages leave the dot: the working row joins the working marks, the quiet row the idle ones.
    const after = stabilizeWorkspaceRail(buildWorkspaceRail(rows.map((row) => ({...row,
      awaiting_reply:false, conversation_signal:row.conversation_signal
        ? {...row.conversation_signal, message_for_owner:false} : undefined }))), before);
    expect(categories(after.chiefGroups)).toEqual([["review", ["approval"]], ["dot", ["answer"]],
      ["paired", ["assigned"]], ["errored", ["error"]], ["working", ["working"]], ["idle", ["recent", "tie-a", "tie-b", "quiet"]]]);
  });

  it("passes the authoritative recap through and returns nothing when it is absent", () => {
    const source = item("recap", {recap:"Full body.\n" + "The rest of the recap is available. ".repeat(12),recap_preview:"Full body.…", tickets:[card("live"), card("done", {stage:"done"})]});
    const rail = buildWorkspaceRail([], [source]);
    expect(rail.items[0].recap).toBe(source.recap);
    expect(workspaceListRecap(rail.items[0].recap)).toBe(source.recap);
    expect(workspaceListRecap(" ")).toBe("");
    expect(workspaceListRecap()).toBe("");
  });

  it("retains survivors through refetch and appends entries and re-entries per category", async () => {
    const initial = buildWorkspaceRail([card("a", {activity_at:20}), card("b", {activity_at:10})]);
    const refreshed = stabilizeWorkspaceRail(buildWorkspaceRail([
      card("b", {activity_at:90}), card("a", {activity_at:1}), card("new", {activity_at:100})]), initial);
    expect(refreshed.chiefGroups[0].cards.map((row) => row.id)).toEqual(["a", "b", "new"]);
    const moved = stabilizeWorkspaceRail(buildWorkspaceRail([
      card("a", {awaiting_approval:true, group:"awaiting_approval"}), card("b"), card("new")]), refreshed);
    expect(moved.chiefGroups.map((group) => group.key)).toEqual(["review", "idle"]);
    const reentered = stabilizeWorkspaceRail(buildWorkspaceRail([card("a"), card("b"), card("new")]), moved);
    expect(reentered.chiefGroups[0].cards.map((row) => row.id)).toEqual(["b", "new", "a"]);
    expect(reentered.chiefGroups[0].cards[2].awaiting_approval).toBe(false);
    // Hover defers reassignment and new groups, while the exact conversation stays live.
    const updated = buildWorkspaceRail([], [item("new-parent", { tickets: [
      card("a", {awaiting_approval:true, group:"awaiting_approval", title:"Changed title", conversation_id:"rebound",
        conversation_signal:{working:true,message_for_owner:false}})
    ] })]);
    const frozen = refreshWorkspaceRailSignals(reentered, updated);
    expect(frozen.chiefGroups[0].cards.map((row) => row.id)).toEqual(["b", "new", "a"]);
    expect(frozen.items).toEqual([]);
    expect(frozen.chiefGroups[0].cards[2]).toEqual({...reentered.chiefGroups[0].cards[2],
      conversation_id:"rebound", conversation_signal:{working:true,message_for_owner:false}});
    // A pointer can arrive after drain captures the answer but before exits settle.
    let presented: WorkspaceRailPresentation = {rail:reentered, settledOpen:false};
    const motion = createRailMotionController(() => null, () => presented, (next) => presented = next);
    motion.update({...presented, rail:updated});
    motion.freeze(true);
    await tick();
    expect(presented.rail).toEqual(frozen);
    motion.freeze(false);
    await tick();
    expect(presented.rail).toEqual(stabilizeWorkspaceRail(updated, frozen));
    motion.dispose();

  });

  it("fades a leaving row on the state spring, and never publishes a stale answer while it fades", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    let presented: WorkspaceRailPresentation = {rail:buildWorkspaceRail([card("departing"), card("leaving")]), settledOpen:false};
    const plays: {node:string; duration:number; finish:()=>void}[] = [];
    class Surface {
      dataset: Record<string,string> = {};
      parentElement = null;
      style = {setProperty() {}, removeProperty() {}};
      classList = {add() {}, remove() {}, contains:()=>false};
      constructor(readonly name:string) { this.dataset.railMotion = name; }
      getBoundingClientRect() { return {height:20, top:0, left:0}; }
      closest() { return null; }
      querySelector() { return null; }
      animate(_frames:Keyframe[], options:KeyframeAnimationOptions) {
        let finish!:()=>void;
        const finished = new Promise<void>(resolve => finish = resolve);
        plays.push({node:this.name, duration:Number(options.duration), finish});
        return {finished, effect:{target:this}, cancel:()=>finish()};
      }
    }
    vi.stubGlobal("HTMLElement", Surface);
    vi.stubGlobal("getComputedStyle", ()=>({backgroundColor:"white",color:"black",opacity:"1",transform:"none"}));
    vi.stubGlobal("document", {activeElement:null,createElement:()=>({getContext:()=>({fillStyle:"",fillRect() {},getImageData:()=>({data:[255,255,255,255]})})})});
    vi.stubGlobal("window", {matchMedia:()=>({matches:false,addEventListener() {},removeEventListener() {}})});
    const flush = async () => { for (let i=0;i<12;i++) await tick(); };
    const departing = new Surface("row:departing"), leaving = new Surface("row:leaving");
    const railRoot = {querySelector:()=>null, querySelectorAll:()=>[departing,
      ...(presented.rail.chiefGroups.some(group=>group.cards.some(row=>row.id==='leaving'))?[leaving]:[])],
      setAttribute() {}, removeAttribute() {}} as unknown as HTMLElement;
    const published:string[]=[];
    const motion=createRailMotionController(()=>railRoot,()=>presented,next=>{
      presented=next;published.push(next.rail.chiefGroups[0]?.cards[0]?.title ?? 'absent');
    });
    try {
      motion.update({rail:buildWorkspaceRail([card("departing",{title:"Stale"})]),settledOpen:false});
      const exit=plays[0];
      expect(exit.node).toBe('row:leaving');
      expect(exit.duration).toBeGreaterThan(0);
      motion.update({rail:buildWorkspaceRail([card("departing",{title:"Latest Agent"})]),settledOpen:false});
      await vi.advanceTimersByTimeAsync(SPRINGS.state.duration * 1000); await flush();
      expect(published).not.toContain('Stale');
      expect(presented.rail.chiefGroups[0].cards[0].title).toBe('Latest Agent');
      for(const play of plays.slice(1))play.finish();
      await flush();
    } finally { motion.dispose(); vi.unstubAllGlobals(); vi.useRealTimers(); }
  });

  it("preserves supplied active order, sorts Settled by update time, and keeps exact direct signals", () => {
    const rail = buildWorkspaceRail([], [
      item("newer", { created_at: 20,updated_at:100 }), item("older", { created_at: 10 }),
      item("urgent", { created_at: 0, awaiting_reply: true, conversation_signal: {working:true,message_for_owner:true} }),
      item("settled-old", {settled:true,created_at:100,updated_at:1}),
      item("settled-new", {settled:true,created_at:1,updated_at:30}),
      item("settled-tie", {settled:true,created_at:0,updated_at:30}),
      item("children-message", {})
    ]);
    expect(rail.items.map((row) => row.id)).toEqual(["newer", "older", "urgent", "children-message"]);
    expect(rail.settledItems.map(row=>[row.id,row.updatedAt])).toEqual([["settled-new",30],["settled-tie",30],["settled-old",1]]);
    expect(rail.items.map((row) => row.conversationSignal)).toEqual([undefined, undefined, {working:true,message_for_owner:true}, undefined]);
  });

  it("credits only manager order, matching controls, and no Settled message rows", () => {
    // A selector host tests acknowledgment refusal without another browser host.
    const rail=buildWorkspaceRail([], [item("older",{settled:true,updated_at:1}),item("newer",{settled:true,updated_at:2})]);
    const title=(text:string,label:string)=>({textContent:text,getAttribute:()=>label,querySelector:()=>null});
    let reopenLabel="Reopen newer",openLabel="Open newer",message=false;
    const rows=rail.settledItems.map(row=>({dataset:{settledItem:row.id},querySelector:(selector:string)=>
      selector==='.settled-title > span' ? title(row.title,'') : selector==='.settled-title'
        ? title(row.title,row.id==='newer'?openLabel:`Open ${row.title}`)
        : selector==='.reopen' ? title('Reopen',row.id==='newer'?reopenLabel:`Reopen ${row.title}`) : null}));
    const chief={querySelectorAll:()=>[],querySelector:(selector:string)=>selector==='.item-head .item-title'?title('Chief of Staff',''):{querySelector:()=>null}};
    let visible=rows;
    const root={querySelectorAll:(selector:string)=>selector==='.active-work-scroll > .manager-card-slot > .manager-card'?[chief]:visible,
      querySelector:(selector:string)=>selector==='[data-settled-count]'?title('2',''):message?{}:null} as unknown as HTMLElement;
    const matches=(open=true)=>railDomMatches(root,rail,null,open);
    expect(matches()).toBe(true);
    visible=[...rows].reverse();expect(matches()).toBe(false);visible=rows;
    reopenLabel='Reopen older';expect(matches()).toBe(false);reopenLabel='Reopen newer';
    openLabel='Open older';expect(matches()).toBe(false);openLabel='Open newer';
    message=true;expect(matches()).toBe(false);
    visible=[];expect(matches(false)).toBe(false);
    message=false;expect(matches(false)).toBe(true);
  });

  it("states the stage, approval limit and reviewer for each hover state", () => {
    const ticket = {...card("reviewing", {stage:"review", stage_label:"Review"}), ceiling:"needs_consequences",
      ceiling_label:"Consequences", ceiling_holder:{kind:"chief",id:"chief"}, conversation_signal:{working:true}};
    const approval = "Approved through Consequences, then Chief reviews";
    const setup = {step:"preparing_workspace" as const, began_at:1, machine_id:"local"};
    expect(workspaceWorkerStage({...ticket, worker_setup:setup, conversation_signal:undefined})).toEqual({current:"At Review", approval});
    expect(workspaceWorkerStage({...ticket, worker_setup:{...setup, step:"starting_worker"}})).toEqual({current:"Working on Review", approval});
    expect(workspaceWorkerStage({...ticket, stage_ownership:"paired"}).current).toBe("Working with you on Review");
    expect(workspaceWorkerStage({...ticket, group:"status_awaiting_approval"})).toEqual({current:"Waiting for Chief to review Review", approval:""});
    expect(workspaceWorkerStage({...ticket, group:"awaiting_approval", ceiling_holder:{kind:"owner",id:"owner"}})).toEqual({current:"Waiting for your review of Review", approval:""});
    expect(workspaceWorkerStage({...ticket, group:"awaiting_approval", ceiling_holder:{kind:"manager",id:"m"}, ceiling_holder_name:"Design"}).current).toBe("Waiting for Design to review Review");
    expect(workspaceWorkerStage({...ticket, ceiling_holder:{kind:"manager",id:"m"}, ceiling_holder_name:"Design"}).approval).toBe("Approved through Consequences, then Design reviews");
    expect(workspaceWorkerStage({...ticket, ceiling_holder:{kind:"owner",id:"owner"}}).approval).toBe("Approved through Consequences, then you review");
    expect(workspaceWorkerStage({...ticket, group:"done"})).toEqual({current:"Done", approval:""});
    expect(workspaceWorkerStage({...ticket, conversation_signal:{working:false}})).toEqual({current:"At Review · Worker idle", approval});
    expect(workspaceWorkerStage({...ticket, ceiling:"review", ceiling_label:"Review"}).approval).toBe("Approved through this stage, then Chief reviews");
    expect(workspaceWorkerStage({...ticket, ceiling:"done", ceiling_label:"Done"}).approval).toBe("Approved through Done");
    expect(workspaceWorkerStage({...ticket, ceiling:undefined, ceiling_label:undefined}).approval).toBe("");
    for (const [group, current] of [["blocked", "Blocked at Review"], ["errored", "Last turn failed at Review"], ["awaiting_answer", "Waiting for your answer at Review"], ["backlog", "In backlog at Review"], ["assigned", "Paired on Review"]] as const)
      expect(workspaceWorkerStage({...ticket, group})).toEqual({current, approval});
    expect(workspaceWorkerStage({...ticket, stage_label:undefined})).toEqual({current:"", approval:""});
  });
});

// Shared-publication adoption: these are browser adapters, not a new Signal policy.
import { createNavigationCollection } from './support/navigation/collection';
import { createNavigationKnowledge } from '../src/lib/navigation/knowledge';
import { navigationWorkspacePresentation, navigationTicketMasthead, navigationWorkingAgentCount, reviewProposalDetailMatches } from '../src/lib/navigation/presentation';
import { currentSnapshot, conversation, continuity, envelope } from './support/navigation/fixtures';
import { encodeCursor } from './support/navigation/fixtures';
import type { TicketRecord, NavigationRecord } from '../src/lib/navigation/contracts';
import { conversationSignalKind } from '../src/lib/conversationSignal';
const sourceTicket:(TicketRecord & {value:import('../src/lib/navigation/contracts').TicketValue})={kind:'ticket',id:'source-ticket',value:{
  title:'Source Ticket',recap:'Full source recap.\n'+'Body continues. '.repeat(20),recap_preview:'Source recap',recap_updated_at:null,recap_stage_changed:false,worker_type:'coding',stage_label:'Implementation',workflow_label:'Coding',stage:'needs_implementation',ticket_status:'empty',blocked:false,created_at:1,
  updated_at:11,worker_step_claim_out:false,deadline:null,project_id:'project',manager_kind:'manager',
  manager_id:'item',conversation_id:'conversation',is_backlogged:false,ceiling:'needs_implementation',
  ceiling_holder:{kind:'owner',id:'owner'},gating_field:'implementation',proposal_field:null,proposal_id:0,
  proposal_created_at:null,stage_ownership:'worker',terminal:false,machine_id:'75a49e78-97de-4e28-8dc5-79646761c46f',locale:'en'}};
const sourceRecords:NavigationRecord[]=[sourceTicket,conversation('conversation'),
  {kind:'manager',id:'item',value:{sidebar_position:0,title:'Parent',recap:'Full parent recap.\n'+'Body continues. '.repeat(20),recap_preview:'Parent recap',recap_updated_at:null,created_at:1,updated_at:11,project_id:'project',settled:false,conversation_id:null}},
  {kind:'project',id:'project',value:{name:'Project'}},
  {kind:'chief',id:'chief',value:{label:'Chief',conversation_id:null}},
  {kind:'address',id:'address',value:{owner_kind:'ticket',owner_id:'source-ticket',conversation_id:'conversation',current:true,parent_kind:'manager',parent_id:'item'}}];

describe('canonical navigation workspace presentation',()=>{
  it('passes rail window order to the rendered projection independently of record and creation order',()=>{
    const adapter=createNavigationCollection(),knowledge=createNavigationKnowledge();
    const parent=sourceRecords.find((record):record is import('../src/lib/navigation/contracts').ManagerRecord=>record.kind==='manager')!;
    const manager=(id:string,created_at:number)=>({...parent,id,value:{...parent.value,created_at}});
    adapter.publishSnapshot(currentSnapshot({...continuity,records:[manager('first-created',1),manager('dependency',0),manager('last-created',3),manager('middle-created',2)]}),'rail-order');
    try {
      for(const ids of [['middle-created','last-created','first-created'],['first-created','middle-created','last-created']]) {
        const members=ids.map(id=>({kind:'manager' as const,id}));
        const view=knowledge.accept({...adapter.getPublication()!,view:{id:'rail',scopeGeneration:0,contentVersion:ids.join(','),orderingGeneration:'fixture',
          windows:[{window_id:'rail_parents',request:{section:'rail_parents',owner:null,group:'all',child_filter:'all',anchor:null,direction:'after',limit:60},
            members,total:3,previous:null,next:null,forward_overlap:null,backward_overlap:null}],
          counts:{running_conversations:0,out_claims:0,review:0,unread:0,settled:0}}});
        const projected=navigationWorkspacePresentation(view);
        // BoardRoute filters membership before it builds the rail. Dependency order cannot win.
        const parents=new Set(members.map(key=>key.id));
        expect(buildWorkspaceRail(projected.tickets,projected.managers.filter(row=>parents.has(row.id))).items.map(row=>row.id)).toEqual(ids);
        expect(projected.managersById.has('dependency')).toBe(true);
      }
    } finally {adapter.destroy();}
  });
  it('carries the workflow limit and holder name into the hover facts',()=>{
    const adapter=createNavigationCollection(),knowledge=createNavigationKnowledge();
    try {
      const source={...sourceTicket,value:{...sourceTicket.value,stage_ownership:'paired',ceiling:'needs_consequences',ceiling_label:'Consequences',ceiling_holder:{kind:'manager',id:'item'}}};
      adapter.publishSnapshot(currentSnapshot({...continuity,records:[source,...sourceRecords.slice(1)]}),'hover');
      const ticket=navigationWorkspacePresentation(knowledge.accept(adapter.getPublication()!)).tickets[0];
      expect(ticket).toMatchObject({ceiling:'needs_consequences',ceiling_label:'Consequences',ceiling_holder_name:'Parent',stage_ownership:'paired'});
      expect(workspaceWorkerStage(ticket)).toEqual({current:'Waiting for your answer at Implementation', approval:'Approved through Consequences, then Parent reviews'});
    } finally {adapter.destroy();}
  });
  it('names the masthead Manager through the assigned parent without a raw Ticket fallback',()=>{
    const adapter=createNavigationCollection(),knowledge=createNavigationKnowledge();
    try {
      const read=(records:NavigationRecord[])=>{
        adapter.publishSnapshot(currentSnapshot({...continuity,records}),'masthead');
        return navigationTicketMasthead(knowledge.accept(adapter.getPublication()!),sourceTicket.id);
      };
      expect(read(sourceRecords)).toMatchObject({id:sourceTicket.id,title:'Source Ticket',manager:'Parent',conversation_id:'conversation',
        conversation_signal:{working:true,message_for_owner:true}});
      expect(read(sourceRecords.filter(record=>record.kind!=='manager'))).toBeUndefined();
      // A Chief Ticket names the Chief, by the Chief's own label.
      expect(read(sourceRecords.map(record=>record.kind==='ticket' ? {...record,value:{...record.value,manager_id:null,manager_kind:'chief'}} : record))?.manager).toBe('Chief');
      expect(read(sourceRecords.filter(record=>record.kind!=='ticket'))).toBeUndefined();
    } finally {adapter.destroy();}
  });
  it('preserves independent canonical structural facts and exact known/unknown conversation values',()=>{
    const adapter=createNavigationCollection(),knowledge=createNavigationKnowledge();
    try {
      const source={...sourceTicket,value:{...sourceTicket.value,ticket_status:'awaiting_approval',blocked:true,
        stage_ownership:'user',ceiling_holder:{kind:'owner',id:'owner'}}};
      adapter.publishSnapshot(currentSnapshot({...continuity,records:[source,...sourceRecords.slice(1)]}),'source');
      const view=knowledge.accept(adapter.getPublication()!);
      const first=navigationWorkspacePresentation(view);
      expect(first.tickets[0].recap).toBe(sourceTicket.value.recap);
      const parent=sourceRecords.find(record=>record.kind==='manager')!;
      expect(first.managers[0].recap).toBe(parent.value.recap);
      expect(first.managers[0].updated_at).toBe(11);
      // A block defers approval while the live turn and unread conversation mark remain visible.
      expect(first.tickets[0]).toMatchObject({blocked:true,assigned:false,awaiting_approval:false,awaiting_agent_approval:false,
        agent_state:'working',awaiting_reply:true,conversation_signal:{working:true,message_for_owner:true}});
      expect(buildWorkspaceRail(first.tickets,first.managers).items[0].groups.flatMap(group=>group.cards.map(row=>row.group))).toEqual(['blocked']);
      // A lost live link keeps the server's last decision; only the conversation facts become unknown.
      const retained=navigationWorkspacePresentation(knowledge.loseRuntime()!);
      expect(retained.tickets[0]).toMatchObject({agent_state:'working',awaiting_reply:true,awaiting_answer:null,
        conversation_signal:{message_for_owner:true}});
      expect(retained.tickets[0].conversation_signal).not.toHaveProperty('working');
      expect(retained.managers[0].tickets).toHaveLength(1);
      expect(retained.managers[0].project).toBe('Project');
      knowledge.invalidateDurableFact('conversation','message_for_owner',10);
      const unknown=navigationWorkspacePresentation(knowledge.getView()!);
      expect(unknown.tickets[0].awaiting_reply).toBeNull();
      expect(unknown.tickets[0].conversation_signal).not.toHaveProperty('message_for_owner');
      expect(unknown.tickets[0].agent_state).toBe('working');
      const done={...source,value:{...source.value,stage:'done',ticket_status:'empty',terminal:true}};
      adapter.publishSnapshot(currentSnapshot({...continuity,revision:'1',records:[done,...sourceRecords.slice(1)]}),'done');
      knowledge.accept(adapter.getPublication()!);knowledge.loseRuntime();
      expect(navigationWorkspacePresentation(knowledge.getView()!).tickets[0]).toMatchObject({group:'done',agent_state:'working'});
      const agentApproval={...source,value:{...source.value,ticket_status:'awaiting_approval',blocked:false,stage_ownership:'worker',ceiling_holder:{kind:'owner',id:'another'}}};
      adapter.publishSnapshot(currentSnapshot({...continuity,revision:'2',records:[agentApproval]}),'agent-approval');
      const last=navigationWorkspacePresentation(knowledge.accept(adapter.getPublication()!)).tickets[0];
      expect(last.awaiting_approval).toBe(false);expect(last.awaiting_agent_approval).toBe(true);
    } finally {adapter.destroy();}
  });
  it('reads a Worker being set up as setting_up, below a live turn',()=>{
    const adapter=createNavigationCollection(),knowledge=createNavigationKnowledge();
    try {
      const worker_setup={step:'preparing_workspace' as const,began_at:100,machine_id:sourceTicket.value.machine_id};
      const read=(conversation_id:string | null)=>{
        const ticket={...sourceTicket,value:{...sourceTicket.value,conversation_id,worker_setup}};
        adapter.publishSnapshot(currentSnapshot({...continuity,records:[ticket,...sourceRecords.slice(1)]}),'setup');
        return navigationWorkspacePresentation(knowledge.accept(adapter.getPublication()!));
      };
      const before=read(null);
      expect(before.tickets[0]).toMatchObject({agent_state:'setting_up',worker_setup,conversation_signal:{setting_up:true}});
      expect(conversationSignalKind(before.tickets[0].conversation_signal)).toBe('setting_up');
      expect(before.ticketMastheadsById.get(sourceTicket.id)?.worker_setup).toEqual(worker_setup);
      expect(buildWorkspaceRail(before.tickets,before.managers).items[0].groups.flatMap(group=>group.cards.map(row=>row.group))).toEqual(['agent']);
      const running=read('conversation').tickets[0];
      expect(running.agent_state).toBe('working');
      expect(conversationSignalKind({...running.conversation_signal,message_for_owner:false})).toBe('working');
    } finally {adapter.destroy();}
  });
  it('keeps a ready Consequences Stage with its Worker while the label manifest stays stale',()=>{
    const adapter=createNavigationCollection(),knowledge=createNavigationKnowledge();
    const staleLabels=buildLifecycle({worker_type:'coding',label:'Coding',stages:[{id:'needs_implementation',label:'Implementation',gating_field:'implementation',is_terminal:false,ownership_mode:'worker'}],advance:{},fields:[{id:'implementation',label:'Implementation'}],ceiling_range:[],default_ceiling:'needs_implementation',worker_profile_id:'worker',default_backend:'codex',default_model:null,default_reasoning_effort:null});
    const records=[{...sourceTicket,value:{...sourceTicket.value,conversation_id:null}},...sourceRecords.slice(2)];
    const seen:string[]=[];
    adapter.subscribe(publication=>{
      const projected=navigationWorkspacePresentation(knowledge.accept(publication));
      seen.push(buildWorkspaceRail(projected.tickets,projected.managers).items[0].groups[0].cards[0].group);
    });
    try {
      adapter.publishSnapshot(currentSnapshot({...continuity,records}),'before');
      const batch={...continuity,base_revision:'0',revision:'1',upserts:[{...sourceTicket,value:{...sourceTicket.value,conversation_id:null,gating_field:'consequences'}}],deletes:[]};
      adapter.publishBatch(envelope(batch),encodeCursor(batch),'gating-only');
      expect(seen).toEqual(['agent','agent']);
      expect(staleLabels.gatingField.needs_implementation).toBe('implementation');
      const ticket=navigationWorkspacePresentation(knowledge.getView()!).tickets[0];
      expect(ticket.gating_field).toBe('consequences');
      expect(workspaceWorkerStage(ticket)).toEqual({current:'At Implementation · Worker idle', approval:''});
    } finally {adapter.destroy();}
  });
  it('retains exact historical unread addresses independently of current conversation and visible sidebar classification',()=>{
    const adapter=createNavigationCollection(),knowledge=createNavigationKnowledge();
    const historical:NavigationRecord={kind:'address',id:'historical',value:{owner_kind:'ticket',owner_id:'source-ticket',conversation_id:'past',current:false,parent_kind:'manager',parent_id:'item'}};
    try {
      adapter.publishSnapshot(currentSnapshot({...continuity,records:[...sourceRecords,conversation('past'),historical]}),'aliases');
      const projected=navigationWorkspacePresentation(knowledge.accept(adapter.getPublication()!));
      expect(projected.messages.map(row=>[row.id,row.conversationId,row.parentId])).toEqual([
        ['source-ticket','conversation','item'],['source-ticket','past','item']]);
      expect(projected.tickets[0].conversation_id).toBe('conversation');
      expect(projected.messages.every(row=>row.conversationSignal?.message_for_owner)).toBe(true);
      const readPast=conversation('past',20,false);
      readPast.value.attention.current!.signal.working=false;
      const batch={...continuity,base_revision:'0',revision:'1',upserts:[readPast],deletes:[]};
      adapter.publishBatch(envelope(batch),encodeCursor(batch),'read-history');
      const afterRead=navigationWorkspacePresentation(knowledge.accept(adapter.getPublication()!));
      expect(afterRead.messages.map(row=>row.conversationId)).toEqual(['conversation']);
      expect(afterRead.conversationSignals.get('past')).toEqual({working:false,message_for_owner:false});
      expect(afterRead.conversationSignals.get('conversation')).toEqual({working:true,message_for_owner:true});
      expect(afterRead.conversationSignals.get('deleted-history')).toBeUndefined();
    } finally {adapter.destroy();}
  });
});


describe('shared runtime counts and proposal identity',()=>{
  it('keeps working counts exact through atomic loss and replacement, and rejects stale proposal bodies',()=>{
    const adapter=createNavigationCollection(),knowledge=createNavigationKnowledge();
    const ask=(id:string,stamp:number,changes:Partial<import('../src/lib/navigation/contracts').TicketValue>={}):(TicketRecord & {value:import('../src/lib/navigation/contracts').TicketValue})=>({kind:'ticket',id,value:{...sourceTicket.value,
      ticket_status:'awaiting_approval',proposal_field:'plan',gating_field:'implementation',proposal_created_at:stamp,proposal_id:1,...changes}});
    const records:NavigationRecord[]=[ask('b',2,{is_backlogged:true,blocked:true,terminal:true,worker_step_claim_out:true}),
      ask('c',2),ask('a',2),ask('earliest',1),ask('manager',0,{ceiling_holder:{kind:'chief',id:'chief'}}),
      ask('claim-only',0,{ticket_status:'empty',worker_step_claim_out:true,conversation_id:null}),
      ...sourceRecords.slice(1).filter(record=>record.kind!=='chief').map(record=>record.kind==='manager' ? {...record,value:{...record.value,conversation_id:'manager-current'}} : record),conversation('historical'),conversation('unlinked'),conversation('manager-current'),
      {kind:'chief',id:'chief',value:{label:'Chief',conversation_id:'conversation'}},
      {kind:'address',id:'history',value:{owner_kind:'ticket',owner_id:'a',conversation_id:'historical',current:false,parent_kind:'chief',parent_id:'chief'}}];
    try {
      const initial=records.find(record=>record.kind==='conversation' && record.id==='conversation');
      if (initial?.kind==='conversation') {initial.value.attention.current!.signal.working=false;initial.value.attention.current!.awaiting_answer=false;}
      const manager=records.find(record=>record.kind==='conversation' && record.id==='manager-current');
      if (manager?.kind==='conversation') manager.value.attention.current!.signal.working=false;
      adapter.publishSnapshot(currentSnapshot({...continuity,records}),'counts');
      let view=knowledge.accept(adapter.getPublication()!);
      expect(navigationWorkingAgentCount(view)).toBe(0);
      const active=conversation('conversation',0,false);active.value.attention.current!.signal.working=true;active.value.attention.current!.awaiting_answer=false;
      const historical=conversation('historical');historical.value.attention.current!.signal.working=true;
      adapter.publishBatch(envelope({...continuity,base_revision:'0',revision:'1',upserts:[active,historical,conversation('manager-current')],deletes:[]}),encodeCursor({...continuity,revision:'1'}),'counts-batch');
      view=knowledge.accept(adapter.getPublication()!);
      expect(navigationWorkingAgentCount(view)).toBe(2);
      const lost=knowledge.loseRuntime()!;
      expect(navigationWorkingAgentCount(lost)).toBeNull();
      const missing={...view,conversations:new Map([...view.conversations].filter(([id])=>id!=='conversation'))};
      expect(navigationWorkingAgentCount(missing)).toBeNull();
      const staleConversations=new Map(view.conversations);
      const current=staleConversations.get('conversation')!;
      if(current.working.state!=='fresh')throw new Error('Expected current working fact');
      staleConversations.set('conversation',{...current,working:{...current.working,state:'retained'}});
      expect(navigationWorkingAgentCount({...view,conversations:staleConversations})).toBeNull();
      staleConversations.set('conversation',{...current,working:{state:'unknown'}});
      expect(navigationWorkingAgentCount({...view,conversations:staleConversations})).toBeNull();
      const empty={...view,publication:{...view.publication,records:[]}};
      expect(navigationWorkingAgentCount(empty)).toBe(0);
      // Identity is stricter than same-field membership; a newer body cannot wear an older stamp.
      const item={review_item_type:'proposal' as const,ticket_id:'earliest',field:'implementation',title:'Earliest',waiting_since:1,proposal_field:'plan',proposal_id:1};
      const detail={id:'earliest',pending_proposal:{field:'plan',created_at:1,proposal_id:2,body:'replacement',proposed_by:'agent'}};
      expect(reviewProposalDetailMatches(item,detail)).toBe(false);
    } finally {adapter.destroy();}
  });
});
