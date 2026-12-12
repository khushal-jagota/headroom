<script lang="ts">
  import { workspaceRailWash } from "../lib/workspaceRailWash";
  import { viewWindow } from "../lib/navigation/views/owner";
  import { navigationScrollWindow } from "../lib/navigation/views/scrollWindow";
  import { createScrollWindowCoordinator } from "../lib/navigation/views/scrollWindowRestoration";
  import type { ViewWindowRequest } from "../lib/navigation/contracts";
  import { selectedRecap } from "../lib/navigation/views/recap.svelte";
  import ErrorLine from "../components/ErrorLine.svelte";
  import { untrack, tick, onDestroy } from "svelte";
  import { navigationApplication } from "../lib/navigation/application.svelte";
  import { navigationWindow, type NavigationPresentation } from "../lib/navigation/presentation";
  import { stabilizeWorkspaceRail } from "../lib/workspaceRail";
  import {refreshAtBoundary} from "../lib/pageKit/presentation";
  import {headlineFor,headlinesQuery} from "../lib/pageKit/headlines";
  import type { NavigationPublication } from "../lib/navigation/publication";
  import { createRailMotionController, type WorkspaceRailPresentation } from "../lib/workspaceRailMotion";
  import { onMount } from "svelte";
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "../lib/queryCatalogue";
  import { mutateJson } from "../lib/mutate";
  import { buildWorkspaceRail, workspaceListRecap, type WorkspaceRailItem } from "../lib/workspaceRail";
  import { RAIL_MIN_WIDTH, RAIL_MAX_WIDTH, RAIL_DEFAULT_WIDTH, clampRailWidth, readRailWidth, saveRailWidth, railWidthForKey, createRailHoverController, listenForUserScroll } from "../lib/workspaceRailInteraction";
  import { correctedWorkspaceAddress, whatTheAddressOpens, workspaceAddress, type WorkspaceAddress } from "../lib/workspaceAddress";
  import type { ManagedFileTarget } from "../lib/filePreview";
  import type { WorkItemTicketFacts } from "../lib/workItemPresentation";
  import ConversationSignalMark from "../components/ConversationSignalMark.svelte";
  import ChiefConversation from "../components/ChiefConversation.svelte";
  import ResourceState from "../components/ResourceState.svelte";
  import LazyRegion from "../components/LazyRegion.svelte";
  import { cachedImport } from "../lib/lazyViews";
  import WorkspaceRailCard from "../components/WorkspaceRailCard.svelte";
  import WorkspaceRailHover from "../components/WorkspaceRailHover.svelte";
  import StageTopLine from "../components/stage/StageTopLine.svelte";
  import StageTopCard from "../components/stage/StageTopCard.svelte";
  import StageBottomCard from "../components/stage/StageBottomCard.svelte";
  import Horizon from "../components/Horizon.svelte";
  import StageSeams from "../components/stage/StageSeams.svelte";
  import { projectSeamColour, SEAM_CHIEF, SEAM_REVIEW, type SeamPlace } from "../lib/stage/seams";
  import { stageSidebar, wideLayout, type StageDrawer } from "../lib/stage/frame.svelte";
  import type { SettingsSection } from "../lib/settings/address";
  import { layoutChangesJump } from "../lib/artifactViewer.svelte";

  import type { Snippet } from "svelte";
  // The Stage: the sidebar's two cards and the list between them, and the page panel. A page
  // outside the workspace (Review, Settings, a file) comes in as `externalPane`.
  let { address, place, externalPane, railStatus, reviewCount, unreachable = false, onReview = false, selectReview, settingsSection = null }: {
    address: WorkspaceAddress;
    /** The address on screen. */
    place: string;
    externalPane?: Snippet;
    railStatus?: Snippet;
    reviewCount: number;
    /** Panels cannot be reached: the hidden sidebar's button says so. */
    unreachable?: boolean;
    onReview?: boolean;
    selectReview: (event: MouseEvent) => void;
    /** The Settings section on screen, or null away from Settings. */
    settingsSection?: SettingsSection | null;
  } = $props();
  const navigation = (() => {
    const context = navigationApplication();
    if (!context) throw new Error("Workspace requires the application navigation owner");
    return context;
  })();
  // Chief recap is dedicated content outside navigation records, so the popover
  // reads it from the same settings query the Chief conversation pane already uses.
  const chiefSettings = createQuery(() => queries.chiefSettings());
  const headlines=createQuery(()=>headlinesQuery());
  $effect(()=>{if(headlines.data)return refreshAtBoundary(headlines.data.next_refresh_at,()=>void headlines.refetch());});
  const holderHeadline=(kind:'chief'|'manager',id:string)=>headlineFor(headlines.data?.headlines,{kind,id});
  let workspace = $state.raw<NavigationPresentation | null>(null);
  let displayedPublication = $state.raw<NavigationPublication | null>(null);
  $effect(() => {
    const effective = navigation.selectors.effective;
    if (effective) {
      workspace = navigation.presentationFor(effective);
      displayedPublication = effective.publication;
    }
  });

  let opening = $derived(whatTheAddressOpens(address));
  let managerId=$derived(opening.openManagerId);
  const selectedPaneModule = $derived.by(() => {
    if (opening.markedTicketId) return cachedImport("./TicketRoute.svelte", () => import("./TicketRoute.svelte"));
    if (managerId) return cachedImport("../components/ManagerWorkspace.svelte", () => import("../components/ManagerWorkspace.svelte"));
    return null;
  });
  // A link of the shape #/workspace/<id> is read as a Ticket, and a manager id of
  // that shape used to open the Ticket page saying "ticket not found". The publication
  // knows which ids are managers, so the address is corrected here, where that is
  // known. replace() rather than assignment: the broken address was never a place the
  // reader chose to be, so it does not earn an entry in their history.
  let managerIds = $derived(
    new Set([
      ...(workspace?.managers ?? []).map((item) => item.id),
      ...(workspace?.settledManagers ?? []).map((item) => item.id)
    ])
  );
  $effect(() => {
    const corrected = correctedWorkspaceAddress(address, (id) => managerIds.has(id));
    if (corrected !== null) window.location.replace(corrected);
  });
  // The seams' colour (lib/stage/seams.ts): the place's project, the Chief's own, or Review's.
  const projectsForSeams = createQuery(() => queries.projects());
  const managerProjectId = (id: string | null | undefined) => id ? workspace?.rawManagersById.get(id)?.value.project_id ?? null : null;
  const seamColourOfProject = (projectId: string | null) => projectSeamColour(projectId, projectsForSeams.data?.projects);
  const seamTicket = $derived.by(() => {
    const raw = opening.markedTicketId ? workspace?.rawTicketsById.get(opening.markedTicketId)?.value : undefined;
    // Not loaded yet: a Ticket opened from a Manager's page belongs to that Manager.
    if (!raw) return opening.openManagerId ? { owner: opening.openManagerId, projectId: managerProjectId(opening.openManagerId) } : null;
    const managerId = "manager_id" in raw ? raw.manager_id : null;
    const owner = managerId ?? ("manager_kind" in raw && raw.manager_kind === "chief" ? "chief" : null);
    // A settled Manager's record carries no project, so its Ticket's own project stands in.
    const projectId = (managerId ? managerProjectId(managerId) : null) ?? ("project_id" in raw ? raw.project_id : null);
    return { owner, projectId };
  });
  const seamPlace = $derived.by<SeamPlace | null>(() => {
    if (onReview) return { key: "review", colour: SEAM_REVIEW };
    if (externalPane) return null;
    if (opening.markedTicketId) return { key: `ticket:${opening.markedTicketId}`, colour: seamColourOfProject(seamTicket?.projectId ?? null) };
    if (managerId) return { key: `manager:${managerId}`, colour: seamColourOfProject(managerProjectId(managerId)) };
    if (opening.chiefMarked) return { key: "chief", colour: SEAM_CHIEF };
    return null;
  });
  const seamPlaceOwner = $derived(externalPane ? null : opening.markedTicketId ? seamTicket?.owner ?? null : managerId ?? (opening.chiefMarked ? "chief" : null));
  function seamCardColour(card: HTMLElement): { owner: string; colour: string } | null {
    if (card.classList.contains("chief")) return { owner: "chief", colour: SEAM_CHIEF };
    const id = card.dataset.manager;
    const colour = id ? seamColourOfProject(managerProjectId(id)) : null;
    return id && colour ? { owner: id, colour } : null;
  }
  const selectedItemWorkspace = createQuery(() => ({ ...queries.managerWorkspaceContent(managerId ?? ""), enabled: managerId !== null }));
  let allCards = $derived(workspace?.tickets ?? []);
  let railWindows=$state<Record<string,{anchor:string;direction:'before'|'after'}>>({});
  function railPage(key:string,anchor:string,direction:'before'|'after'){railWindows={...railWindows,[key]:{anchor,direction}};}
  let parentWindow=$derived(navigationWindow(workspace,'rail_parents'));
  let settledWindow=$derived(navigationWindow(workspace,'settled'));
  let desiredRail = $derived.by(()=>{
    if(!workspace?.globalCounts)return buildWorkspaceRail(allCards,[...(workspace?.managers ?? []),...(workspace?.settledManagers ?? [])]);
    const parents=new Set([...(parentWindow?.members ?? []),...(settledWindow?.members ?? [])].map(key=>key.id));
    const childIds=new Set(workspace.viewWindows.filter(window=>window.request.section==='rail_tickets').flatMap(window=>window.members.map(key=>key.id)));
    const cards=allCards.filter(card=>childIds.has(card.id));
    const projected=buildWorkspaceRail(cards,[...workspace.managers,...workspace.settledManagers].filter(item=>parents.has(item.id)).map(item=>({...item,tickets:item.tickets.filter(ticket=>childIds.has(ticket.id))})));
    // The scoped window owns order, including the server identity tie-break.
    const settledById=new Map(projected.settledItems.map(item=>[item.id,item]));
    return {...projected,settledItems:(settledWindow?.members ?? []).flatMap(key=>{
      const item=settledById.get(key.id);return item ? [item] : [];
    })};
  });
  let presentation = $state<WorkspaceRailPresentation>({rail:buildWorkspaceRail([]), settledOpen:false});
  const scrollCoordinator = createScrollWindowCoordinator();
  function renderedRailWindow(section:ViewWindowRequest['section'],owner:ViewWindowRequest['owner']=null) {
    return presentation.scrollPublication?.windows.find(window=>window.request.section===section
      && window.request.owner?.kind===owner?.kind && window.request.owner?.id===owner?.id
      && window.request.child_filter==='all' && window.request.group==='all');
  }
  let rail = $derived(presentation.rail);
  let settledOpen = $derived(presentation.settledOpen);
  // Settled opens in the bottom card. Its list is asked for only while it is open.
  let drawer = $state<StageDrawer | null>(null);
  let requestedSettledOpen = $derived(drawer === "settled");
  $effect(()=>{
    const windows:ViewWindowRequest[]=[viewWindow('rail_parents',null,{limit:60,...railWindows.parents}),viewWindow('rail_tickets',{kind:'chief',id:'chief'},{...railWindows.chief})];
    for(const key of parentWindow?.members ?? [])windows.push(viewWindow('rail_tickets',{kind:'manager',id:key.id},{limit:60,...railWindows[key.id]}));
    if(requestedSettledOpen)windows.push(viewWindow('settled',null,{limit:60,...railWindows.settled}));
    navigation.owner.setDemand('workspace-rail',{windows});
  });
  onDestroy(()=>navigation.owner.setDemand('workspace-rail',undefined));
  let itemPane = $derived(opening.markedManagerId !== null);
  let railElement = $state<HTMLElement | null>(null);
  const motion = createRailMotionController(() => railElement, () => presentation, (next) => presentation = next,
    () => scrollCoordinator.flush(), () => scrollCoordinator.captureBeforePublication());
  $effect(() => {
    const next = {rail:desiredRail, settledOpen:requestedSettledOpen,
      scrollPublication:{publicationId:displayedPublication?.publicationId ?? null,windows:workspace?.viewWindows ?? []}};
    untrack(() => motion.update(next));
  });
  function freezeRows(event: PointerEvent, leaving: boolean): void {
    if (event.pointerType === "touch") return;
    const target = (leaving ? event.relatedTarget : event.target) as HTMLElement | null;
    motion.freeze(Boolean(target?.closest?.(".worker-row")));
  }
  let shellElement = $state<HTMLDivElement | null>(null);
  let railWidth = $state<number | null>(null);
  let measuredRailWidth = $state(272);
  let resizing = $state(false);
  // The sidebar hides from the top card's button (⌃⌘S), and an open artifact covers the whole
  // window, sidebar included. The grid track animates only while it hides or shows, so a
  // resize from the grip stays immediate. An artifact's own coming and going never slides it:
  // the file fades over the whole window, and the sidebar steps aside behind it at once.
  const railHidden = $derived(stageSidebar.hidden);
  let railMoving = $state(false);
  let railHiddenBefore: boolean | null = null;
  $effect(() => {
    const hidden = railHidden;
    untrack(() => {
      // Only a wide layout moves the grid track; a phone has no transition to end the move.
      if (railHiddenBefore !== null && hidden !== railHiddenBefore && matchMedia("(min-width: 721px)").matches
        && !matchMedia("(prefers-reduced-motion: reduce)").matches && !layoutChangesJump()) railMoving = true;
      railHiddenBefore = hidden;
    });
  });
  function railMoved(event: TransitionEvent): void {
    if (event.target === shellElement && event.propertyName === "grid-template-columns") railMoving = false;
  }
  let busyItem = $state<string | null>(null);
  let settleError = $state("");
  let hoverVisible = $state(false);
  let hoverElement = $state<HTMLDivElement | null>(null);

  let hoverInstant = $state(false);
  let hoverTarget = $state<HTMLElement | null>(null);
  let hoverFocusTarget = $state<HTMLElement | null>(null);
  let hoverTitle = $state("");
  let hoverKicker = $state("");
  let hoverWorkerId = $state<string | null>(null);
  let hoverItemId = $state<string | null>(null);
  let hoverChief = $state(false);
  let restoringFocus = false;
  let rawHoverWorker = $derived.by(() => {
    const ticket = allCards.find((card) => card.id === hoverWorkerId)
      ?? [...desiredRail.items,...desiredRail.settledItems].flatMap(item => item.tickets).find(ticket => ticket.id === hoverWorkerId);
    if (!ticket) return null;
    return ticket;
  });
  const hoverBody=selectedRecap(()=>rawHoverWorker?.recap_reference ?? hoveredItem?.recap_reference,()=>hoverVisible);
  let hoverWorker=$derived(rawHoverWorker && hoverBody.body!==undefined?{...rawHoverWorker,recap:hoverBody.body}:rawHoverWorker);
  let hoveredItem = $derived.by(()=>{
    // Only a full consumer can supply a manager popover, including unread owners.
    const full=hoverItemId ? workspace?.managersById.get(hoverItemId) : undefined;
    if(!full)return undefined;
    const projected=buildWorkspaceRail([], [full]);
    return [...projected.items,...projected.settledItems][0];
  });
  let hoverHeadline=$derived(hoverWorkerId?null:hoverChief?holderHeadline('chief','chief'):hoverItemId?holderHeadline('manager',hoverItemId):null);
  let hoverRecap = $derived(hoverChief ? workspaceListRecap(chiefSettings.data?.recap)
    : workspaceListRecap(hoverBody.body ?? hoveredItem?.recap));
  let hoverSignal = $derived(hoverChief ? workspace?.chief?.conversation_signal : hoveredItem?.conversationSignal);
  let hoverConversationId = $derived(hoverChief ? workspace?.chief?.conversation_id : hoveredItem?.conversationId);
  // Every agent the panel can show keeps a recap, so every one of them can be asked.
  let hoverRecapTarget = $derived<{ kind: "ticket" | "manager" | "chief"; id: string } | null>(
    hoverWorker ? { kind: "ticket", id: hoverWorker.id }
      : hoverChief ? { kind: "chief", id: "chief" }
      : hoveredItem ? { kind: "manager", id: hoveredItem.id } : null);
  let currentHoverTitle = $derived(hoverWorker?.title ?? (hoverChief ? workspace?.chief?.label : hoveredItem?.title) ?? hoverTitle);
  let currentHoverKicker = $derived.by(() => {
    if (!hoverWorker) return hoverKicker;
    const parent = [...desiredRail.items, ...desiredRail.settledItems]
      .find((item) => item.tickets.some((ticket) => ticket.id === hoverWorker.id));
    if (parent) return parent.title;
    const card = allCards.find((ticket) => ticket.id === hoverWorker.id);
    return card && (card.manager?.kind === "chief" || (!card.manager && !card.manager_id))
      ? workspace?.chief?.label ?? "Chief of Staff" : "Worker";
  });
  type HoverIntent = { target: HTMLElement; focusTarget?: HTMLElement; title: string; kicker: string; worker?: WorkItemTicketFacts; itemId?: string; chief?: boolean };
  const hover = createRailHoverController<HoverIntent>((value, instant) => {
    if (!value.target.isConnected) return;
    hoverFocusTarget = value.focusTarget ?? null;
    hoverTarget = value.target; hoverTitle = value.title; hoverKicker = value.kicker;
    hoverWorkerId = value.worker?.id ?? null; hoverItemId = value.itemId ?? null; hoverChief = value.chief ?? false;
    hoverInstant = instant; hoverVisible = true;
    if (instant) requestAnimationFrame(() => requestAnimationFrame(() => hoverInstant = false));
  }, () => {
    hoverVisible = false;
  });
  function enterHover(value: HoverIntent, immediate = false): void {
    if (restoringFocus) return;
    hover.enter(value, immediate);
  }
  function dismissHover(): void {
    hover.dispose(); hoverVisible = false;
  }
  onMount(() => {
    railWidth = readRailWidth(preferenceStorage());
    const outside = (event: PointerEvent) => {
      // A touch hold keeps every row preview after the finger lifts, so a press outside
      // the preview and its row is what dismisses it.
      if (hoverVisible && !hoverElement?.contains(event.target as Node) && !hoverTarget?.contains(event.target as Node)) dismissHover();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !hoverVisible || event.defaultPrevented) return;
      event.preventDefault();
      const anchor = hoverFocusTarget ?? (hoverTarget?.matches(".identity")
        ? hoverTarget.querySelector<HTMLElement>(".item-head") : hoverTarget);
      dismissHover(); restoringFocus = true;
      if (anchor?.isConnected && !anchor.contains(document.activeElement)) anchor.focus({preventScroll:true});
      restoringFocus = false;
    };
    window.addEventListener('pointerdown',outside); window.addEventListener('keydown',key);
    const stopUserScroll = listenForUserScroll(window, event => {
      const target = event.target as Node | null;
      // A key on the previewed row itself moves focus, which opens the next preview.
      if (hoverElement?.contains(target) || (event.type === 'keydown' && hoverTarget?.contains(target))) return;
      hover.leave();
    });
    return () => {
      stopUserScroll();
      window.removeEventListener('pointerdown',outside); window.removeEventListener('keydown',key);
      hover.dispose(); motion.dispose(); scrollCoordinator.dispose();
    };
  });
  $effect(() => {
    if (!railElement) return;
    const observedRail = railElement;
    const measure = () => measuredRailWidth = observedRail.getBoundingClientRect().width;
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(observedRail);
    return () => observer.disconnect();
  });
  function preferenceStorage(): Storage | null {
    try { return window.localStorage; } catch { return null; }
  }
  function setWidth(value: number | null): void {
    railWidth = value === null ? null : clampRailWidth(value);
    saveRailWidth(preferenceStorage(), railWidth);
  }
  function resizePointer(event: PointerEvent): void {
    event.preventDefault();
    const grip = event.currentTarget as HTMLElement;
    grip.setPointerCapture(event.pointerId); resizing = true;
  }
  function resizeMove(event: PointerEvent): void {
    if (resizing && shellElement) setWidth(event.clientX - shellElement.getBoundingClientRect().left);
  }
  function resizeKey(event: KeyboardEvent): void {
    // The width asked for, not the column's, which may still be easing toward it.
    const currentWidth = railWidth ?? railElement?.getBoundingClientRect().width ?? measuredRailWidth;
    const next = railWidthForKey(currentWidth, event.key, event.shiftKey);
    if (next !== null) { event.preventDefault(); setWidth(next); }
    if (event.key === "Home") { event.preventDefault(); setWidth(null); }
  }
  function openFileOnTicket(file: ManagedFileTarget | null): void {
    window.location.hash = workspaceAddress(address.selection, address.view, file, address.selectedConversationId);
  }
  function selectCard(id: string, insideItemId: string | null): void {
    window.location.hash = workspaceAddress(insideItemId ? { kind: "ticket", id, openedFromManagerId: insideItemId } : { kind: "ticket", id }, opening.view);
  }
  function selectItem(id: string): void { window.location.hash = workspaceAddress({ kind: "manager", id }); }
  function hoverItem(target: HTMLElement, item: WorkspaceRailItem, immediate = false, focusTarget?: HTMLElement): void {
    if(item.settled)return;
    enterHover({ target, focusTarget, title:item.title, kicker:item.project ?? "Manager", itemId:item.id }, immediate);
  }
  function hoverWorkerRow(target: HTMLElement, worker: WorkItemTicketFacts, immediate = false): void {
    enterHover({ target, title:worker.title, kicker:"Worker", worker }, immediate);
  }

  async function settle(item: WorkspaceRailItem, settled: boolean): Promise<void> {
    busyItem = item.id; settleError = ""; dismissHover();
    try {
      await mutateJson(`/api/managers/${encodeURIComponent(item.id)}/settled`, {method:"PATCH",body:{settled}});
    }
    catch (error) { settleError = error instanceof Error ? error.message : "The manager could not be updated."; }
    finally { busyItem = null; }
  }
