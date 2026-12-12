<script lang="ts">
  import { navigationApplication } from "../lib/navigation/application.svelte";
  const navigation=navigationApplication();
  import { navigationScrollWindow } from "../lib/navigation/views/scrollWindow";
  import type { ViewWindow } from "../lib/navigation/contracts";
  import type { ScrollWindowCoordinator } from "../lib/navigation/views/scrollWindowRestoration";
  import { onDestroy } from "svelte";
  import { createRailPreviewInput } from "../lib/workspaceRailInteraction";
  import { railFocus } from "../lib/railFocus.svelte";
  import type { WorkspaceTicketGroup } from "../lib/workspaceRail";
  import type { WorkItemTicketFacts } from "../lib/workItemPresentation";
  import ConversationSignalMark from "./ConversationSignalMark.svelte";
  import type { ConversationSignal } from "../lib/conversationSignal";
  import TicketGroups from "./TicketGroups.svelte";
  import type {HolderHeadline} from "../lib/pageKit/contracts";
  import {headlineTag} from "../lib/pageKit/headlines";
  import {requestBlockScroll} from "../lib/pageKit/blockScroll.svelte";
  import {workspaceAddress} from "../lib/workspaceAddress";
  import ManagerEyebrow from "./ManagerEyebrow.svelte";
  let { headline = null, onHeadlineNavigate, suppressBackgroundPreview=false, scrollCoordinator=undefined, scrollPublicationId=null, navigationWindow=undefined, onWindow=()=>undefined, id, title, project = null, chief = false, signal = undefined, conversationId = null, selected, selectedTicketId, groups, busy = false, onSelect, onTicket, onSettle, onHover, onWorkerHover, onLeave }: {
    headline?: HolderHeadline | null; onHeadlineNavigate?: () => void;
    suppressBackgroundPreview?: boolean;
    scrollCoordinator?:ScrollWindowCoordinator;scrollPublicationId?:number|null;
    navigationWindow?:ViewWindow;onWindow?:(anchor:string,direction:'before'|'after')=>void;
    id: string; title: string; project?: string | null; chief?: boolean; signal?: Partial<ConversationSignal>; conversationId?: string | null; selected: boolean;
    selectedTicketId: string | null; groups: WorkspaceTicketGroup[]; busy?: boolean;
    onSelect: () => void; onTicket: (id: string) => void; onSettle: () => void;
    onHover: (target: HTMLElement, immediate?: boolean, focusTarget?: HTMLElement) => void; onWorkerHover: (target: HTMLElement, ticket: WorkItemTicketFacts, immediate?: boolean) => void; onLeave: () => void;
  } = $props();
  let tag = $derived(headlineTag(headline));
  let managersOnly = $derived(railFocus.setting === 2);
  // The tag opens the holder's own page at its headline block.
  function openHeadline(): void {
    if (!headline) return;
    onHeadlineNavigate?.();
    requestBlockScroll(`holder:${chief ? "chief" : "manager"}:${chief ? "chief" : id}`, headline.block.id);
    window.location.hash = workspaceAddress(chief ? {kind:"chief"} : {kind:"manager",id});
  }
  // The header's preview input. Each Ticket row's input lives in TicketGroups.
  const head = createRailPreviewInput((target, immediate) => onHover(target, immediate), () => onLeave());
  const input = () => head;
  onDestroy(() => head.dispose());
