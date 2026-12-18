<script lang="ts">
  import { navigationApplication } from "../lib/navigation/application.svelte";
  const navigation=navigationApplication();
  import { navigationScrollWindow } from "../lib/navigation/views/scrollWindow";
  import type { ViewWindow } from "../lib/navigation/contracts";
  import type { ScrollWindowCoordinator } from "../lib/navigation/views/scrollWindowRestoration";
  import { onDestroy } from "svelte";
  import { createRailPreviewInput, opensInPlace, spaceOpensRow } from "../lib/workspaceRailInteraction";
  import { railFocus, focusVisibleGroups } from "../lib/railFocus.svelte";
  import type { WorkspaceTicketGroup } from "../lib/workspaceRail";
  import type { WorkItemTicketFacts } from "../lib/workItemPresentation";
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "../lib/queryCatalogue";
  import { shownAvatar } from "../lib/avatars/avatars.svelte";
  import FeltAvatar from "./avatars/FeltAvatar.svelte";
  import { colourStep } from "../lib/stage/seams";
  import ConversationSignalMark from "./ConversationSignalMark.svelte";
  import type { ConversationSignal } from "../lib/conversationSignal";
  import TicketGroups from "./TicketGroups.svelte";
  let { suppressBackgroundPreview=false, scrollCoordinator=undefined, scrollPublicationId=null, navigationWindow=undefined, onWindow=()=>undefined, id, href, ticketHref, title, colour = null, chief = false, signal = undefined, conversationId = null, selected, selectedTicketId, groups, onSelect, onTicket, onHover, onWorkerHover, onLeave }: {
    suppressBackgroundPreview?: boolean;
    scrollCoordinator?:ScrollWindowCoordinator;scrollPublicationId?:number|null;
    navigationWindow?:ViewWindow;onWindow?:(anchor:string,direction:'before'|'after')=>void;
    id: string;
    /** The address of this Manager's or the Chief's page, and of each of its Tickets' pages. */
    href: string; ticketHref: (id: string) => string;
    /** The card's colour (lib/stage/seams.ts), which its marks that need you take; null keeps the accent. */
    title: string; colour?: string | null; chief?: boolean; signal?: Partial<ConversationSignal>; conversationId?: string | null; selected: boolean;
    selectedTicketId: string | null; groups: WorkspaceTicketGroup[];
    onSelect: () => void; onTicket: (id: string) => void;
    onHover: (target: HTMLElement, immediate?: boolean, focusTarget?: HTMLElement) => void; onWorkerHover: (target: HTMLElement, ticket: WorkItemTicketFacts, immediate?: boolean) => void; onLeave: () => void;
  } = $props();
  // The 40 px avatar leads the name once the avatars are read; until then the name starts at the edge.
  const avatars = createQuery(() => queries.avatars());
  const owner = $derived(chief ? { kind: "chief" as const } : { kind: "manager" as const, id });
  const marked = $derived(Boolean(shownAvatar(avatars.data, owner)));
  // A card that shows no rows (Managers only, Focus with nothing left, or no Tickets) is its header alone.
  let bare = $derived(focusVisibleGroups(groups, railFocus.setting).length === 0);
  // The header's preview input. Each Ticket row's input lives in TicketGroups.
  const head = createRailPreviewInput((target, immediate) => onHover(target, immediate), () => onLeave());
  const input = () => head;
  onDestroy(() => head.dispose());
