<script lang="ts">
  /* The Tickets card of a Manager or Chief page (owner). It reads the same group windows as the
     sidebar and draws the sidebar's groups, labels and row marks, but it stands alone: it never
     follows Focus, its headings open and close their own groups, and it has its own look and
     motion. See lib/ticketsCard.ts for its rules. */
  import { onDestroy, onMount, tick, untrack } from "svelte";
  import { navigationApplication } from "../lib/navigation/application.svelte";
  import { TICKETS_CARD_ACTIVE_GROUPS, ticketsCardGroupOpen, ticketsCardGroups, ticketsCardRowApproval, ticketsCardRows, ticketsCardWindow, type TicketsCardGroup } from "../lib/ticketsCard";
  import { workItemTicketOrder, type WorkItemTicketFacts } from "../lib/workItemPresentation";
  import { workspaceAddress } from "../lib/workspaceAddress";
  import { createRailHoverController, listenForUserScroll, railPreview } from "../lib/workspaceRailInteraction";
  import { RAIL_MOTION, railMoveDuration } from "../lib/workspaceRailMotion";
  import type { ManagerPrincipal } from "../lib/types";
  import type { ViewWindow } from "../lib/navigation/contracts";
  import { navigationScrollWindow } from "../lib/navigation/views/scrollWindow";
  import { viewWindow } from "../lib/navigation/views/owner";
  import { selectedRecap } from "../lib/navigation/views/recap.svelte";
  import { navigationWindow } from "../lib/navigation/presentation";
  import NavigationWindowPages from "./NavigationWindowPages.svelte";
  import WorkspaceRailHover from "./WorkspaceRailHover.svelte";
  import WorkerRow from "./WorkerRow.svelte";
  import MachineIdentity from "./machines/MachineIdentity.svelte";

  let { principal, title = undefined }: { principal: ManagerPrincipal; title?: string } = $props();
  type Group = TicketsCardGroup<WorkItemTicketFacts, ViewWindow>;
  type Page = { anchor: string | null; direction: "before" | "after" };

  const navigation = navigationApplication();
  let effective = $state.raw<import("../lib/navigation/knowledge").EffectiveNavigationView | undefined>(undefined);
  $effect(() => { const view = navigation?.selectors.effective; if (view) effective = view; });
  let shared = $derived(effective && navigation ? navigation.presentationFor(effective) : undefined);
  let chief = $derived(principal.kind === "chief");
  let scope = $derived(`${principal.kind}:${principal.id}`);
  let owner = $derived({ kind: chief ? "chief" as const : "manager" as const, id: principal.id });
  // The reader's open and closed groups last for the visit, and are not stored.
  let opened = $state<Record<string, boolean>>({});
  let pages = $state<Record<string, Page>>({});
  const isOpen = (key: string) => ticketsCardGroupOpen(key, opened);

  let backlogWindow = $derived(navigationWindow(shared, "children", owner, "backlogged"));
  let doneWindow = $derived(navigationWindow(shared, "children", owner, "done"));
  // Each active group has its own total and requests its page when opened.
  let groupWindows = $derived(TICKETS_CARD_ACTIVE_GROUPS.map(({ key }) => ({ key, window: navigationWindow(shared, "children", owner, "active", key) })));
  const windowRows = (window: ViewWindow | undefined) => window?.members.flatMap(({ id }) => { const row = shared?.ticketsById.get(id); return row ? [row] : []; }) ?? [];
  // A count arrives before its rows: a window asks for rows only once it knows it has some.
  const answered = (window: ViewWindow | undefined) => window !== undefined && (window.total === 0 || window.request.limit > 0);
  const folder = (window: ViewWindow | undefined) => ({ tickets: windowRows(window).sort(workItemTicketOrder), total: window?.total ?? 0, window });
  // The parent's unread Tickets, which a closed group keeps even past its loaded rows.
  let unreadWindow = $derived(navigationWindow(shared, "unread", owner));
  let unreadTickets = $derived.by(() => {
    const conversations = unreadWindow ? shared?.unreadConversationIdsByWindow.get(unreadWindow.window_id) : undefined;
    return (shared?.ticketsByParent.get(scope) ?? []).filter((ticket) => ticket.conversation_id != null && conversations?.has(ticket.conversation_id));
  });
  let groups = $derived(ticketsCardGroups<WorkItemTicketFacts, ViewWindow>(
    groupWindows.map(({ key, window }) => ({ key, ...folder(window) })), folder(backlogWindow), folder(doneWindow), unreadTickets));
  // The card draws as soon as its group counts arrive. Open groups can load their rows separately.
  let settled = $derived(backlogWindow !== undefined && doneWindow !== undefined
    && groupWindows.every(({ window }) => window !== undefined));
  let drawn = $state(false);
  $effect(() => { if (settled) drawn = true; });

  const demand = `children:${crypto.randomUUID()}`;
  $effect(() => {
    const windows = [
      viewWindow("unread", owner, { limit: 60 }),
      ...groupWindows.map(({ key, window }) => ticketsCardWindow(owner, key, window?.total ?? 0, isOpen(key), pages[key])),
      ticketsCardWindow(owner, "backlog", backlogWindow?.total ?? 0, isOpen("backlog"), pages.backlog),
      ticketsCardWindow(owner, "done", doneWindow?.total ?? 0, isOpen("done"), pages.done),
    ];
    navigation?.owner.setDemand(demand, { windows });
  });
  onDestroy(() => navigation?.owner.setDemand(demand, undefined));

  const ticketHref = (ticket: WorkItemTicketFacts) => workspaceAddress(principal.kind === "manager"
    ? { kind: "ticket", id: ticket.id, openedFromManagerId: principal.id } : { kind: "ticket", id: ticket.id });
  const isFolder = (group: Group) => group.key === "backlog" || group.key === "done";
  const groupLoading = (group: Group, open: boolean) => open && !answered(group.window);
  const shownRows = (group: Group, open: boolean) => ticketsCardRows(group, open && !groupLoading(group, open));

  let hoverElement = $state<HTMLDivElement | null>(null);
  let hoverTarget = $state<HTMLElement | null>(null);
  let hoverWorkerId = $state<string | null>(null);
  let rawHoverWorker = $derived(hoverWorkerId ? shared?.ticketsById.get(hoverWorkerId) : undefined);
  let hoverVisible = $state(false);
  const hoverBody = selectedRecap(() => rawHoverWorker?.recap_reference, () => hoverVisible);
  let hoverWorker = $derived(rawHoverWorker && hoverBody.body !== undefined
    ? { ...rawHoverWorker, recap: hoverBody.body } : rawHoverWorker);
  let hoverInstant = $state(false);
  const hover = createRailHoverController<{ target: HTMLElement; ticketId: string }>((value, instant) => {
    if (!value.target.isConnected) return;
    hoverTarget = value.target;
    hoverWorkerId = value.ticketId;
    hoverVisible = true;
    hoverInstant = instant;
  }, () => hoverVisible = false);
  onDestroy(() => hover.dispose());
  // A touch hold keeps the preview after the finger lifts (createRailPreviewInput), so a
  // press outside it and its row, or the person's own scrolling, is what dismisses it.
  onMount(() => {
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (hoverVisible && !hoverElement?.contains(target) && !hoverTarget?.contains(target)) hover.leave();
    };
    window.addEventListener("pointerdown", outside);
    const stopUserScroll = listenForUserScroll(window, event => {
      const target = event.target as Node | null;
      // A key on the previewed row itself moves focus, which opens the next preview.
      if (hoverElement?.contains(target) || (event.type === "keydown" && hoverTarget?.contains(target))) return;
      hover.leave();
    });
    return () => { window.removeEventListener("pointerdown", outside); stopUserScroll(); };
  });

  /* ── Motion ─────────────────────────────────────────────────────────────────────────────
     The card draws `presented`, not `groups` directly. A change that adds, removes or moves a
     drawn part plays the sidebar's Glide: exits fade, then the rest FLIP to their new places
     while arrivals fade in, and the card's height follows. Opening and closing a group slides
     it, unless the closed group keeps rows that need the owner: then those rows stay and the
     others open and close around them. Every change animates the card's height, so the page
     below never jumps. */
  let card = $state<HTMLElement | null>(null);
  let presented = $state.raw<Group[] | null>(null);
  let next = $derived(drawn ? groups : null);
  let busy = false;
  let wanted = false;
  const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const token = (name: string) => card ? getComputedStyle(card).getPropertyValue(name).trim() : "";
  const ms = (name: string) => parseFloat(token(name)) || 0;
  // The parts a change can add, remove or move, by the same keys the DOM carries in data-m.
  function parts(value: Group[] | null, open = isOpen): string[] {
    if (!value) return ["loading"];
    if (!value.length) return ["empty"];
    return value.flatMap((group) => {
      const shown = open(group.key);
      const rows = shownRows(group, shown);
      const body = groupLoading(group, shown) && !rows.length ? [`loading:${group.key}`] : rows.map((ticket) => `row:${ticket.id}`);
      return [`head:${group.key}`, ...(shown ? [] : [`count:${group.key}:${group.total}`]), ...body];
    });
  }
  type Part = { node: HTMLElement; rect: DOMRect; color: string };
  const measure = () => new Map<string, Part>(Array.from(card?.querySelectorAll<HTMLElement>("[data-m]") ?? [])
    .map((node) => [node.dataset.m!, { node, rect: node.getBoundingClientRect(), color: getComputedStyle(node).color }]));
  function play(node: HTMLElement, frames: Keyframe[], duration: number, delay = 0, easing = RAIL_MOTION.ease, fill: FillMode = "backwards"): Promise<void> {
    if (typeof node.animate !== "function") return Promise.resolve();
    return node.animate(frames, { duration, delay, easing, fill }).finished.then(() => undefined, () => undefined);
  }
  function resize(from: number, to: number, duration: number, easing: string): Promise<void> {
    if (!card || Math.abs(from - to) <= .5) return Promise.resolve();
    const node = card;
    node.style.overflow = "clip";
    return play(node, [{ height: `${from}px` }, { height: `${to}px` }], duration, 0, easing, "none").then(() => { node.style.removeProperty("overflow"); });
  }
  const isRow = (key: string) => key.startsWith("row:");
  const arrival = (key: string, node: HTMLElement, delay = isRow(key) ? RAIL_MOTION.fadeDelay : 0) =>
    play(node, [{ opacity: 0, transform: "translateY(-4px)" }, { opacity: 1, transform: "none" }], RAIL_MOTION.fadeIn, delay, RAIL_MOTION.enter);
  // Each part that stays moves from where it was (FLIP); each new part arrives.
  function settle(first: Map<string, Part>, last: Map<string, Part>, duration: number, easing: string, arrive: (key: string, node: HTMLElement) => Promise<void>): Promise<void>[] {
    const plays: Promise<void>[] = [];
    for (const [key, part] of last) {
      const old = first.get(key);
      if (!old) { plays.push(arrive(key, part.node)); continue; }
      // A count rides with its heading.
      if (key.startsWith("count:")) continue;
      const y = old.rect.top - part.rect.top;
      if (Math.abs(y) > .5) plays.push(play(part.node, [{ transform: `translateY(${y}px)` }, { transform: "none" }], duration, 0, easing));
      if (isRow(key) && old.color !== part.color) plays.push(play(part.node, [{ color: old.color }, { color: part.color }], duration, 0, easing));
    }
    return plays;
  }
  async function glide(target: Group[] | null) {
    const keep = new Set(parts(target));
    const exits = [...measure()].filter(([key]) => !keep.has(key)).map(([, part]) => part.node);
    await Promise.all(exits.map((node) => play(node, [{ opacity: 1 }, { opacity: 0 }], RAIL_MOTION.exit, 0, RAIL_MOTION.leave, "forwards")));
    const first = measure();
    const from = card?.getBoundingClientRect().height ?? 0;
    presented = target;
    await tick();
    // A node that stays, such as a count whose number changed, shows again.
    for (const node of exits) if (node.isConnected) for (const animation of node.getAnimations()) animation.cancel();
    const to = card?.getBoundingClientRect().height ?? 0;
    const last = measure();
    const churn = [...last.keys()].some((key) => isRow(key) && !first.has(key)) || [...first.keys()].some((key) => isRow(key) && !last.has(key));
    let distance = 0;
    for (const [key, part] of last) { const old = first.get(key); if (old) distance = Math.max(distance, Math.abs(old.rect.top - part.rect.top)); }
    const duration = churn ? RAIL_MOTION.space : railMoveDuration(distance);
    await Promise.all([resize(from, to, duration, RAIL_MOTION.ease), ...settle(first, last, duration, RAIL_MOTION.ease, (key, node) => arrival(key, node))]);
  }
  async function drain() {
    if (busy || !wanted) return;
    busy = true;
    wanted = false;
    const target = next;
    if (!card || reduced() || parts(presented).join("\n") === parts(target).join("\n")) presented = target;
    else await glide(target);
    busy = false;
    void drain();
  }
  $effect(() => { next; untrack(() => { wanted = true; void drain(); }); });

  // The reader's latest choice for a group that is moving, applied when its motion ends.
  const intent: Record<string, boolean> = {};
  let sliding: string | null = null;
  const body = (key: string) => card?.querySelector<HTMLElement>(`[data-workspace-group="${key}"] > .group-body`);
  async function toggle(key: string) {
    const open = !(intent[key] ?? isOpen(key));
    intent[key] = open;
    if (sliding === key) return;
    if (busy || !card || reduced()) { opened[key] = open; wanted = true; void drain(); return; }
    busy = true;
    sliding = key;
    const group = next?.find((candidate) => candidate.key === key);
    if (group && ticketsCardRows(group, false).length) await regroup(key, open);
    else await slide(key, open);
    sliding = null;
    // A click during the motion changed the reader's mind: apply it at once.
    if (opened[key] !== intent[key]) { opened[key] = intent[key]; presented = next; await tick(); }
    for (const animation of body(key)?.getAnimations() ?? []) animation.cancel();
    body(key)?.style.removeProperty("overflow");
    busy = false;
    wanted = true;
    void drain();
  }
  // A group that keeps no rows when closed slides its body open and closed.
  async function slide(key: string, open: boolean) {
    const closing = !open ? body(key) : null;
    if (closing) {
      closing.style.overflow = "clip";
      await play(closing, [{ height: `${closing.getBoundingClientRect().height}px`, opacity: 1 }, { height: "0px", opacity: 0 }],
        ms("--motion-base"), 0, token("--motion-ease-exit"), "forwards");
    }
    opened[key] = open;
    presented = next;
    await tick();
    const opening = open && intent[key] ? body(key) : null;
    if (opening) {
      opening.style.overflow = "clip";
      await play(opening, [{ height: "0px", opacity: 0 }, { height: `${opening.getBoundingClientRect().height}px`, opacity: 1 }],
        ms("--motion-slow"), 0, token("--motion-ease"));
      opening.style.removeProperty("overflow");
    }
  }
  /* A group that keeps rows when closed never slides them away. Opening, the kept rows and every
     part below move to their new places while the other rows arrive. Closing, the other rows fade
     out, then the kept rows close up under the heading and its total fades in. */
  async function regroup(key: string, open: boolean) {
    const slow = ms("--motion-slow");
    const ease = token("--motion-ease");
    if (!open) {
      const keep = new Set(parts(next, (candidate) => candidate === key ? false : isOpen(candidate)));
      const exits = [...measure()].filter(([part]) => !keep.has(part)).map(([, part]) => part.node);
      await Promise.all(exits.map((node) => play(node, [{ opacity: 1 }, { opacity: 0 }], ms("--motion-base"), 0, token("--motion-ease-exit"), "forwards")));
    }
    const first = measure();
    const from = card?.getBoundingClientRect().height ?? 0;
    opened[key] = open;
    presented = next;
    await tick();
    const to = card?.getBoundingClientRect().height ?? 0;
    const arrive = open
      ? (part: string, node: HTMLElement) => arrival(part, node, RAIL_MOTION.fadeDelay)
      : (_part: string, node: HTMLElement) => play(node, [{ opacity: 0 }, { opacity: 1 }], slow, 0, ease);
    await Promise.all([resize(from, to, slow, ease), ...settle(first, measure(), slow, ease, arrive)]);
  }

  // Each open group pages its own window as the reader scrolls; a closed group's kept rows never
  // page. The Chief's Backlogged and Done page with buttons.
  const paging = (group: Group, open: boolean) => ({ window: !open || (chief && isFolder(group)) ? undefined : group.window,
    activate: () => navigation?.owner.prioritizeWindow(group.window?.request),
    selector: "[data-ticket-id]", key: (node: HTMLElement) => node.dataset.ticketId ?? "",
    move: (anchor: string, direction: "before" | "after") => { pages[group.key] = { anchor, direction }; } });
