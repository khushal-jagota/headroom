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
  import { RAIL_MIN_WIDTH, RAIL_MAX_WIDTH, RAIL_DEFAULT_WIDTH, clampRailWidth, readRailWidth, saveRailWidth, railWidthForKey, createRailHoverController, listenForUserScroll, opensInPlace, spaceOpensRow } from "../lib/workspaceRailInteraction";
  import { correctedWorkspaceAddress, whatTheAddressOpens, workspaceAddress, type WorkspaceAddress } from "../lib/workspaceAddress";
  import type { ViewerTarget } from "../lib/filePreview";
  import type { WorkItemTicketFacts } from "../lib/workItemPresentation";
  import ConversationSignalMark from "../components/ConversationSignalMark.svelte";
  import ChiefConversation from "../components/ChiefConversation.svelte";
  import ResourceState from "../components/ResourceState.svelte";
  import LazyRegion from "../components/LazyRegion.svelte";
  import { pageOf, readPage, releasePageAhead, ticketView, managerView } from "../lib/pageReads";
  import WorkspaceRailCard from "../components/WorkspaceRailCard.svelte";
  import RailRowMenu, { type RailRowMenuTarget } from "../components/RailRowMenu.svelte";
  import WorkspaceRailHover from "../components/WorkspaceRailHover.svelte";
  import StageTopLine from "../components/stage/StageTopLine.svelte";
  import StageTopCard from "../components/stage/StageTopCard.svelte";
  import StageBottomCard from "../components/stage/StageBottomCard.svelte";
  import StageSeams from "../components/stage/StageSeams.svelte";
  import { projectSeamColour, SEAM_CHIEF, SEAM_REVIEW, seamColourOf } from "../lib/stage/seams";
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
  // Windows read ahead for a page with a Tickets card go once its card asks for them
  // (ManagerChildren). A Ticket page has no card, so they go once it shows.
  const shownPage = $derived(pageOf(address));
  $effect(() => { if (shownPage.startsWith("ticket:")) releasePageAhead(navigation); });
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
  // One import each (lib/pageReads). A page that opens another Ticket or Manager draws from the
  // module already loaded: a fresh import() waits for the browser before it resolves.
  const selectedPaneModule = $derived.by(() => {
    if (opening.markedTicketId) return ticketView();
    if (managerId) return managerView();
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
  const seamTicketColour = $derived.by(() => {
    const raw = opening.markedTicketId ? workspace?.rawTicketsById.get(opening.markedTicketId)?.value : undefined;
    // Not loaded yet: a Ticket opened from a Manager's page belongs to that Manager. Otherwise the
    // ground waits, so that it never flashes the Chief's yellow.
    if (!raw) return opening.openManagerId ? seamColourOfProject(managerProjectId(opening.openManagerId)) : null;
    // The record's project is the Ticket's Manager's, also once the Manager is settled. Only a
    // Chief Ticket can have none, and that is the Chief's yellow.
    return seamColourOf("project_id" in raw ? raw.project_id : null, projectsForSeams.data?.projects);
  });
  const seamColour = $derived.by<string | null>(() => {
    // Review's base page; a Review card's own colour stands in for it (ReviewRoute).
    if (onReview) return SEAM_REVIEW;
    if (externalPane) return null;
    if (opening.markedTicketId) return seamTicketColour;
    if (managerId) return seamColourOfProject(managerProjectId(managerId));
    if (opening.chiefMarked) return SEAM_CHIEF;
    return null;
  });
  const selectedItemWorkspace = createQuery(() => ({ ...queries.managerWorkspaceContent(managerId ?? ""), enabled: managerId !== null }));
  $effect(() => {
    const current = selectedItemWorkspace.data?.id;
    if (!current || selectedItemWorkspace.data?.previous_manager_id !== managerId) return;
    const selection = address.selection;
    if (selection.kind !== "manager" && selection.kind !== "ticket") return;
    const replacement = selection.kind === "manager"
      ? { ...selection, id: current }
      : { ...selection, openedFromManagerId: current };
    window.location.replace(workspaceAddress(replacement, address.view, address.openFile, address.selectedConversationId));
  });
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
  // Only a sidebar toggle animates the grid track. A resize from the grip stays immediate.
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
  // A sidebar turned around halfway cancels the first move and starts the second at once.
  // The move ends only when no grid track transition still runs.
  function railMoved(event: TransitionEvent): void {
    const shell = event.currentTarget as HTMLElement;
    if (event.target !== shell || event.propertyName !== "grid-template-columns") return;
    railMoving = shell.getAnimations().some((animation) => animation instanceof CSSTransition
      && animation.transitionProperty === "grid-template-columns" && animation.playState === "running");
  }
  // A page draws its body once it has what it reads (lib/pageReads). Start the reads when the
  // pointer or the focus reaches a link to it, so a click usually finds the page whole.
  function readPageAhead(event: Event): void {
    const target = event.target as Element;
    const ticketId = target.closest?.<HTMLElement>("a[data-ticket-id]")?.dataset.ticketId;
    const head = target.closest?.(".item-head");
    const managerId = head?.closest<HTMLElement>("[data-manager]")?.dataset.manager;
    const opening = { view: address.view, openManagerId: ticketId ? null : managerId ?? null, markedManagerId: null,
      markedTicketId: ticketId ?? null, chiefMarked: !ticketId && head?.hasAttribute("data-chief-destination") === true };
    if (opening.markedTicketId || opening.openManagerId || opening.chiefMarked) readPage(opening, navigation);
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
  /** `chosen`: a press on the row chose its page, so the preview goes in the same frame and does
   *  not fade over the page change. */
  function dismissHover(chosen = false): void {
    hover.dispose(); hoverVisible = false;
    if (!chosen) return;
    hoverInstant = true;
    requestAnimationFrame(() => requestAnimationFrame(() => hoverInstant = false));
  }
  onMount(() => {
    railWidth = readRailWidth(preferenceStorage());
    const outside = (event: PointerEvent) => {
      // A touch hold keeps every row preview after the finger lifts, so a press outside
      // the preview and its row is what dismisses it. A mouse press on the row's link chooses
      // its page, so the preview leaves at once and does not stand over the page change.
      const target = event.target as Node;
      const choosing = event.pointerType === "mouse" && hoverTarget?.contains(target) && (target as Element).closest?.("a[href]") !== null;
      if (hoverVisible && !hoverElement?.contains(target) && (!hoverTarget?.contains(target) || choosing)) dismissHover(Boolean(choosing));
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
  function openFileOnTicket(file: ViewerTarget | null): void {
    window.location.hash = workspaceAddress(address.selection, address.view, file, address.selectedConversationId);
  }
  // Each sidebar row is a link to the address its plain click opens.
  const chiefHref = $derived(workspaceAddress({ kind: "chief" }, opening.view));
  function ticketHref(id: string, insideItemId: string | null): string {
    return workspaceAddress(insideItemId ? { kind: "ticket", id, openedFromManagerId: insideItemId } : { kind: "ticket", id }, opening.view);
  }
  function managerHref(id: string): string { return workspaceAddress({ kind: "manager", id }); }
  function selectCard(id: string, insideItemId: string | null): void { window.location.hash = ticketHref(id, insideItemId); }
  function selectItem(id: string): void { window.location.hash = managerHref(id); }

  /* The right-click menu on a row. A long press on a phone keeps opening the row's preview,
   * so a right-click that comes from touch only stops the browser's own link menu. */
  let rowMenu = $state<{ key: number; target: RailRowMenuTarget; at: { x: number; y: number } | null; row: HTMLElement; byKeyboard: boolean } | null>(null);
  let lastPointerType = "";
  function rowMenuTarget(row: HTMLElement): RailRowMenuTarget | null {
    const href = row.getAttribute("href") ?? "";
    const ticketId = row.dataset.ticketId;
    if (ticketId) {
      const facts = [...rail.chiefGroups, ...rail.items.flatMap((item) => item.groups)].flatMap((group) => group.cards).find((card) => card.id === ticketId);
      return { kind: "ticket", id: ticketId, href, terminal: facts?.terminal ?? false, machineId: facts?.machine_id, locale: facts?.locale };
    }
    if (row.dataset.chiefDestination !== undefined) return { kind: "chief", href };
    const managerId = row.closest<HTMLElement>("[data-manager]")?.dataset.manager;
    if (managerId) return { kind: "manager", id: managerId, href, settled: false };
    const settledId = row.closest<HTMLElement>("[data-settled-item]")?.dataset.settledItem;
    return settledId ? { kind: "manager", id: settledId, href, settled: true } : null;
  }
  function openRowMenu(event: MouseEvent): void {
    const node = event.target as Element;
    const row = node.closest<HTMLElement>("a.worker-row, a.item-head, a.settled-title")
      ?? node.closest(".identity, .settled-row")?.querySelector<HTMLElement>("a.item-head, a.settled-title");
    if (!row) return;
    event.preventDefault();
    const pointerType = "pointerType" in event ? (event as PointerEvent).pointerType : lastPointerType;
    if (pointerType === "touch") return;
    const target = rowMenuTarget(row);
    if (!target) return;
    dismissHover();
    // The menu key opens the menu under the focused row; a pointer opens it where it pressed.
    const byKeyboard = pointerType === "";
    const box = row.getBoundingClientRect();
    rowMenu = { key: (rowMenu?.key ?? 0) + 1, target, row, byKeyboard, at: byKeyboard ? { x: box.left, y: box.bottom } : { x: event.clientX, y: event.clientY } };
  }
  // A press anywhere outside the menu ends it, also while a Ticket's menu still waits for
  // its data, so a slow load never opens it late at the old place.
  function pressOutsideRowMenu(event: PointerEvent): void {
    if (rowMenu?.at && !(event.target as Element | null)?.closest?.("[data-row-menu]")) rowMenu.at = null;
  }
  function closeRowMenu(returnFocus: boolean): void {
    if (!rowMenu) return;
    rowMenu.at = null;
    if (returnFocus && rowMenu.byKeyboard) rowMenu.row.focus();
  }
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

<svelte:window onpointerdowncapture={pressOutsideRowMenu} />
<!-- The pointer and focus listeners only start reads ahead. The links keep their own behaviour. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<section class="board-screen" data-screen="workspace" onpointerover={readPageAhead} onfocusin={readPageAhead}>
    <div class="board-workspace-wrap">
      <div bind:this={shellElement} class="board-workspace-shell approved-rail-shell" class:resizing class:board-workspace-shell--destination={Boolean(externalPane)} class:board-workspace-shell--chief={opening.chiefMarked && !managerId} class:board-workspace-shell--item={itemPane} class:board-workspace-shell--ticket={Boolean(opening.markedTicketId)} class:board-workspace-shell--rail-hidden={railHidden} class:board-workspace-shell--rail-moving={railMoving} ontransitionend={railMoved} ontransitioncancel={railMoved} style:--rail-width={railWidth === null ? RAIL_DEFAULT_WIDTH : `${railWidth}px`}>
        {#if wideLayout.current}<StageSeams colour={seamColour} />{/if}
        <StageTopCard {reviewCount} {unreachable} />
        <section use:workspaceRailWash bind:this={railElement} class="board-workspace-left approved-rail workspace-rail" aria-label="Workspace" oncontextmenu={openRowMenu} onpointerdowncapture={(event) => { lastPointerType = event.pointerType; }}>
          <div class="rail-work">
          <ResourceState shape="block" layout="fill" loading={!workspace} hasData={Boolean(workspace)} loadingText="Loading workspace...">
          <div class="rail-work">
            <div role="presentation" class="active-work-scroll" onpointerover={(event) => freezeRows(event,false)} onpointerout={(event) => freezeRows(event,true)} data-active-work-scroll use:navigationScrollWindow={{window:renderedRailWindow('rail_parents'),pageRestoration:{coordinator:scrollCoordinator,priority:'parent',publicationId:presentation.scrollPublication?.publicationId ?? null,members:rail.items.map(item=>item.id)},activate:()=>navigation?.owner.prioritizeWindow(parentWindow?.request),selector:'.manager-card:not(.chief)',key:node=>node.dataset.manager ?? '',move:(anchor,direction)=>railPage('parents',anchor,direction)}}>
            <WorkspaceRailCard {scrollCoordinator} scrollPublicationId={presentation.scrollPublication?.publicationId ?? null} navigationWindow={renderedRailWindow('rail_tickets',{kind:'chief',id:'chief'})} onWindow={(anchor,direction)=>railPage('chief',anchor,direction)} id="chief" href={chiefHref} ticketHref={(id) => ticketHref(id,null)} projectColour={SEAM_CHIEF} title={workspace?.chief?.label ?? "Chief of Staff"} chief signal={workspace?.chief?.conversation_signal} conversationId={workspace?.chief?.conversation_id} selected={opening.chiefMarked} selectedTicketId={opening.markedTicketId} groups={rail.chiefGroups} onSelect={() => window.location.hash = chiefHref} onTicket={(id) => selectCard(id,null)} onHover={(target, immediate, focusTarget) => enterHover({target,focusTarget,title:workspace?.chief?.label ?? "Chief of Staff",kicker:"Chief of Staff",chief:true}, immediate)} onWorkerHover={hoverWorkerRow} onLeave={() => hover.leave()} ></WorkspaceRailCard>
            {#each rail.items as item (item.id)}
              <WorkspaceRailCard {scrollCoordinator} scrollPublicationId={presentation.scrollPublication?.publicationId ?? null} navigationWindow={renderedRailWindow('rail_tickets',{kind:'manager',id:item.id})} onWindow={(anchor,direction)=>railPage(item.id,anchor,direction)} id={item.id} href={managerHref(item.id)} ticketHref={(id) => ticketHref(id,item.id)} projectColour={seamColourOfProject(managerProjectId(item.id))} title={item.title} signal={item.conversationSignal} conversationId={item.conversationId} selected={opening.markedManagerId === item.id} selectedTicketId={opening.markedTicketId} groups={item.groups} onSelect={() => selectItem(item.id)} onTicket={(id) => selectCard(id,item.id)} onHover={(target, immediate, focusTarget) => hoverItem(target,item,immediate,focusTarget)} onWorkerHover={hoverWorkerRow} onLeave={() => hover.leave()} ></WorkspaceRailCard>
            {/each}
            {#if settleError}<p role="alert">{settleError}</p>{/if}
            {#if rowMenu}{#key rowMenu.key}<RailRowMenu target={rowMenu.target} at={rowMenu.at} onclose={closeRowMenu} />{/key}{/if}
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
                    <div class="settled-row" onclick={(event) => { if (!(event.target as HTMLElement).closest('button, a')) selectItem(item.id); }}>
                      <a class="settled-title" href={managerHref(item.id)} draggable="false" aria-current={opening.markedManagerId === item.id ? "page" : undefined} aria-label={`Open ${item.title}`} onclick={(event) => { if (!opensInPlace(event)) return; event.preventDefault(); selectItem(item.id); }} onkeydown={spaceOpensRow}><span>{item.title}</span><ConversationSignalMark signal={item.conversationSignal} conversationId={item.conversationId} /></a>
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
              {#await ticketView() then view}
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
              {#await managerView() then view}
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
              <span>Select a manager or Worker to inspect it.</span>
            </div>
          {/if}
          {#if wideLayout.current}<StageTopLine />{/if}
        </section>
      </div>
    </div>
</section>

<WorkspaceRailHover headline={hoverHeadline} bind:element={hoverElement} visible={hoverVisible} instant={hoverInstant} target={hoverTarget} title={currentHoverTitle} kicker={currentHoverKicker} signal={hoverSignal} conversationId={hoverConversationId} worker={hoverWorker} recap={hoverRecap} recapUpdatedAt={hoverChief ? chiefSettings.data?.recap_updated_at : hoveredItem?.recap_updated_at} rail={railElement} recapTarget={hoverRecapTarget} onKeepOpen={() => hover.keepOpen()} onLeave={() => hover.leave()} onHeadlineOpen={dismissHover} />
<style>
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
    .board-workspace-right { margin:var(--stage-gap) var(--stage-gap) var(--stage-gap) 0; border-radius:var(--stage-radius); background:var(--surface-1); overflow:clip; }
    .board-workspace-shell--rail-hidden .board-workspace-right { margin-left:var(--stage-gap); }
    .board-workspace-shell--rail-moving .board-workspace-right { transition:margin-left var(--spring-frame-duration) var(--spring-frame-easing); }
    /* The page stands above the sidebar, so it can slide over it. Hover cards and menus draw
       in the top layer, above both. */
    .board-workspace-right { z-index:2; }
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
    mask-image:linear-gradient(to bottom, var(--rail-fade-edge), #000 var(--rail-fade-top), #000 calc(100% - var(--rail-fade-bottom)), var(--rail-fade-edge));
    animation:rail-fade-top linear both, rail-fade-bottom linear both;
    animation-timeline:scroll(self), scroll(self);
    animation-range:0 var(--rail-edge-fade), calc(100% - var(--rail-edge-fade)) 100%; }
  .active-work-scroll::-webkit-scrollbar { display:none; }
  @property --rail-fade-top { syntax:"<length>"; inherits:false; initial-value:0px; }
  @property --rail-fade-bottom { syntax:"<length>"; inherits:false; initial-value:0px; }
  /* Without a scroll timeline the edge color stays unset, so the mask is
     absent. A full-column mask costs a composite on every spinner frame. */
  @keyframes rail-fade-top {
    from, to { --rail-fade-edge:transparent; }
    from { --rail-fade-top:0px; }
    to { --rail-fade-top:var(--rail-edge-fade); }
  }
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
  /* The update card, when there is one: the stage cards' inset at the sides, its margin below. */
  .rail-status { flex:none; padding:0 var(--stage-gap); }
  .settled-item + .settled-item { margin-top:var(--rail-row-gap); }
  .settled-row { display:flex; align-items:center; gap:var(--space-2); box-sizing:border-box; min-height:var(--rail-row-height); padding:5px 9px; margin:0; border-radius:var(--radius-md); font-size:var(--type-row); line-height:20px; cursor:pointer; }
  .settled-row:hover { color:var(--rail-tone-bright); }
  .settled-title,.reopen { border:0; background:none; font:inherit; cursor:pointer; color:var(--text-faintest); padding:0; }
  .settled-title { text-decoration:none; -webkit-touch-callout:none; }
  .settled-title { flex:1; display:flex; align-items:center; gap:var(--space-2); text-align:left; min-width:0; color:var(--rail-tone-rest); }
  .settled-title > span { flex:1; min-width:0; overflow-wrap:anywhere; }
  .reopen { opacity:0; margin-left:auto; color:var(--rail-tone-label); font-size:var(--type-small); }
  .settled-row:hover .reopen,.settled-row:focus-within .reopen { opacity:1; }
  button:focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:2px; }
  /* The whole sidebar moves as its top card does, on the same curve. Resized, the column eases
     to its new width and everything in it lays out against that moving edge, while the page
     follows the grip at once. Hidden, the page slides over the sidebar, and shown, it slides off
     it: the sidebar stays whole and still under the page, so nothing in it fades, re-wraps or
     shows on top of the page. Only the top card narrows into the sidebar button. */
  @media(min-width:721px) {
    .workspace-rail { width:var(--rail-width); transition:width var(--spring-frame-duration) var(--spring-frame-easing); }
    .board-workspace-shell--rail-hidden { grid-template-columns:0px minmax(0,1fr); }
    .board-workspace-shell--rail-moving { transition:grid-template-columns var(--spring-frame-duration) var(--spring-frame-easing); }
    .board-workspace-shell--rail-hidden .workspace-rail { visibility:hidden; pointer-events:none; transition:width var(--spring-frame-duration) var(--spring-frame-easing), visibility 0s linear var(--spring-frame-duration); }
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
