<script lang="ts">
  import { onDestroy, untrack } from "svelte";
  import { releasePageAhead } from "../lib/pageReads";
  import PageIcon from "./pageKit/PageIcon.svelte";
  import { fold } from "../lib/motion/fold";
  import TicketMark from "./TicketMark.svelte";
  import PairedIcon from "./PairedIcon.svelte";
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "../lib/queryCatalogue";
  import { seamColourOf } from "../lib/avatars/avatars.svelte";
  import { colourStep } from "../lib/stage/seams";
  import { navigationApplication } from "../lib/navigation/application.svelte";
  import { TICKETS_CARD_ACTIVE_GROUPS, ticketsCardGroupOpen, ticketsCardGroups, ticketsCardWindow, type TicketsCardGroup } from "../lib/ticketsCard";
  import { workItemTicketOrder, type WorkItemTicketFacts } from "../lib/workItemPresentation";
  import { workspaceAddress } from "../lib/workspaceAddress";
  import type { ManagerPrincipal } from "../lib/types";
  import type { ViewWindow } from "../lib/navigation/contracts";
  import { navigationScrollWindow } from "../lib/navigation/views/scrollWindow";
  import { navigationWindow } from "../lib/navigation/presentation";
  import NavigationWindowPages from "./NavigationWindowPages.svelte";
  let { principal }: { principal: ManagerPrincipal } = $props();
  type Group = TicketsCardGroup<WorkItemTicketFacts, ViewWindow>;
  type Page = { anchor: string | null; direction: "before" | "after" };

  const navigation = navigationApplication();
  let effective = $state.raw<import("../lib/navigation/knowledge").EffectiveNavigationView | undefined>(untrack(() => navigation?.selectors.effective ?? undefined));
  $effect(() => { const view = navigation?.selectors.effective; if (view) effective = view; });
  let shared = $derived(effective && navigation ? navigation.presentationFor(effective) : undefined);
  let chief = $derived(principal.kind === "chief");
  const avatars = createQuery(() => queries.avatars());
  const colour = $derived(seamColourOf(chief ? null : principal.id, avatars.data));
  let scope = $derived(`${principal.kind}:${principal.id}`);
  let owner = $derived({ kind: chief ? "chief" as const : "manager" as const, id: principal.id });
  // The reader's open and closed groups last for the visit, and are not stored.
  let opened = $state<Record<string, boolean>>({});
  let pages = $state<Record<string, Page>>({});
  const isOpen = (key: string) => ticketsCardGroupOpen(key, opened);
  // A closing group keeps its rows until its fold has shut, so the card never folds over an
  // empty box.
  let closing = $state<Record<string, boolean>>({});
  const isShown = (key: string) => isOpen(key) || closing[key] === true;
  function toggle(key: string, open: boolean): void {
    if (open) closing[key] = true;
    opened[key] = !open;
  }

  let backlogWindow = $derived(navigationWindow(shared, "children", owner, "backlogged"));
  let doneWindow = $derived(navigationWindow(shared, "children", owner, "done"));
  // Each active group has its own total and requests its page when opened.
  let groupWindows = $derived(TICKETS_CARD_ACTIVE_GROUPS.map(({ key }) => ({ key, window: navigationWindow(shared, "children", owner, "active", key) })));
  const windowRows = (window: ViewWindow | undefined) => window?.members.flatMap(({ id }) => { const row = shared?.ticketsById.get(id); return row ? [row] : []; }) ?? [];
  // A count arrives before its rows: a window asks for rows only once it knows it has some.
  const answered = (window: ViewWindow | undefined) => window !== undefined && (window.total === 0 || window.request.limit > 0);
  const folder = (window: ViewWindow | undefined) => ({ tickets: window?.request.child_filter === "done" ? windowRows(window) : windowRows(window).sort(workItemTicketOrder), total: window?.total ?? 0, window });
  let groups = $derived(ticketsCardGroups<WorkItemTicketFacts, ViewWindow>(
    groupWindows.map(({ key, window }) => ({ key, ...folder(window) })), folder(backlogWindow), folder(doneWindow)));
  // The card first draws whole: its group counts and the rows of the groups that start open come
  // first, so it never shows rows that wait inside a card that waits. A group opened later loads
  // its rows in place.
  let countsKnown = $derived(backlogWindow !== undefined && doneWindow !== undefined
    && groupWindows.every(({ window }) => window !== undefined));
  let settled = $state(false);
  $effect.pre(() => {
    if (!settled && countsKnown && groups.every((group) => !isOpen(group.key) || answered(group.window))) settled = true;
  });
  const demand = `children:${crypto.randomUUID()}`;
  let requests = $derived(new Map<string, ReturnType<typeof ticketsCardWindow>>([
    ...groupWindows.map(({ key, window }) => [key, ticketsCardWindow(owner, key, window?.total ?? 0, isShown(key), pages[key])] as const),
    ["backlog", ticketsCardWindow(owner, "backlog", backlogWindow?.total ?? 0, isShown("backlog"), pages.backlog)] as const,
    ["done", ticketsCardWindow(owner, "done", doneWindow?.total ?? 0, isShown("done"), pages.done)] as const,
  ]));
  $effect(() => { navigation?.owner.setDemand(demand, { windows: [...requests.values()] }); });
  // The card now asks for its own windows, so the ones read ahead for its page can go.
  $effect(() => { releasePageAhead(navigation); });
  onDestroy(() => navigation?.owner.setDemand(demand, undefined));

  const ticketHref = (ticket: WorkItemTicketFacts) => workspaceAddress(principal.kind === "manager"
    ? { kind: "ticket", id: ticket.id, openedFromManagerId: principal.id } : { kind: "ticket", id: ticket.id });
  const isFolder = (group: Group) => group.key === "backlog" || group.key === "done";
  const groupLoading = (group: Group, open: boolean) => open && !answered(group.window);
  const SKELETON_WIDTHS = ["58%", "44%", "66%", "51%"];
  const icon = (key: string) => {
    switch (key) {
      case "agent": return "agent";
      case "backlog": return "box";
      case "done": return "check";
      case "awaiting_approval": case "awaiting_answer": return "inbox";
      default: return "clock";
    }
  };

  const paging = (group: Group, open: boolean) => ({ window: !open || (chief && isFolder(group)) ? undefined : group.window,
    activate: () => navigation?.owner.prioritizeWindow(group.window?.request),
    selector: "[data-ticket-id]", key: (node: HTMLElement) => node.dataset.ticketId ?? "",
    move: (anchor: string, direction: "before" | "after") => { pages[group.key] = { anchor, direction }; } });
