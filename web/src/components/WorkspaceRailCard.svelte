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
  import type { AvatarCharacter } from "../../../server/managers/logic/avatar";
  import { printScene } from "../lib/sidebarScene";
  import { sidebarHeader } from "../lib/sidebarHeader";
  import { fade } from "svelte/transition";
  import { springProgress } from "../lib/motion/springs";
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
  const large = $derived(railFocus.setting === 0);
  let character = $state<AvatarCharacter>();
  const family = $derived(colour ?? "colour-steel");
  function sceneFade(node: HTMLElement) {
    const spring = springProgress("move");
    return fade(node, { duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : spring.duration, easing: spring.easing });
  }
  const owner = $derived(chief ? { kind: "chief" as const } : { kind: "manager" as const, id });
  let pointed = $state(false);
  let focused = $state(false);
  const lit = $derived(selected || pointed || focused || signal?.message_for_owner === true);

  // A card that shows no rows (Managers only, Focus with nothing left, or no Tickets) is its header alone.
  let bare = $derived(focusVisibleGroups(groups, railFocus.setting).length === 0);
  // The header's preview input. Each Ticket row's input lives in TicketGroups.
  const head = createRailPreviewInput((target, immediate) => onHover(target, immediate), () => onLeave());
  const input = () => head;
  onDestroy(() => head.dispose());