</script>

<section class="board-screen" data-screen="workspace">
    <div class="board-workspace-wrap">
      <div bind:this={shellElement} class="board-workspace-shell approved-rail-shell" class:resizing class:board-workspace-shell--destination={Boolean(externalPane)} class:board-workspace-shell--chief={opening.chiefMarked && !managerId} class:board-workspace-shell--item={itemPane} class:board-workspace-shell--ticket={Boolean(opening.markedTicketId)} class:board-workspace-shell--rail-hidden={railHidden} class:board-workspace-shell--rail-moving={railMoving} ontransitionend={railMoved} ontransitioncancel={railMoved} style:--rail-width={railWidth === null ? RAIL_DEFAULT_WIDTH : `${railWidth}px`}>
        {#if wideLayout.current}<StageSeams place={seamPlace} placeOwner={seamPlaceOwner} rail={railElement} cardColour={seamCardColour} />{/if}
        <StageTopCard {reviewCount} {unreachable} />
        <section use:workspaceRailWash bind:this={railElement} class="board-workspace-left approved-rail workspace-rail" aria-label="Workspace">
          <div class="rail-work">
          <ResourceState shape="block" layout="fill" loading={!workspace} hasData={Boolean(workspace)} loadingText="Loading workspace...">
          <div class="rail-work">
            <div role="presentation" class="active-work-scroll" onpointerover={(event) => freezeRows(event,false)} onpointerout={(event) => freezeRows(event,true)} data-active-work-scroll use:navigationScrollWindow={{window:renderedRailWindow('rail_parents'),pageRestoration:{coordinator:scrollCoordinator,priority:'parent',publicationId:presentation.scrollPublication?.publicationId ?? null,members:rail.items.map(item=>item.id)},activate:()=>navigation?.owner.prioritizeWindow(parentWindow?.request),selector:'.manager-card:not(.chief)',key:node=>node.dataset.manager ?? '',move:(anchor,direction)=>railPage('parents',anchor,direction)}}>
            <WorkspaceRailCard onHeadlineNavigate={dismissHover} {scrollCoordinator} scrollPublicationId={presentation.scrollPublication?.publicationId ?? null} navigationWindow={renderedRailWindow('rail_tickets',{kind:'chief',id:'chief'})} onWindow={(anchor,direction)=>railPage('chief',anchor,direction)} id="chief" headline={holderHeadline('chief','chief')} title={workspace?.chief?.label ?? "Chief of Staff"} chief signal={workspace?.chief?.conversation_signal} conversationId={workspace?.chief?.conversation_id} selected={opening.chiefMarked} selectedTicketId={opening.markedTicketId} groups={rail.chiefGroups} onSelect={() => window.location.hash = workspaceAddress({kind:"chief"}, opening.view)} onTicket={(id) => selectCard(id,null)} onSettle={() => undefined} onHover={(target, immediate, focusTarget) => enterHover({target,focusTarget,title:workspace?.chief?.label ?? "Chief of Staff",kicker:"Chief of Staff",chief:true}, immediate)} onWorkerHover={hoverWorkerRow} onLeave={() => hover.leave()} ></WorkspaceRailCard>
            {#each rail.items as item (item.id)}
              <WorkspaceRailCard onHeadlineNavigate={dismissHover} {scrollCoordinator} scrollPublicationId={presentation.scrollPublication?.publicationId ?? null} navigationWindow={renderedRailWindow('rail_tickets',{kind:'manager',id:item.id})} onWindow={(anchor,direction)=>railPage(item.id,anchor,direction)} id={item.id} headline={holderHeadline('manager',item.id)} title={item.title} project={item.project} signal={item.conversationSignal} conversationId={item.conversationId} selected={opening.markedManagerId === item.id} selectedTicketId={opening.markedTicketId} groups={item.groups} busy={busyItem === item.id} onSelect={() => selectItem(item.id)} onTicket={(id) => selectCard(id,item.id)} onSettle={() => void settle(item,true)} onHover={(target, immediate, focusTarget) => hoverItem(target,item,immediate,focusTarget)} onWorkerHover={hoverWorkerRow} onLeave={() => hover.leave()} ></WorkspaceRailCard>
            {/each}
            {#if settleError}<p role="alert">{settleError}</p>{/if}
            </div>
          </div>
          </ResourceState>
          <!-- Outside the loading region, so the one card never remounts and shows while the workspace cannot load. -->
          {#if railStatus}<div class="rail-status">{@render railStatus()}</div>{/if}
          </div>
          <StageBottomCard {place} {reviewCount} {onReview} {selectReview} {settingsSection} settledCount={workspace ? workspace.globalCounts?.settled ?? rail.settledItems.length : null} bind:drawer>
            {#snippet settled()}
              <div class="settled" data-rail-motion="settled-section">
                {#if rail.settledItems.length}
                  <div class="settled-body" data-settled-scroll use:navigationScrollWindow={{window:renderedRailWindow('settled'),pageRestoration:{coordinator:scrollCoordinator,priority:'parent',publicationId:presentation.scrollPublication?.publicationId ?? null,members:rail.settledItems.map(item=>item.id)},activate:()=>navigation?.owner.prioritizeWindow(settledWindow?.request),selector:'[data-settled-item]',key:node=>node.dataset.settledItem ?? '',move:(anchor,direction)=>railPage('settled',anchor,direction)}}>
                  {#each rail.settledItems as item (item.id)}
                    <div class="settled-item" data-settled-item={item.id} data-rail-motion={`settled:${item.id}`}>
                    <!-- The whole row is the washed area, so a press anywhere on it opens the item. Reopen keeps its own press. -->
                    <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
                    <div class="settled-row" onclick={(event) => { if (!(event.target as HTMLElement).closest('button')) selectItem(item.id); }}>
                      <button class="settled-title" type="button" aria-current={opening.markedManagerId === item.id ? "page" : undefined} aria-label={`Open ${item.title}`} onclick={() => selectItem(item.id)}><span>{item.title}</span><ConversationSignalMark signal={item.conversationSignal} conversationId={item.conversationId} /></button>
                      <button class="reopen" type="button" disabled={busyItem === item.id} aria-label={`Reopen ${item.title}`} onclick={() => void settle(item,false)}>Reopen</button>
                    </div>
                    </div>
                  {/each}
                  </div>
                {:else if settledOpen && settledWindow}
                  <p class="settled-none">Nothing is settled.</p>
                {/if}
              </div>
            {/snippet}
          </StageBottomCard>
        </section>
        <!-- A focusable separator implements the WAI-ARIA window splitter keyboard pattern. -->
        <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
        <div tabindex="0" class="rail-grip" role="separator" aria-label="Resize workspace panel" aria-orientation="vertical" aria-valuemin={RAIL_MIN_WIDTH} aria-valuemax={RAIL_MAX_WIDTH} aria-valuenow={Math.round(measuredRailWidth)} onpointerdown={resizePointer} onpointermove={resizeMove} onpointerup={() => resizing = false} onpointercancel={() => resizing = false} onlostpointercapture={() => resizing = false} onkeydown={resizeKey} ondblclick={() => setWidth(null)}></div>
        <section
          class:board-workspace-right--destination={Boolean(externalPane)}
          class:board-workspace-right--ticket={Boolean(opening.markedTicketId)}
          class:board-workspace-right--chief={opening.chiefMarked && !managerId}
          class:board-workspace-right--item={itemPane}
          class="board-workspace-right"
          aria-label={opening.chiefMarked && !managerId ? "Chief of Staff conversation" : itemPane ? "Manager workspace" : "Workspace inspector"}
        >
          {#if externalPane}
            {@render externalPane()}
          {:else if opening.chiefMarked && !managerId}
            <ChiefConversation requestedConversationId={address.selectedConversationId ?? null} openedFile={address.openFile} onOpenFile={openFileOnTicket} />
          {:else if selectedPaneModule}
          <LazyRegion promise={selectedPaneModule} shape="document" layout="fill">
          {#if opening.markedTicketId}
            {#key opening.markedTicketId}
              {#await import("./TicketRoute.svelte") then view}
<view.default
                id={opening.markedTicketId}
                requestedConversationId={address.selectedConversationId ?? null}
                openFile={address.openFile}
                onOpenFile={openFileOnTicket}
              />
{:catch error}
<ErrorLine {error} />
{/await}
            {/key}
          {:else if itemPane && managerId}
            {#key managerId}
              {#await import("../components/ManagerWorkspace.svelte") then view}
<view.default
                itemId={managerId}
                requestedConversationId={address.selectedConversationId ?? null}
                workspaceResource={{
                  data: selectedItemWorkspace.data,
                  error: selectedItemWorkspace.error,
                  isLoading: selectedItemWorkspace.isLoading
                }}
              />
{:catch error}
<ErrorLine {error} />
{/await}
            {/key}
          {/if}
          </LazyRegion>
          {:else}
            <div class="board-workspace-empty-inspector">
              <Horizon />
              <h1>Workspace</h1>
              <p>Choose a Manager or Ticket from the sidebar.</p>
              <div class="workspace-start">
                {#if reviewCount > 0}
                  <a class="button button--primary" href="#/review" onclick={selectReview}>Review {reviewCount} {reviewCount === 1 ? "item" : "items"}</a>
                {/if}
                <a class="button button--secondary" href={workspaceAddress({kind:"chief"})}>Open Chief</a>
              </div>
            </div>
          {/if}
          {#if wideLayout.current}<StageTopLine />{/if}
        </section>
      </div>
    </div>
</section>

<WorkspaceRailHover headline={hoverHeadline} bind:element={hoverElement} visible={hoverVisible} instant={hoverInstant} target={hoverTarget} title={currentHoverTitle} kicker={currentHoverKicker} signal={hoverSignal} conversationId={hoverConversationId} worker={hoverWorker} recap={hoverRecap} recapUpdatedAt={hoverChief ? chiefSettings.data?.recap_updated_at : hoveredItem?.recap_updated_at} rail={railElement} recapTarget={hoverRecapTarget} onKeepOpen={() => hover.keepOpen()} onLeave={() => hover.leave()} />
<style>
  .board-workspace-empty-inspector { flex-direction:column; padding:var(--space-5); text-align:center; overflow:auto; }
  .board-workspace-empty-inspector h1 { font:600 var(--type-page-title)/1.2 var(--font-display); letter-spacing:var(--tracking-page-title); color:var(--tone-strong); margin:var(--space-4) 0 0; }
  .board-workspace-empty-inspector p { margin:var(--space-2) 0 var(--space-5); font-size:var(--type-body); }
  .workspace-start { display:flex; flex-wrap:wrap; justify-content:center; gap:var(--space-2); }
  .workspace-start a { height:var(--button-main-height); padding-inline:var(--space-4); }
  @media(max-height:500px) { .board-workspace-empty-inspector :global(svg) { display:none; } }

  .approved-rail-shell { position:relative; isolation:isolate; grid-template-columns:var(--rail-width) minmax(0,1fr); }
  /* Keep the rail's isolated wash layers above pane content without moving native controls out of DOM order. */
  .workspace-rail { position:relative; z-index:1; }
  .board-workspace-right { position:relative; z-index:0; }
  /* The Stage (lib/stage/frame.svelte.ts): a ground darker than the page, and on it the
     sidebar's top card, the list between the cards, the bottom card, and the page, one inset
     panel with rounded corners. Each stands --stage-gap from the window's edges and from the
     next. The list's Managers are bubbles in the cards' colour. */
  @media(min-width:721px) {
    .approved-rail-shell { background:var(--stage-ground); }
    .board-workspace-right { margin:var(--stage-gap) var(--stage-gap) var(--stage-gap) 0; border-radius:var(--stage-radius); background:var(--surface-1); box-shadow:0 0 0 1px var(--border-color); overflow:clip; }
    .board-workspace-shell--rail-hidden .board-workspace-right { margin-left:var(--stage-gap); }
    .board-workspace-shell--rail-moving .board-workspace-right { transition:margin-left var(--motion-slow) var(--motion-ease); }
  }
  .approved-rail { display:flex; flex-direction:column; height:100%; min-height:0; overflow:hidden; scrollbar-gutter:auto; font-size:var(--type-sm); line-height:normal; padding:0; border-right:0; background:var(--rail-column); }
  @media(min-width:721px) {
    /* The list starts under the top card and ends at the bottom card. */
    .approved-rail { background:transparent; padding-top:calc(var(--stage-gap) + var(--stage-card-height)); }
  }
  .rail-work { position:relative; display:flex; flex-direction:column; flex:1; min-height:0; }
  /* The rail's lists scroll themselves. The wrapper clips their bleed, scrollbar
     included, without becoming a scroller that a hover could slide sideways. */
  .rail-work > :global(.skeleton-region--fill > .skeleton-content) { overflow:clip; }
  /* The list: one 8px rhythm with the cards around it. Every bubble stands 8px from the
     column's sides, from the next bubble, and at rest from the top and bottom cards. It shows
     no scroll bar. Each end dissolves into its card (a mask, so the list itself fades to the
     ground), --rail-edge-fade deep, and only while more of the list is out of sight past that
     end: a scroll timeline sets each depth, so an end's fade grows over its first 24px of
     travel and a list that fits shows none. A browser without scroll timelines shows no fade. */
  .active-work-scroll { flex:1; min-height:0; overflow-x:hidden; overflow-y:auto; scrollbar-width:none; padding:var(--rail-bubble-gap); scroll-padding-block:var(--rail-edge-fade);
    -webkit-mask-image:linear-gradient(to bottom, transparent, #000 var(--rail-fade-top), #000 calc(100% - var(--rail-fade-bottom)), transparent);
    mask-image:linear-gradient(to bottom, transparent, #000 var(--rail-fade-top), #000 calc(100% - var(--rail-fade-bottom)), transparent);
    animation:rail-fade-top linear both, rail-fade-bottom linear both;
    animation-timeline:scroll(self), scroll(self);
    animation-range:0 var(--rail-edge-fade), calc(100% - var(--rail-edge-fade)) 100%; }
  .active-work-scroll::-webkit-scrollbar { display:none; }
  @property --rail-fade-top { syntax:"<length>"; inherits:false; initial-value:0px; }
  @property --rail-fade-bottom { syntax:"<length>"; inherits:false; initial-value:0px; }
  @keyframes rail-fade-top { from { --rail-fade-top:0px; } to { --rail-fade-top:var(--rail-edge-fade); } }
  @keyframes rail-fade-bottom { from { --rail-fade-bottom:var(--rail-edge-fade); } to { --rail-fade-bottom:0px; } }

  /* Settled, in the bottom card: its list scrolls once it is half the window tall. */
  .settled { position:relative; display:flex; flex-direction:column; min-height:0; margin:0; border:0; padding:0; }
  .settled-body { max-height:50dvh; min-height:0; overflow-x:hidden; overflow-y:auto; scrollbar-width:none; }
  .settled-body::-webkit-scrollbar { display:none; }
  .settled-none { margin:0; padding:2px 9px var(--space-2); font-size:var(--type-small); color:var(--tone-tertiary); }
  /* The grip straddles the rail's edge above both panes. It keeps a compositing layer of its own:
     without one Chromium squashes it with the page under it and, after some page changes, kept
     showing stale fragments of the old page in the 5px of it over the page for seconds. It
     starts under the top card. */
  .rail-grip { position:absolute; top:var(--window-top-row); bottom:0; left:var(--rail-width); width:9px; z-index:20; transform:translateX(-4px); will-change:transform; cursor:col-resize; background:transparent; border:0; padding:0; touch-action:none; }
  .rail-grip::after { content:""; position:absolute; top:50%; left:50%; width:var(--space-1); height:var(--space-6); transform:translate(-50%,-50%) scaleY(var(--rail-grip-rest-scale)); border-radius:var(--radius-pill); background:var(--border-color); opacity:0; pointer-events:none; transition:opacity var(--motion-base) var(--motion-ease),background var(--motion-base) var(--motion-ease),transform var(--motion-enter) var(--motion-ease); }
  .rail-grip:hover::after,.rail-grip:focus-visible::after,.resizing .rail-grip::after { opacity:1; transform:translate(-50%,-50%) scaleY(1); }
  .resizing .rail-grip::after { background:var(--text-strong); }
  .resizing { user-select:none; cursor:col-resize; }
  /* The update card, when there is one: the list's own 8px stands above it, its margin below. */
  .rail-status { flex:none; padding:0 var(--rail-edge); }
  .settled-item + .settled-item { margin-top:var(--rail-row-gap); }
  .settled-row { display:flex; align-items:center; gap:var(--space-2); box-sizing:border-box; min-height:var(--rail-row-height); padding:5px 9px; margin:0; border-radius:var(--radius-md); font-size:var(--type-row); line-height:20px; cursor:pointer; }
  .settled-row:hover { color:var(--rail-tone-bright); }
  .settled-title,.reopen { border:0; background:none; font:inherit; cursor:pointer; color:var(--text-faintest); padding:0; }
  .settled-title { flex:1; display:flex; align-items:center; gap:var(--space-2); text-align:left; min-width:0; color:var(--rail-tone-rest); }
  .settled-title > span { flex:1; min-width:0; overflow-wrap:anywhere; }
  .reopen { opacity:0; margin-left:auto; color:var(--rail-tone-label); font-size:var(--type-small); }
  .settled-row:hover .reopen,.settled-row:focus-within .reopen { opacity:1; }
  button:focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:2px; }
  /* The whole sidebar moves as its top card does, on the same curve. Resized, the column eases
     to its new width and everything in it lays out against that moving edge, while the page
     follows the grip at once. Hidden, nothing slides away: each card narrows into the sidebar
     button and its fill fades, as the top card's does, while what it holds fades out (the
     cards' own rules, WorkspaceRailCard and StageBottomCard). The rail keeps its width, so no
     card re-wraps while it closes. An open artifact covers the whole window, and the sidebar
     steps aside behind it at once. */
  @media(min-width:721px) {
    .workspace-rail { width:var(--rail-width); transition:width var(--motion-slow) var(--motion-ease); }
    .board-workspace-shell--rail-hidden { grid-template-columns:0px minmax(0,1fr); }
    .board-workspace-shell--rail-moving { transition:grid-template-columns var(--motion-slow) var(--motion-ease); }
    .board-workspace-shell--rail-hidden .workspace-rail { visibility:hidden; pointer-events:none; transition:width var(--motion-slow) var(--motion-ease), visibility 0s linear var(--motion-slow); }
    .board-workspace-shell--rail-hidden .rail-grip { display:none; }
    .rail-status { transition:opacity var(--motion-base) var(--motion-ease) var(--motion-fast); }
    .board-workspace-shell--rail-hidden .rail-status { opacity:0; transition:opacity var(--motion-fast) var(--motion-ease); }
  }
  :global(:root[data-artifact-viewer-swap]) .workspace-rail,
  :global(:root[data-artifact-viewer-swap]) .workspace-rail :global(:is(*, *::before, *::after)) { transition:none !important; }
  @media(prefers-reduced-motion:reduce) {
    .rail-grip::after { transition:none; }
    .workspace-rail, .board-workspace-shell--rail-hidden .workspace-rail, .board-workspace-right, .rail-status { transition:none; }
    /* The ends' fades follow the scroll, not time, so they stay (the rail's reduced-motion rule
       stops every other animation in it). */
    .active-work-scroll { animation:rail-fade-top linear both, rail-fade-bottom linear both !important; animation-timeline:scroll(self), scroll(self) !important;
      animation-range:0 var(--rail-edge-fade), calc(100% - var(--rail-edge-fade)) 100% !important; }
  }
  @media(max-width:720px) {
    /* Phone shows the card above the bottom bar instead. */
    .rail-status { display:none; }
    .approved-rail-shell { grid-template-columns:1fr; }
    .rail-grip { display:none; }
    .board-workspace-shell--chief .approved-rail,
    .board-workspace-shell--item .approved-rail,
    .board-workspace-shell--ticket .approved-rail,
    .board-workspace-shell--destination .approved-rail { display:none; }
    .board-workspace-right--destination { display:flex; padding:0; }
  }
</style>