</script>

<div class="page-list manager-children" data-manager-children={scope}
  style:--rail-mark-yours={colour ? colourStep(colour, "fill") : null}
  style:--rail-mark-yours-lit={colour ? colourStep(colour, "light") : null}>
    {#if !settled}
      <div class="skeleton" role="status" aria-busy="true" aria-label="Loading Tickets" data-tickets-loading>
        {#each [38, 30, 46] as width}<div class="skeleton-head"><span class="skeleton-line" style:width={`${width}%`}></span></div>{/each}
      </div>
    {:else if groups.length === 0}
      <div class="manager-workspace-empty">No Tickets</div>
    {:else}
      {#each groups as group (group.key)}
        {@const open = isOpen(group.key)}
        <div class="list-card" class:open data-workspace-group={group.key}>
          <button type="button" class="page-line page-heading group-head disclosure-row" aria-expanded={open} aria-controls={`tickets-${scope}-${group.key}`} onclick={() => toggle(group.key, open)}>
            <span class="page-slot">{#if group.key === "assigned"}<PairedIcon />{:else}<PageIcon name={icon(group.key)} />{/if}</span>
            <span class="page-name">{group.label}</span>
            <span class="page-meta" data-group-count>{group.total}</span>
          </button>
          <div class="page-fold" class:open inert={!open} id={`tickets-${scope}-${group.key}`} use:fold={{ open, onclosed: () => { closing[group.key] = false; } }}>
            <div use:navigationScrollWindow={paging(group, isShown(group.key))}>
              <div class="group-body">
                {#if groupLoading(group, open)}
                  <!-- One placeholder row for each row on its way, in the row's own box, so the
                       card has its final height before the rows come and does not jump. -->
                  <div class="skeleton" aria-busy="true">
                    {#each { length: requests.get(group.key)?.limit ?? 0 } as _, index}<div class="page-line ticket skeleton-ticket"><span class="skeleton-line" style:width={SKELETON_WIDTHS[index % SKELETON_WIDTHS.length]}></span></div>{/each}
                  </div>
                {:else}
                  {#each group.tickets as ticket (ticket.id)}
                    <a class="page-line ticket" href={ticketHref(ticket)} data-ticket-id={ticket.id} data-unread={ticket.conversation_signal?.message_for_owner === true}>
                      <span class="page-name">{ticket.title}</span>
                      <span class="page-slot"><TicketMark {ticket} /></span>
                    </a>
                  {/each}
                  {#if open && chief && isFolder(group)}
                    <NavigationWindowPages window={group.window} label={group.label} onPage={(anchor, direction) => { pages[group.key] = { anchor, direction }; }} />
                  {/if}
                {/if}
              </div>
            </div>
          </div>
        </div>
      {/each}
    {/if}
</div>

<style>
  /* Until the card has drawn it cannot take its height, so what stands under it on the page waits
     unseen: it shows where it stays, and is never pushed down the screen. */
  :global(.manager-workers:has([data-tickets-loading]) ~ :is(.manager-content, .manager-bands)) { visibility:hidden; }
  /* Let the first row name its mark above the fold without exposing rows as it closes. */
  .page-fold.open:has(:global(.rail-mark:hover)) { overflow:visible; }
  .list-card + .list-card { margin-top:var(--cv-s2); }
  .page-line.group-head { font:var(--cv-weight-label) var(--cv-type-meta)/var(--cv-leading-meta) var(--cv-font); color:var(--cv-t2); }
  .page-meta { min-width:var(--cv-mark-slot); text-align:center; }
  .group-body { padding-block:var(--section-pad); }
  .page-line.ticket {
    --row-pad:calc((var(--cv-s6) - var(--cv-leading-ui)) / 2);
    min-height:0; padding:var(--row-pad) var(--list-pad) var(--row-pad) var(--list-inset);
    border-radius:var(--cv-r-md);
  }
  @supports (text-box:trim-both cap alphabetic) {
    .page-line.ticket { --row-pad:calc((var(--cv-s6) - 1cap) / 2); }
  }
  .ticket:first-child { margin-top:calc(-1 * var(--row-pad)); }
  .ticket:last-child { margin-bottom:calc(-1 * var(--row-pad)); }
  .manager-workspace-empty { padding:var(--space-1) var(--space-3) var(--space-2); color:var(--tone-tertiary); font-size:var(--type-small); line-height:20px; }
  /* Loading: the card's own shape, three headings' worth. A row is --cv-s6 tall: its padding
     and its line add up to that. */
  /* Like every placeholder, it shows only for a wait of a second or more (--skeleton-delay). */
  .skeleton { -webkit-mask-image:linear-gradient(to bottom,#000 40%,transparent 96%); mask-image:linear-gradient(to bottom,#000 40%,transparent 96%);
    animation:skeleton-in calc(var(--skeleton-fade) * .6) var(--spring-ease) var(--skeleton-delay) both; }
  @media (prefers-reduced-motion:reduce) { .skeleton { animation:none; } }
  .skeleton-head { display:flex; align-items:center; height:28px; padding:0 var(--space-3); }
  .page-line.skeleton-ticket { height:var(--cv-s6); padding-block:0; cursor:default; }
  .skeleton-line { display:block; height:9px; border-radius:var(--radius-sm); background:var(--skeleton-line); }
  .manager-children :global(.child-pages) { display:flex; align-items:center; gap:var(--space-3); margin-top:var(--space-3); padding:0 var(--space-3); color:var(--tone-tertiary); font-family:var(--font-ui); font-size:var(--type-small); }
  .manager-children :global(.child-pages button) { height:var(--page-control-height); color:var(--tone-primary); background:var(--fill-secondary); border:0; border-radius:var(--radius-md); padding:0 var(--space-3); font:inherit; font-size:var(--type-row); }
  @media (prefers-reduced-motion: reduce) { .group-head { transition:none; } }
</style>
