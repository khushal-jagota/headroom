<script lang="ts">
  import { onDestroy } from "svelte";
  import { navigationApplication } from "../lib/navigation/application.svelte";

  import { managerPageGroups } from "../lib/managerPage";
  import { workspaceGroupLabel } from "../lib/workspaceRail";
  import { WORK_ITEM_TICKET_GROUPS, workItemTicketOrder, type WorkItemTicketFacts } from "../lib/workItemPresentation";
  import { workspaceAddress } from "../lib/workspaceAddress";
  import type { ManagerPrincipal, ManagerChildFilter } from "../lib/types";
  import type { ViewWindow } from "../lib/navigation/contracts";
  import Disclosure from "./Disclosure.svelte";
  import { navigationScrollWindow } from "../lib/navigation/views/scrollWindow";
  import NavigationWindowPages from "./NavigationWindowPages.svelte";
  import { viewWindow } from "../lib/navigation/views/owner";
  import { navigationWindow } from "../lib/navigation/presentation";
  import ResourceState from "./ResourceState.svelte";
  import TicketGroups from "./TicketGroups.svelte";

  let { principal, publication, filter, onHover, onLeave }: {
    principal: ManagerPrincipal;
    publication?: import("../lib/navigation/publication").NavigationPublication;
    filter: ManagerChildFilter;
    onHover?: (element: HTMLElement, ticketId: string, immediate?: boolean) => void;
    onLeave: () => void;
  } = $props();
  const navigation = navigationApplication();
  let effective = $state.raw<import("../lib/navigation/knowledge").EffectiveNavigationView | undefined>(undefined);
  $effect(() => { const view = navigation?.selectors.effective; if (view) effective = view; });
  let shared = $derived(effective && navigation ? navigation.presentationFor(effective) : undefined);
  let scopeOwner=$derived({kind:principal.kind==='chief'?'chief' as const:'manager' as const,id:principal.id});
  let scopedWindow=$derived(navigationWindow(shared,'children',scopeOwner,filter));
  let scopedGroups=$derived(principal.kind!=='chief' && filter==='active');
  let groupPages=$state<Record<string,{anchor:string|null;direction:'before'|'after'}>>({});
  const activeDefinitions=WORK_ITEM_TICKET_GROUPS.filter(group=>group.key!=='awaiting_reply');
  const windowRows=(window:ViewWindow)=>window.members.flatMap(key=>{const row=shared?.ticketsById.get(key.id);return row?[row]:[];});
  // A count arrives before its rows: a group asks for rows only once it knows it has some.
  // An open group with a count and no rows yet is unanswered.
  const answered=(window:ViewWindow,open:boolean)=>!open || window.total===0 || window.request.limit>0;
  let groupWindows=$derived(scopedGroups ? activeDefinitions.map(definition=>({definition,window:navigationWindow(shared,'children',scopeOwner,'active',definition.key)})) : []);
  let ordinaryGroups=$derived(groupWindows.flatMap(({definition,window})=>{
    if(!window?.total)return [];
    return [{...definition,count:window.total,window,tickets:windowRows(window)}];
  }));
  let rows = $derived(scopedGroups?ordinaryGroups.flatMap(group=>group.tickets):scopedWindow ? windowRows(scopedWindow) : []);
  let classified = $derived(scopedGroups?ordinaryGroups:filter === "active" ? managerPageGroups<WorkItemTicketFacts>(rows).map(group=>({...group,count:group.tickets.length,window:undefined as ViewWindow|undefined})) : []);
  // The sidebar's groups, named as the sidebar names them. TicketGroups applies Focus.
  let groups = $derived(classified.map(group=>({...group,label:workspaceGroupLabel(group.key,group.label),cards:group.tickets})));
  const ticketHref=(ticket:WorkItemTicketFacts)=>workspaceAddress(principal.kind === "manager"
    ? { kind: "ticket", id: ticket.id, openedFromManagerId: principal.id } : { kind: "ticket", id: ticket.id });
  const rowHover=(target:HTMLElement,ticket:WorkItemTicketFacts,immediate?:boolean)=>onHover?.(target,ticket.id,immediate);
  // Each Manager group pages its own window as the reader scrolls (the Chief pages with buttons).
  const groupPaging=(group:{key:string})=>({window:groups.find(item=>item.key===group.key)?.window,activate:()=>navigation?.owner.prioritizeWindow(groups.find(item=>item.key===group.key)?.window?.request),
    selector:'[data-ticket-id]',key:(node:HTMLElement)=>node.dataset.ticketId ?? '',move:(next:string,nextDirection:'before'|'after')=>{groupPages[group.key]={anchor:next,direction:nextDirection};}});
  const pageGroup=(node:HTMLElement,group:{key:string})=>{
    const handle=navigationScrollWindow(node,groupPaging(group));
    return {update:(next:{key:string})=>handle.update?.(groupPaging(next)),destroy:()=>handle.destroy?.()};
  };
  let sectionOpen = $state(false);
  // The section first draws when its own windows have all answered. It never draws from
  // rows that another surface happened to load.
  let settled = $derived(scopedWindow!==undefined && (scopedGroups
    ? groupWindows.every(({window})=>window!==undefined && answered(window,true))
    : answered(scopedWindow,filter==='active' || sectionOpen)));
  // Grouped sections hold that first draw. Other sections ask for every row up front,
  // so they wait for their window whenever the reader opens them.
  let drawn = $state(false);
  $effect(() => { if (settled) drawn = true; });
  let ready = $derived(scopedGroups ? drawn : settled);
  let anchor=$state<string|null>(null);
  let direction=$state<'before'|'after'>('after');
  const demand=`children:${crypto.randomUUID()}`;
  $effect(()=>{
    const grouped=principal.kind!=='chief' && filter==='active';
    const windows=[viewWindow('children',scopeOwner,{child_filter:filter,limit:grouped?0:filter==='active'||sectionOpen?(principal.kind==='chief'?30:60):0,anchor,direction})];
    if(grouped)for(const definition of activeDefinitions){
      const known=navigationWindow(shared,'children',scopeOwner,'active',definition.key);
      windows.push(viewWindow('children',scopeOwner,{child_filter:'active',group:definition.key,limit:known?.total?60:0,...groupPages[definition.key]}));
    }
    navigation?.owner.setDemand(demand,{windows});
  });
  onDestroy(()=>navigation?.owner.setDemand(demand,undefined));

  let count = $derived(scopedWindow?.total);
  let placeholderHeight = $derived(count === undefined ? undefined : `${Math.min(count, principal.kind === 'chief' ? 30 : 60) * 28 + 2}px`);
  let label = $derived(filter === "backlogged" ? "Backlogged" : "Done");