</script>

<section class="manager-children" aria-label="Tickets" data-manager-children={scope} bind:this={card}>
  {#if title}<h2 class="manager-children-title">{title}</h2>{/if}
    {#if presented === null}
      <div class="skeleton" data-m="loading" role="status" aria-busy="true" aria-label="Loading Tickets">
        {#each [38, 30, 46] as width}<div class="skeleton-head"><span class="skeleton-line" style:width={`${width}%`}></span></div>{/each}
      </div>
    {:else if presented.length === 0}
      <div class="manager-workspace-empty" data-m="empty">No Tickets</div>
    {:else}
      {#each presented as group (group.key)}
        {@const open = isOpen(group.key)}
        {@const rows = shownRows(group, open)}
        <div class="group" data-workspace-group={group.key} data-tone={group.attention ? "attention" : "quiet"}>
          <h3 class="group-heading"><button type="button" class="group-head" data-m={`head:${group.key}`} aria-expanded={open} aria-controls={`tickets-${scope}-${group.key}`} onclick={() => toggle(group.key)}>
            <span class="group-label">{group.label}</span>
            {#if !open}<span class="group-count" data-m={`count:${group.key}:${group.total}`} data-group-count aria-label={`${group.total} Ticket${group.total === 1 ? "" : "s"}`}>{group.total}</span>{/if}
          </button></h3>
          {#if open || rows.length}
            <div class="group-body" id={`tickets-${scope}-${group.key}`} use:navigationScrollWindow={paging(group, open)}>
              {#if groupLoading(group, open) && !rows.length}
                <div class="skeleton" data-m={`loading:${group.key}`} aria-busy="true">
                  {#each { length: Math.min(group.total, 3) } as _}<div class="skeleton-row"><span class="skeleton-line"></span></div>{/each}
                </div>
              {:else}
                {#each rows as ticket (ticket.id)}
                  <div class="row" data-m={`row:${ticket.id}`} use:railPreview={{ show: (target, immediate) => hover.enter({ target, ticketId: ticket.id }, immediate), leave: hover.leave }}>
                    <WorkerRow agentHold={ticket} approval={ticketsCardRowApproval(ticket)} machineId={ticket.machine_id} locale={ticket.locale} title={ticket.title} signal={ticket.conversation_signal} conversationId={ticket.conversation_id}
                      quiet={ticket.stage === "done"} href={ticketHref(ticket)}
                      data-ticket-id={ticket.id} data-unread={ticket.conversation_signal?.message_for_owner === true} data-ticket-stage={ticket.stage}>
                      {#snippet titleMark()}<MachineIdentity locale={ticket.locale} machineId={ticket.machine_id} />{/snippet}
                    </WorkerRow>
                  </div>
                {/each}
                {#if open && chief && isFolder(group)}
                  <NavigationWindowPages window={group.window} label={group.label} onPage={(anchor, direction) => { pages[group.key] = { anchor, direction }; }} />
                {/if}
              {/if}
            </div>
          {/if}
        </div>
      {/each}
    {/if}
</section>

<WorkspaceRailHover
  bind:element={hoverElement}
  visible={hoverVisible && Boolean(hoverWorker)}
  instant={hoverInstant}
  target={hoverTarget}
  title={hoverWorker?.title ?? ""}
  kicker={chief ? "Chief of Staff" : shared?.managersById.get(principal.id)?.title ?? "Manager"}
  worker={hoverWorker}
  rail={hoverTarget}
  pageTicketRow
  recapTarget={hoverWorker ? { kind: "ticket", id: hoverWorker.id } : null}
  onKeepOpen={hover.keepOpen}
  onLeave={hover.leave}
/>

<style>
  /* The card before #1444, with two refinements: closed headings stack with no gap, and a row's
     mark sits on the title's first line. */
  .manager-children { box-sizing:border-box; padding:0 var(--space-2) var(--space-2); border-radius:var(--rail-bubble-radius); background:var(--surface-rail); }
  /* The card's own title, set as a page card's: 15/600, 20px from the card's top and
     left (the card's 8px plus a row's 12px). */
  .manager-children-title { margin:0; padding:var(--page-card-pad) var(--space-3) var(--space-2); font-size:var(--type-page-section); font-weight:var(--weight-page-section); line-height:20px; letter-spacing:0; color:var(--tone-primary); }
  .group-heading { margin:0; font:inherit; }
  .group-head { display:flex; align-items:center; gap:var(--space-2); box-sizing:border-box; width:100%; min-height:28px; margin:0; padding:0 var(--space-3); border:0; border-radius:var(--radius-md); background:none; text-align:left; font-family:var(--font-ui); font-size:var(--rail-heading-size); font-weight:var(--rail-heading-weight); letter-spacing:var(--rail-heading-tracking); text-transform:uppercase; line-height:var(--rail-heading-line); color:var(--rail-tone-heading); cursor:pointer; transition:color var(--motion-fast) var(--motion-ease), background-color var(--motion-fast) var(--motion-ease); }
  .group-head:hover { background:var(--wash-hover); color:var(--tone-strong); }
  .group-label { flex:1; min-width:0; }
  /* A closed group's total, in the heading's color, so it brightens with the heading on hover. */
  .group-count { flex:none; min-width:var(--space-3); font-size:var(--type-small); font-weight:500; letter-spacing:normal; text-align:right; font-variant-numeric:tabular-nums; color:inherit; }
  .group-body { padding:0 0 var(--space-1); }
  .row { position:relative; }
  .manager-children :global(.ticket-row) { box-sizing:border-box; width:100%; min-height:28px; margin:0; padding:2px var(--space-3); gap:var(--space-3); border-radius:var(--radius-md); font-size:var(--type-body); font-weight:var(--weight-body); line-height:24px; align-items:flex-start; color:var(--rail-tone-rest); background:none; }
  .manager-children :global(.ticket-row:hover) { background:var(--wash-hover); color:var(--tone-strong); }
  .manager-children :global(.ticket-row:focus-visible) { color:var(--tone-strong); }
  .manager-children :global(.ticket-row--quiet) { color:var(--tone-tertiary); }
  .manager-children :global(.ticket-row-title) { flex:1; min-width:0; display:flex; align-items:flex-start; overflow:visible; white-space:normal; overflow-wrap:anywhere; line-height:inherit; }
  .manager-children :global(.ticket-row .machine-identity) { width:15px; height:24px; }
  /* A row's mark sits on the title's first line. */
  .manager-children :global(.ticket-row .conversation-signal-marks) { flex:none; display:flex; align-items:center; justify-content:center; width:14px; height:24px; }
  .manager-children :global(.stage-mark) { width:7px; height:7px; }
  /* A quiet group's working mark rests in the quiet tone. */
  .group[data-tone="quiet"] :global(.stage-mark--current-running) { border-color:var(--border-color); border-top-color:var(--tone-tertiary); border-right-color:var(--tone-tertiary); }
  .group-head:focus-visible, .manager-children :global(.ticket-row:focus-visible), .manager-children :global(.child-pages button:focus-visible) { outline:var(--focus-width) solid var(--focus-ring); outline-offset:2px; }
  .manager-workspace-empty { padding:var(--space-1) var(--space-3) var(--space-2); color:var(--tone-tertiary); font-size:var(--type-small); line-height:20px; }
  /* Loading: the card's own shape, three headings' worth. */
  .skeleton { -webkit-mask-image:linear-gradient(to bottom,#000 40%,transparent 96%); mask-image:linear-gradient(to bottom,#000 40%,transparent 96%); }
  .skeleton-head, .skeleton-row { display:flex; align-items:center; height:28px; padding:0 var(--space-3); }
  .skeleton-row .skeleton-line { width:60%; }
  .skeleton-line { display:block; height:9px; border-radius:var(--radius-sm); background:var(--skeleton-line); }
  .manager-children :global(.child-pages) { display:flex; align-items:center; gap:var(--space-3); margin-top:var(--space-3); padding:0 var(--space-3); color:var(--tone-tertiary); font-family:var(--font-ui); font-size:var(--type-small); }
  .manager-children :global(.child-pages button) { height:var(--page-control-height); color:var(--tone-primary); background:var(--fill-secondary); border:0; border-radius:var(--radius-md); padding:0 var(--space-3); font:inherit; font-size:var(--type-row); }
  @media (prefers-reduced-motion: reduce) { .group-head { transition:none; } }
</style>