</script>
<div class="manager-card-slot">
<section use:navigationScrollWindow={{window:navigationWindow,pageRestoration:scrollCoordinator ? {coordinator:scrollCoordinator,priority:'card',publicationId:scrollPublicationId,members:groups.flatMap(group=>group.cards.map(ticket=>ticket.id))} : undefined,activate:()=>navigation?.owner.prioritizeWindow(navigationWindow?.request),selector:'[data-ticket-id]',key:node=>node.dataset.ticketId ?? '',move:onWindow}} role="presentation" data-rail-motion={`card:${id}`} class="manager-card" data-avatar-gaze class:chief class:selected class:bare data-manager={chief ? undefined : id} style:--rail-mark-yours={colour ? colourStep(colour, "fill") : null} style:--rail-mark-yours-lit={colour ? colourStep(colour, "light") : null}>
  <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
  <div class="identity" use:sidebarHeader={{large, marked: !!colour, title}} onclick={(event) => { if (!(event.target as HTMLElement).closest('button, a')) { const head = event.currentTarget.querySelector<HTMLElement>('.item-head'); head?.click(); } }} onpointerenter={(event) => { pointed = true; if (!suppressBackgroundPreview) input().pointerEnter(event); }} onpointerleave={(event) => { pointed = false; input().leave(event); }} onpointerdown={(event) => { if (!(event.target as HTMLElement).closest('button, a')) input().down(event); }} onpointermove={(event) => input().move(event)} onpointerup={() => input().end()} onpointercancel={() => input().cancel()}>
    <a class="item-head" class:lit class:marked={!!colour} {href} draggable="false" data-unread={signal?.message_for_owner === true} onclick={(event) => { if (!opensInPlace(event)) return; event.preventDefault(); if (input().click(event)) onSelect(); }} onkeydown={spaceOpensRow} aria-current={selected ? "page" : undefined} data-chief-destination={chief ? "" : undefined} onpointerenter={(event) => input().pointerEnter(event)} onpointerleave={(event) => {if (!(event.relatedTarget instanceof Node) || !event.currentTarget.closest(".identity")?.contains(event.relatedTarget)) input().leave(event);}} onpointerdown={(event) => input().down(event)} onpointermove={(event) => input().move(event)} onpointerup={() => input().end()} onpointercancel={() => input().cancel()} onfocus={(event) => { focused = true; input().focus(event); }} onblur={(event) => { focused = false; input().leave(event); }}>
      {#if large}
        <span class="dye" aria-hidden="true" transition:sceneFade data-fill={selected ? 2 : pointed || focused ? 1 : 0}
          style:--paint={colourStep(family, "lit")} style:--art-color={colourStep(family,"light")}
          style:--art-deep={colourStep(family,"deep")} style:--art-ink={colourStep(family,"fill")}>
          <span class="illustration" use:printScene={character}></span>
        </span>
      {/if}
      <span class="item-title">
        {#if colour}<FeltAvatar {owner} onPaint={(next) => character = next} size={large ? 104 : 52} role="mini" markStep={lit ? "lit" : "rest"} class="rail-avatar" />{/if}
        <span class="item-name">{title}</span>
      </span>
      <span class="signal"><ConversationSignalMark {signal} {conversationId} /></span>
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
  :global(.manager-card-slot) + .manager-card-slot { margin-top:var(--rail-block-gap); }
  .manager-card { box-sizing:border-box; position:relative; display:flex; flex-direction:column; padding:0 var(--rail-bubble-pad) var(--rail-bubble-pad); border:0; isolation:isolate; z-index:1; transition:padding-bottom var(--spring-move-duration) var(--spring-ease); }
  .manager-card.bare { padding-bottom:0; }
  .identity { container-type:size; position:relative; z-index:1; margin:0 calc(-1 * var(--rail-bubble-pad)) var(--rail-bubble-pad); min-height:60px; overflow:clip; border-radius:var(--rail-bubble-radius) var(--rail-bubble-radius) var(--radius-md) var(--radius-md); transition:margin-bottom var(--spring-move-duration) var(--spring-ease); }
  .manager-card.bare .identity { margin-bottom:0; border-radius:var(--rail-bubble-radius); }
  .item-head { position:absolute; inset:0; display:block; color:inherit; text-decoration:none; cursor:pointer; -webkit-touch-callout:none; }
  .dye { position:absolute; inset:0; pointer-events:none; }
  .item-head:not(.marked) { left:var(--space-3); }
  .item-title :global(.rail-avatar),.item-name,.signal {position:absolute;top:0;left:0;transform-origin:0 0;pointer-events:none}
  .item-title :global(.rail-avatar) {width:104px; height:104px; opacity:.94;transition:opacity var(--spring-state-duration) var(--spring-ease)}
  .lit :global(.rail-avatar) {opacity:1}
  .item-name {font-size:var(--type-rail-title);font-weight:var(--weight-title);line-height:var(--rail-title-line);letter-spacing:-.014em;overflow-wrap:break-word;color:var(--rail-tone-title);transition:color var(--spring-state-duration) var(--spring-ease)}
  /* On narrow cards, pass around the portrait before the name moves underneath it. */
  .item-name:global([data-bend]) {
    --drop:clamp(0px, (100cqh - 60px) * 74 / 68, 74px);
    transform:translate(min(calc(72px + var(--drop) * .18), calc(12px + (74px - var(--drop)) * 4)), calc(18px + var(--drop)));
  }
  .lit .item-name {color:var(--rail-tone-title-bright)}
  .signal {display:flex;justify-content:flex-end;align-items:center;width:var(--rail-mark-column);height:var(--rail-title-line)}
  .illustration{display:block;position:absolute;inset:0 0 auto;height:var(--art-height,100%);overflow:hidden;--shadow:var(--stage-ground)}
  .illustration :global(svg){mask-image:var(--print-mask,none);display:block;width:100%;height:100%;opacity:.64;transition:opacity var(--spring-move-duration) var(--spring-ease)}
  .illustration:after{content:'';position:absolute;inset:0;background-image:var(--grain);background-size:120px;opacity:.13;mix-blend-mode:soft-light;transition:opacity var(--spring-move-duration) var(--spring-ease)}
  .illustration :global(.drift),.illustration :global(.plume){transition:transform var(--spring-move-duration) var(--spring-ease)}
  .illustration :global(.plume){transform:translateY(5px)}
  [data-fill]:not([data-fill="0"]) .illustration :global(.drift){transform:translate(-9px,2px)}
  [data-fill]:not([data-fill="0"]) .illustration :global(.plume){transform:none}
  @property --scene-depth{syntax:"<color>";inherits:false;initial-value:transparent}
  @property --scene-dusk{syntax:"<color>";inherits:false;initial-value:transparent}
  @property --scene-mid{syntax:"<color>";inherits:false;initial-value:transparent}
  @property --scene-ink{syntax:"<color>";inherits:false;initial-value:transparent}
  @property --scene-gleam{syntax:"<color>";inherits:false;initial-value:transparent}
  @property --scene-honey{syntax:"<color>";inherits:false;initial-value:transparent}
  @property --scene-cream{syntax:"<color>";inherits:false;initial-value:transparent}
  @property --scene-coral{syntax:"<color>";inherits:false;initial-value:transparent}
  @property --scene-aqua{syntax:"<color>";inherits:false;initial-value:transparent}
  .illustration{
   --depth:var(--scene-depth);
   --dusk:var(--scene-dusk);
   --mid:var(--scene-mid);
   --ink:var(--scene-ink);
   --gleam:var(--scene-gleam);
   --honey:var(--scene-honey);
   --cream:var(--scene-cream);
   --coral:var(--scene-coral);
   --aqua:var(--scene-aqua);
   transition-property:background-color,opacity,--scene-depth,--scene-dusk,--scene-mid,--scene-ink,--scene-gleam,--scene-honey,--scene-cream,--scene-coral,--scene-aqua;transition-timing-function:var(--spring-ease);transition-duration:var(--spring-move-duration);
  }

  .illustration{
   --scene-depth:var(--surface-recessed);--scene-dusk:var(--surface-1);--scene-mid:var(--surface-raised);
   --scene-ink:var(--tone-faint);--scene-gleam:var(--tone-tertiary);--scene-honey:var(--tone-secondary);
   --scene-cream:var(--tone-tertiary);--scene-coral:var(--tone-faint);--scene-aqua:var(--surface-input);
  }
  [data-fill="1"] .illustration{
   --mist:color-mix(in srgb,var(--art-color) 45%,var(--tone-faint));
   --scene-honey:var(--mist);--scene-coral:var(--mist);--scene-gleam:var(--mist);
   --scene-ink:color-mix(in srgb,var(--art-color) 25%,var(--surface-raised));--scene-aqua:var(--scene-ink);
   background-color:color-mix(in srgb,var(--paint) 28%,transparent);
  }
  [data-fill="1"] .illustration :global(svg){opacity:.82}
  [data-fill="2"] .illustration{
   --mist:color-mix(in srgb,var(--art-color) 76%,var(--tone-secondary));
   --scene-honey:var(--mist);--scene-coral:var(--mist);--scene-gleam:var(--mist);
   --scene-depth:color-mix(in srgb,var(--art-deep) 64%,var(--surface-recessed));
   --scene-dusk:var(--art-deep);
   --scene-ink:color-mix(in srgb,var(--art-ink) 65%,var(--tone-faint));
   --scene-aqua:var(--scene-ink);--scene-cream:color-mix(in srgb,var(--tone-primary) 70%,var(--art-color));
   background-color:color-mix(in srgb,var(--paint) 64%,transparent);
  }
  [data-fill="2"] .illustration :global(svg){opacity:.90}
  [data-fill="2"] .illustration:after{opacity:.20}
  @media (prefers-reduced-motion:reduce) { .illustration:after { transition:none; } }
  /* Marks in the card's colour (owner). The marks that need you (the dot, your Review icon, Paired)
     take the card's colour at its fill step, and its light step on a row or header pointed at,
     focused or open (DESIGN.md, "Colour steps"). Every spinner in the card is grey, the card's own
     and its Tickets'. Errored stays red and an agent's Review icon grey. A card whose colour is not
     known yet keeps the accent. */
  .manager-card { --rail-mark-yours-shown:var(--rail-mark-yours, var(--accent-bright)); }
  .identity:hover, .item-head:is(:focus-visible, [aria-current="page"]) { --rail-mark-yours-shown:var(--rail-mark-yours-lit, var(--accent-bright)); }
  .item-head :global(.stage-mark--current-running) { border-color:var(--border-color); border-top-color:var(--tone-tertiary); border-right-color:var(--tone-tertiary); }
  :global(.approved-rail .workspace-ticket-bucket .worker-row.rail-moving), :global(.approved-rail .manager-card.rail-moving) { position:relative; z-index:1; transition:none; background:none; outline:none; }
  :global(.approved-rail .manager-card.rail-moving:where(.selected)) { z-index:2; }
  :global(.approved-rail .rail-travelling), :global(.approved-rail .workspace-ticket-bucket .worker-row.rail-travelling) { z-index:2; }
  :global(.approved-rail .manager-card.rail-travelling-card) { z-index:3; }
  :global(.approved-rail .stage-mark.rail-moving) { background:transparent; outline:none; }
  @media (prefers-reduced-motion:reduce) { :global(.approved-rail *) { transition:none!important; animation:none!important; } .manager-card::before { transition:none; } }
  a:focus-visible { outline:none; }
</style>
