<script lang="ts">
  /** A Ticket the agent created in this chat: "Ticket created" and its title, one item that
   *  stands where the tool calls stand and opens the Ticket. A hover that rests 400 ms shows
   *  the same card as the Ticket's row in the workspace, on the product's menu surface.
   *
   *  The row records the Ticket's ID and the title it was created with. The Ticket itself
   *  is read, so the line follows a rename. A deleted Ticket keeps the recorded title, is
   *  no longer a link and has no card. */
  import { createQuery } from "@tanstack/svelte-query";
  import { onDestroy } from "svelte";
  import { PlannerFetchError } from "../../lib/api";
  import { selectedRecap } from "../../lib/navigation/views/recap.svelte";
  import { selectedTicket } from "../../lib/navigation/views/ticket.svelte";
  import { queries } from "../../lib/queryCatalogue";
  import { workspaceAddress } from "../../lib/workspaceAddress";
  import { createRailHoverController, listenForUserScroll, railPreview, RAIL_HOVER_ENTER_MS } from "../../lib/workspaceRailInteraction";
  import WorkspaceRailHover from "../WorkspaceRailHover.svelte";
  import ConversationItem from "./items/ConversationItem.svelte";

  let { ticketId, title }: { ticketId: string; title: string } = $props();

  /** How long a pointer rests on the line before its card shows (the design's .preview). */
  const PREVIEW_DELAY_MS = 400;

  const ticket = createQuery(() => ({ ...queries.workspaceTicket(ticketId), retry: false }));
  let deleted = $derived(ticket.error instanceof PlannerFetchError && ticket.error.status === 404);
  let name = $derived(deleted ? title : ticket.data?.title ?? title);

  let line = $state<HTMLElement | null>(null);
  let card = $state<HTMLDivElement | null>(null);
  let pointed = $state(false);
  let opened = $state(false);
  let instant = $state(false);
  const hover = createRailHoverController<HTMLElement>(
    (target, immediate) => { line = target; instant = immediate; pointed = true; opened = true; },
    () => { pointed = false; },
  );
  // The rail's controller waits its own enter delay; the line waits the rest of 400 ms first.
  // Once the card is up, coming back to the line keeps it without a second wait.
  let resting: ReturnType<typeof setTimeout> | undefined;
  const preview = {
    show: (target: HTMLElement, immediate: boolean) => {
      clearTimeout(resting);
      if (immediate || pointed) hover.enter(target, immediate);
      else resting = setTimeout(() => hover.enter(target), Math.max(0, PREVIEW_DELAY_MS - RAIL_HOVER_ENTER_MS));
    },
    leave: () => { clearTimeout(resting); hover.leave(); },
  };
  onDestroy(() => { clearTimeout(resting); hover.dispose(); });
  let row = $state<HTMLElement | null>(null);
  $effect(() => {
    if (!row || deleted) return;
    const action = railPreview(row, preview);
    return () => action.destroy();
  });
  const facts = selectedTicket(() => (pointed && !deleted ? ticketId : null));
  const recap = selectedRecap(() => facts.current?.recap_reference, () => pointed);
  let worker = $derived(facts.current && recap.body !== undefined ? { ...facts.current, recap: recap.body } : facts.current);
  let visible = $derived(pointed && !deleted && worker !== null);

  // As on the workspace's page rows: an outside press or the person's own scrolling closes it.
  $effect(() => {
    if (!visible) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!card?.contains(target) && !line?.contains(target)) preview.leave();
    };
    window.addEventListener("pointerdown", outside);
    const stopScroll = listenForUserScroll(window, (event) => {
      const target = event.target as Node | null;
      if (card?.contains(target) || (event.type === "keydown" && line?.contains(target))) return;
      preview.leave();
    });
    return () => { window.removeEventListener("pointerdown", outside); stopScroll(); };
  });
</script>

{#if deleted}
  <ConversationItem icon="ticket" label="Ticket deleted" preview={name} data-conversation-row="ticket_created" />
{:else}
  <ConversationItem icon="ticket" label="Ticket created" preview={name} href={workspaceAddress({ kind: "ticket", id: ticketId })}
    bind:element={row} data-conversation-row="ticket_created" />
{/if}
{#if opened && !deleted}
  <div class="cv-ticket-preview">
    <WorkspaceRailHover bind:element={card} {visible} {instant} target={line} rail={line} title={name} kicker="Worker"
      {worker} recapTarget={{ kind: "ticket", id: ticketId }} onKeepOpen={() => hover.keepOpen()} onLeave={() => preview.leave()} />
  </div>
{/if}

<style>
  /* The card stands in the top layer; this box only gives it the product's menu surface. */
  .cv-ticket-preview { display: contents; }
  .cv-ticket-preview :global(.rail-hover-panel) {
    border: 1px solid var(--cv-surface-edge);
    border-radius: var(--cv-surface-radius);
    background: var(--cv-surface);
    box-shadow: var(--cv-shadow-float);
  }
</style>