</script>
<div class="manager-card-slot">
<section use:navigationScrollWindow={{window:navigationWindow,pageRestoration:scrollCoordinator ? {coordinator:scrollCoordinator,priority:'card',publicationId:scrollPublicationId,members:groups.flatMap(group=>group.cards.map(ticket=>ticket.id))} : undefined,activate:()=>navigation?.owner.prioritizeWindow(navigationWindow?.request),selector:'[data-ticket-id]',key:node=>node.dataset.ticketId ?? '',move:onWindow}} role="presentation" data-rail-motion={`card:${id}`} class="manager-card" data-headline-status={tag?.status} class:chief class:selected class:has-tickets={!managersOnly && groups.length > 0} class:managers-only={managersOnly} style:--rail-ticket-padding={groups.length ? "var(--rail-focus-ticket-padding, 6px)" : undefined} data-manager={chief ? undefined : id}>
  <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
  <div class="identity" onclick={(event) => { if (!(event.target as HTMLElement).closest('button, a')) { const head = event.currentTarget.querySelector<HTMLButtonElement>('.item-head'); head?.click(); } }} onpointerenter={(event) => { if (!suppressBackgroundPreview) input().pointerEnter(event); }} onpointerleave={(event) => input().leave(event)} onpointerdown={(event) => { if (!(event.target as HTMLElement).closest('button')) input().down(event); }} onpointermove={(event) => input().move(event)} onpointerup={() => input().end()} onpointercancel={() => input().cancel()}>
    <ManagerEyebrow {project} {title} {chief} rail {busy} {onSettle} {headline} onHeadlineFocus={(event)=>onHover((event.currentTarget as HTMLElement).closest('.identity') as HTMLElement,true,event.currentTarget as HTMLElement)} onHeadlineBlur={(event)=>{if(!(event.relatedTarget instanceof Node)||!(event.currentTarget as HTMLElement).closest('.identity')?.contains(event.relatedTarget))onLeave();}} onHeadline={openHeadline}/>
    <button type="button" class="item-head" data-unread={signal?.message_for_owner === true} onclick={(event) => { if (input().click(event)) onSelect(); }} aria-current={selected ? "page" : undefined} data-chief-destination={chief ? "" : undefined} onpointerenter={(event) => input().pointerEnter(event)} onpointerleave={(event) => {if (!(event.relatedTarget instanceof Node) || !event.currentTarget.closest(".identity")?.contains(event.relatedTarget)) input().leave(event);}} onpointerdown={(event) => input().down(event)} onpointermove={(event) => input().move(event)} onpointerup={() => input().end()} onpointercancel={() => input().cancel()} onfocus={(event) => input().focus(event)} onblur={(event) => input().leave(event)}>
      <span class="item-title">{title}</span>
      <ConversationSignalMark {signal} {conversationId} />
    </button>
  </div>
  <TicketGroups {id} {groups} {selectedTicketId} {onTicket} {onWorkerHover} {onLeave} />