</script>
<div class="manager-card-slot">
<section use:navigationScrollWindow={{window:navigationWindow,pageRestoration:scrollCoordinator ? {coordinator:scrollCoordinator,priority:'card',publicationId:scrollPublicationId,members:groups.flatMap(group=>group.cards.map(ticket=>ticket.id))} : undefined,activate:()=>navigation?.owner.prioritizeWindow(navigationWindow?.request),selector:'[data-ticket-id]',key:node=>node.dataset.ticketId ?? '',move:onWindow}} role="presentation" data-rail-motion={`card:${id}`} class="manager-card" class:chief class:selected class:bare data-manager={chief ? undefined : id} style:--rail-mark-yours={colour ? colourStep(colour, "fill") : null} style:--rail-mark-yours-lit={colour ? colourStep(colour, "light") : null}>
  <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
  <div class="identity" class:marked data-avatar-gaze onclick={(event) => { if (!(event.target as HTMLElement).closest('button, a')) { const head = event.currentTarget.querySelector<HTMLElement>('.item-head'); head?.click(); } }} onpointerenter={(event) => { if (!suppressBackgroundPreview) input().pointerEnter(event); }} onpointerleave={(event) => input().leave(event)} onpointerdown={(event) => { if (!(event.target as HTMLElement).closest('button, a')) input().down(event); }} onpointermove={(event) => input().move(event)} onpointerup={() => input().end()} onpointercancel={() => input().cancel()}>
    <a class="item-head" {href} draggable="false" data-unread={signal?.message_for_owner === true} onclick={(event) => { if (!opensInPlace(event)) return; event.preventDefault(); if (input().click(event)) onSelect(); }} onkeydown={spaceOpensRow} aria-current={selected ? "page" : undefined} data-chief-destination={chief ? "" : undefined} onpointerenter={(event) => input().pointerEnter(event)} onpointerleave={(event) => {if (!(event.relatedTarget instanceof Node) || !event.currentTarget.closest(".identity")?.contains(event.relatedTarget)) input().leave(event);}} onpointerdown={(event) => input().down(event)} onpointermove={(event) => input().move(event)} onpointerup={() => input().end()} onpointercancel={() => input().cancel()} onfocus={(event) => input().focus(event)} onblur={(event) => input().leave(event)}>
      <span class="item-title" class:marked>{#if marked}<FeltAvatar {owner} size={40} role="mini" class="rail-avatar" />{/if}<span class="item-name">{title}</span></span>
      <ConversationSignalMark {signal} {conversationId} />
    </a>
  </div>
  <TicketGroups {groups} {selectedTicketId} {ticketHref} {onTicket} {onWorkerHover} {onLeave} />
</section>
</div>
<style>
  /* Each Manager is a bubble: the old sidebar colour, 12px corners, 8px from the next. The fill
     is drawn under the rail's selection and hover fills (which live in the list's own layer),
     so they show on it. The card owns both layers so its motion carries the fill. */
  .manager-card-slot { min-width:0; }
  .manager-card::before { content:""; position:absolute; inset:0; z-index:-2; border-radius:var(--rail-bubble-radius); background:var(--rail-bubble-fill); pointer-events:none; }
  /* With the sidebar hidden (BoardRoute) the bubble does what the top card does: its fill
     narrows into the sidebar button and fades, and what it holds fades out. */
  .manager-card::before { transition:right var(--motion-slow) var(--motion-ease), background-color var(--motion-slow) var(--motion-ease); }
  :global(.board-workspace-shell--rail-hidden) .manager-card::before { right:calc(100% - var(--stage-chip-width)); background-color:transparent; }
  /* The words leave before the narrowing fill reaches them, and return once it has opened. */
  .manager-card > :global(*) { transition:opacity var(--motion-base) var(--motion-ease) var(--motion-fast); }
  :global(.board-workspace-shell--rail-hidden) .manager-card > :global(*) { opacity:0; transition:opacity var(--motion-fast) var(--motion-ease); }
  :global(.manager-card-slot) + .manager-card-slot { margin-top:var(--rail-block-gap); }
  /* Every Manager, the Chief included, is one block with the same parts in the same order:
     its header (the name alone, as one fill), then its Tickets as one list ordered by mark.
     The header's fill runs the bubble's full width and meets its top: the bubble's 12px corners
     at the top, 8px at the bottom over the list, 12px all round when the card shows no rows.
     Its name keeps the rows' left edge (the 4px inset plus --rail-pad). Row fills stand 4px
     inside the bubble. */
  /* The bubble holds its last row about 14px from its bottom edge (owner): the fills' 4px inset
     plus 6px. A card with no rows ends at its header. Animate that padding as Focus changes. */
  @property --rail-focus-ticket-padding { syntax:"<length>"; inherits:false; initial-value:10px; }
  .manager-card { box-sizing:border-box; position:relative; display:flex; flex-direction:column; padding:0 var(--rail-bubble-pad) var(--rail-focus-ticket-padding); border:0; isolation:isolate; z-index:1; transition:--rail-focus-ticket-padding var(--motion-slow) var(--motion-ease); }
  .manager-card.bare { --rail-focus-ticket-padding:0px; }
  .identity { position:relative; z-index:1; box-sizing:border-box; display:flex; flex-direction:column; margin:0 calc(-1 * var(--rail-bubble-pad)); padding:var(--rail-head-pad) calc(var(--rail-bubble-pad) + var(--rail-pad)); border-radius:var(--rail-bubble-radius) var(--rail-bubble-radius) var(--radius-md) var(--radius-md); cursor:pointer; }
  .manager-card.bare .identity { border-radius:var(--rail-bubble-radius); }
  /* The name alone: the fill's 8px, the 24px line, 8px again, so one line is 40px. */
  .item-head { position:relative; display:grid; grid-template-columns:minmax(0,1fr) var(--rail-mark-column); align-items:start; width:100%; min-height:var(--rail-title-line); padding:0; border:0; background:none; color:inherit; text-decoration:none; text-align:left; font:inherit; cursor:pointer; -webkit-touch-callout:none; }
  .item-head > :global(.conversation-signal-marks) { grid-column:2; justify-self:end; align-self:start; height:var(--rail-title-line); }
  /* The name leads the block by size and weight (18/600 on a 24px line) and wraps in full.
     It rests dim unless it needs the person (an unread message for them); the pointer on its
     header, keyboard focus on it, or its own page open brings it to full brightness. */
  .item-title { grid-column:1; min-width:0; overflow-wrap:anywhere; font-size:var(--type-rail-title); font-weight:var(--weight-title); line-height:var(--rail-title-line); letter-spacing:-0.014em; color:var(--rail-tone-title); transition:color var(--motion-fast) var(--motion-ease); }
  /* The avatar (Felt 2): 40 px before the name, centred on the header, which grows to 52 px
     (6 px above and below). A wrapped name stays in its own column, clear of the avatar. */
  .identity.marked { padding-block:var(--button-gap); }
  .identity.marked .item-head { min-height:var(--page-ring-size); align-items:center; }
  .identity.marked .item-head > :global(.conversation-signal-marks) { align-self:center; }
  .item-title.marked { display:grid; grid-template-columns:var(--page-ring-size) minmax(0,1fr); column-gap:var(--space-2); align-items:center; }
  .item-title :global(.rail-avatar) { opacity:.94; transition:opacity var(--motion-base); }
  /* The name and its avatar light together: an unread message for you, the pointer on its
     header, keyboard focus on it, or its own page open. */
  .item-head[data-unread="true"] .item-title, .identity:hover .item-title, .item-head:focus-visible .item-title, .item-head[aria-current="page"] .item-title { color:var(--rail-tone-title-bright); }
  .item-head[data-unread="true"] .item-title :global(.rail-avatar), .identity:is(:hover, :focus-within) .item-title :global(.rail-avatar), .item-head[aria-current="page"] .item-title :global(.rail-avatar) { opacity:1; }
  @media (prefers-reduced-motion: reduce) { .item-title :global(.rail-avatar) { transition:none; } }
  /* A Manager's name is bright under staging's condition alone: an unread message for you, the
     pointer on its header, or its own page open. Being inside it (one of its items open) has
     no mark of its own: only the open item is lit (owner). */
  /* Marks in the card's colour (owner). The marks that need you (the dot, your Review icon, Paired)
     take the card's colour at its fill step, and its light step on a row or header pointed at,
     focused or open (DESIGN.md, "Colour steps"). Every spinner in the card is grey, the card's own
     and its Tickets'. Errored stays red and an agent's Review icon grey. A card whose colour is not
     known yet keeps the accent. */
  .manager-card { --rail-mark-yours-shown:var(--rail-mark-yours, var(--accent-bright)); }
  .manager-card :global(.worker-row:is(:hover, :focus-visible, [aria-current="page"])), .identity:hover, .item-head:is(:focus-visible, [aria-current="page"]) { --rail-mark-yours-shown:var(--rail-mark-yours-lit, var(--accent-bright)); }
  .manager-card :global(.stage-mark--current-running) { border-color:var(--border-color); border-top-color:var(--tone-tertiary); border-right-color:var(--tone-tertiary); }
  :global(.approved-rail .workspace-ticket-bucket .worker-row.rail-moving), :global(.approved-rail .manager-card.rail-moving) { position:relative; z-index:1; transition:none; background:none; outline:none; }
  :global(.approved-rail .manager-card.rail-moving:where(.selected)) { z-index:2; }
  :global(.approved-rail .rail-travelling), :global(.approved-rail .workspace-ticket-bucket .worker-row.rail-travelling) { z-index:2; }
  :global(.approved-rail .manager-card.rail-travelling-card) { z-index:3; }
  :global(.approved-rail .stage-mark.rail-moving) { background:transparent; outline:none; }
  @media (prefers-reduced-motion:reduce) { :global(.approved-rail *) { transition:none!important; animation:none!important; } .manager-card::before { transition:none; } }
  a:focus-visible { outline:none; }
</style>