</script>

<div data-worker-section={filter} data-empty={filter !== "active" && count === 0 ? "true" : undefined} use:navigationScrollWindow={{window:principal.kind==='chief'||scopedGroups||(filter!=='active'&&!sectionOpen)?undefined:scopedWindow,activate:()=>navigation?.owner.prioritizeWindow(scopedWindow?.request),selector:'[data-ticket-id]',key:node=>node.dataset.ticketId ?? '',move:(next,nextDirection)=>{anchor=next;direction=nextDirection;}}}>
  {#snippet contents()}
    <div class:known-child-count={filter !== 'active' && count !== undefined} style:--child-placeholder-height={placeholderHeight}>
    <ResourceState shape="rows" loading={!ready} hasData={ready} loadingText={`Loading ${filter === "active" ? "Workers" : label}…`}>
      {#if filter === "active"}
        <TicketGroups id={`page:${principal.kind}:${principal.id}`} {groups} href={ticketHref} onWorkerHover={rowHover} {onLeave} groupAction={scopedGroups ? pageGroup : undefined} />
      {:else}
        <TicketGroups id={`page:${principal.kind}:${principal.id}`} heading={false} groups={[{key:filter === "backlogged" ? "backlog" : "done",label,cards:[...rows].sort(workItemTicketOrder)}]} href={ticketHref} onWorkerHover={rowHover} {onLeave} />
      {/if}
      {#if (scopedGroups?count:rows.length) === 0}<div class="manager-workspace-empty">No {filter === "active" ? "active Workers" : label === "Done" ? "completed Workers" : "backlogged Workers"}</div>{/if}
      {#if scopedWindow && principal.kind==='chief'}
        <NavigationWindowPages window={scopedWindow} label={filter==='active'?'Active Workers':label} onPage={(next,nextDirection)=>{anchor=next;direction=nextDirection;}} />
      {/if}
    </ResourceState>
    </div>
  {/snippet}
  {#if filter === "active"}
    {@render contents()}
  {:else}
    <Disclosure variant="manager-group" class="manager-workspace-status" data-workspace-group={filter === "backlogged" ? "backlog" : "done"}
      defaultOpen={false} onReaderToggle={(open) => sectionOpen = open} chevron="none">
      {#snippet summary()}
        <span class="manager-workspace-status-label">{label}</span>
        <span class="manager-workspace-count" data-group-count>{count ?? ""}</span>
      {/snippet}
      {#if sectionOpen}{@render contents()}{/if}
    </Disclosure>
  {/if}
</div>

<style>
  /* A folded section already knows its count. Reserve its compact rows, not a full list. */
  .known-child-count :global(.skeleton-region[data-active]) {
    height:var(--child-placeholder-height);
    min-height:var(--child-placeholder-height);
    overflow:hidden;
  }
  .known-child-count :global(.skeleton-rows) { padding:0; }
  .known-child-count :global(.skeleton-rows-head) { display:none; }
  .known-child-count :global(.skeleton-rows-body) { padding:2px 0 0; }
  .known-child-count :global(.skeleton-list-row) { height:28px; padding:2px var(--space-3); }
</style>