</section>
</div>
<style>
  /* Each Manager is a bubble: the old sidebar colour, 12px corners, 8px from the next. The fill
     is drawn under the rail's selection and hover fills (which live in the list's own layer),
     so they show on it. The card owns both layers so its motion carries the fill. */
  .manager-card-slot { min-width:0; }
  :global(.manager-card-slot) + .manager-card-slot { border-top:1px solid var(--border-color); padding-top:var(--space-1); }
  .manager-card.selected .item-title { color:var(--accent-bright); }
  @media (max-width:720px) {
    .manager-card-slot { --rail-row-height:38px; --rail-row-pad-top:9px; --rail-row-pad-bottom:9px; --rail-bubble-fill:var(--surface-2); --type-rail-title:18px; --type-row:14px; }
    :global(.manager-card-slot) + .manager-card-slot { border:0; padding-top:0; }
  }
  .manager-card::before { content:""; position:absolute; inset:0; z-index:-2; border-radius:var(--rail-bubble-radius); background:var(--rail-bubble-fill); pointer-events:none; }
  /* With the sidebar hidden (BoardRoute) the bubble does what the top card does: its fill
     narrows into the sidebar button and fades, and what it holds fades out. */
  .manager-card::before { transition:right var(--motion-slow) var(--motion-ease), background-color var(--motion-slow) var(--motion-ease); }
  :global(.board-workspace-shell--rail-hidden) .manager-card::before { right:calc(100% - var(--stage-chip-width)); background-color:transparent; }
  /* The words leave before the narrowing fill reaches them, and return once it has opened. */
  .manager-card > :global(*) { transition:opacity var(--motion-base) var(--motion-ease) var(--motion-fast); }
  :global(.board-workspace-shell--rail-hidden) .manager-card > :global(*), :global(.board-workspace-shell--rail-hidden) .manager-card[data-headline-status]::after { opacity:0; transition:opacity var(--motion-fast) var(--motion-ease); }
  /* Only the status haze leaves during header interaction or selection. The bubble stays
     below it, and the rail's existing fills stay above it. */
  .manager-card[data-headline-status]::after { content:""; position:absolute; inset:0; z-index:-1; border-radius:var(--rail-bubble-radius); pointer-events:none; opacity:1; transition:opacity var(--motion-base) var(--motion-ease); }
  .manager-card[data-headline-status=bad]::after { background:linear-gradient(color-mix(in srgb,var(--accent-error) 9%,transparent),transparent 70px); }
  .manager-card[data-headline-status=attention]::after { background:linear-gradient(color-mix(in srgb,var(--accent-attention) 9%,transparent),transparent 70px); }
  .manager-card[data-headline-status=good]::after { background:linear-gradient(color-mix(in srgb,var(--accent-done) 7%,transparent),transparent 70px); }
  .manager-card:is(:has(.identity:hover, .identity:focus-within), .selected)::after { opacity:0; }
  :global(.manager-card-slot) + .manager-card-slot { margin-top:var(--rail-block-gap); }
  /* Every Manager, the Chief included, is one block with the same parts in the same order:
     its header (the project eyebrow directly over the name, as one fill), then its
     Tickets in headed groups. Every fill spans the block, which spans the column less
     --rail-edge on each side; every text stands --rail-pad inside its fill. */
  /* The bubble holds its words the same distance from all four edges (about 14px of clear space,
     owner: the last rows sat 8px from the bottom while the sides and top had 14): the bottom
     keeps 6px more than the fills' 4px inset, and a header with a project eyebrow 3px more on
     top, where the eyebrow's small line sits higher than the Chief's name. */
  /* Animate only the setting's share of the bottom padding. */
  @property --rail-focus-ticket-padding { syntax:"<length>"; inherits:false; initial-value:6px; }
  .manager-card { box-sizing:border-box; position:relative; display:flex; flex-direction:column; padding:var(--rail-bubble-pad) var(--rail-bubble-pad) calc(var(--rail-bubble-pad) + var(--rail-ticket-padding, 0px)); border:0; isolation:isolate; z-index:1; transition:--rail-focus-ticket-padding var(--motion-slow) var(--motion-ease); }
  .manager-card.managers-only { --rail-focus-ticket-padding:0px; }
  .identity { position:relative; z-index:1; box-sizing:border-box; display:flex; flex-direction:column; padding:var(--rail-head-pad) var(--rail-pad); border-radius:var(--radius-md); cursor:pointer; }
  /* The eyebrow's small line sits higher than a name, so its 3px of room is inside the fill: the fill keeps 4px from the card's top and the words stay where they were. */
  .identity:has(:global(.manager-eyebrow)) { padding-top:calc(var(--rail-head-pad) + 3px); }
  /* The Chief's name alone: the 2px grid nudge puts capitals 11px under the fill's top and the baseline 7px over its bottom. With no nudge both are 9px. */
  .manager-card.chief .identity:not(:has(:global(.manager-eyebrow))) .item-head { top:0; }
  .item-head { position:relative; top:var(--rail-title-nudge); display:grid; grid-template-columns:minmax(0,1fr) var(--rail-mark-column); align-items:start; width:100%; min-height:var(--rail-title-line); padding:0; border:0; background:none; text-align:left; font:inherit; cursor:pointer; }
  .item-head > :global(.conversation-signal-marks) { grid-column:2; justify-self:end; align-self:start; height:var(--rail-title-line); }
  /* The name leads the block by size and weight (18/600 on a 24px line) and wraps in full.
     It rests dim unless it needs the person (an unread message for them); the pointer on its
     header or its own page open brings it to full brightness. */
  .item-title { grid-column:1; min-width:0; overflow-wrap:anywhere; font-size:var(--type-rail-title); font-weight:var(--weight-title); line-height:var(--rail-title-line); letter-spacing:-0.014em; color:var(--rail-tone-title); transition:color var(--motion-fast) var(--motion-ease); }
  .item-head[data-unread="true"] .item-title { color:var(--rail-tone-title-bright); }
  .identity:hover .item-title, .item-head[aria-current="page"] .item-title { color:var(--rail-tone-title-bright); }
  /* A Manager's name is bright under staging's condition alone: an unread message for you, the
     pointer on its header, or its own page open. Being inside it (one of its items open) has
     no mark of its own: only the open item is lit (owner). */
  .item-head :global(.stage-mark--current-running) { border-color:var(--border-color); border-top-color:var(--tone-tertiary); border-right-color:var(--tone-tertiary); }
  :global(.approved-rail .workspace-ticket-bucket .worker-row.rail-moving), :global(.approved-rail .bucket-label.rail-moving), :global(.approved-rail .manager-card.rail-moving) { position:relative; z-index:1; transition:none; background:none; outline:none; }
  :global(.approved-rail .manager-card.rail-moving:where(.selected)) { z-index:2; }
  :global(.approved-rail .rail-travelling), :global(.approved-rail .workspace-ticket-bucket .worker-row.rail-travelling) { z-index:2; }
  :global(.approved-rail .manager-card.rail-travelling-card) { z-index:3; }
  :global(.approved-rail .stage-mark.rail-moving) { background:transparent; outline:none; }
  @media (prefers-reduced-motion:reduce) { :global(.approved-rail *) { transition:none!important; animation:none!important; } .manager-card::before, .manager-card[data-headline-status]::after { transition:none; } }
  button:focus-visible { outline:none; }
</style>
