<script lang="ts">
  /* The Ticket groups of a Manager or the Chief in the sidebar card (owner). It owns the groups'
     Focus rule, their headings, their rows and the rows' preview input. The Tickets card of a
     Manager or Chief page has its own component (ManagerChildren) and never follows Focus. It
     draws no wrapper, so each group stays a direct child of its host. */
  import { onDestroy } from "svelte";
  import { slide } from "svelte/transition";
  import { springProgress } from "../lib/motion/springs";
  import { railFocus, focusVisibleGroups, focusSlideMs } from "../lib/railFocus.svelte";
  import { createRailPreviewInput, opensInPlace, spaceOpensRow } from "../lib/workspaceRailInteraction";
  import { WORK_ITEM_TICKET_GROUPS, type WorkItemTicketFacts } from "../lib/workItemPresentation";
  import WorkerRow from "./WorkerRow.svelte";

  type Group = { key: string; label: string; cards: WorkItemTicketFacts[] };
  let { id, groups, selectedTicketId = null, ticketHref, onTicket = undefined, onWorkerHover, onLeave }: {
    /** The host's identity, which keys the rail's motion. */
    id: string;
    groups: Group[];
    selectedTicketId?: string | null;
    /** The address of a Ticket's page. Each row is a link to it. */
    ticketHref: (id: string) => string;
    onTicket?: (id: string) => void;
    onWorkerHover?: (target: HTMLElement, ticket: WorkItemTicketFacts, immediate?: boolean) => void;
    onLeave: () => void;
  } = $props();

  const attentionKeys = new Set(WORK_ITEM_TICKET_GROUPS.filter((group) => group.attention).map((group) => group.key as string));
  // Hidden rails have no measurable height. Svelte's slide reads "auto" as NaN there.
  function groupSlide(node: HTMLElement) {
    const duration = focusSlideMs();
    if (!duration || !node.getClientRects().length || !Number.isFinite(parseFloat(getComputedStyle(node).height))) return { duration: 0 };
    return slide(node, { duration, easing: springProgress("move").easing });
  }
  const inputs = new Map<string, ReturnType<typeof createRailPreviewInput>>();
  function input(ticket: WorkItemTicketFacts) {
    let controller = inputs.get(ticket.id);
    if (!controller) {
      controller = createRailPreviewInput((target, immediate) => {
        const fresh = groups.flatMap((group) => group.cards).find((row) => row.id === ticket.id);
        if (fresh) onWorkerHover?.(target, fresh, immediate);
      }, () => onLeave());
      inputs.set(ticket.id, controller);
    }
    return controller;
  }
  $effect(() => {
    const present = new Set(groups.flatMap((group) => group.cards.map((ticket) => ticket.id)));
    for (const [key, controller] of inputs) if (!present.has(key)) { controller.dispose(); inputs.delete(key); }
  });
  onDestroy(() => { for (const controller of inputs.values()) controller.dispose(); });
</script>

{#each focusVisibleGroups(groups, railFocus.setting) as group (group.key)}
  <!-- Every group is named over its rows in one quiet heading (no count).
       A heading never outranks its rows: the rows that need the person are the bright ones. -->
  <div class="bucket workspace-ticket-bucket" transition:groupSlide data-bucket-key={group.key} data-tone={attentionKeys.has(group.key) ? "attention" : "quiet"}>
    <div class="bucket-label" data-rail-motion={`heading:${id}:${group.key}`}>{group.label}</div>
    {#each group.cards as ticket (ticket.id)}
      <WorkerRow agentHold={ticket} approval={ticket.awaiting_approval ? "owner" : ticket.awaiting_agent_approval ? "agent" : null} machineId={ticket.machine_id} locale={ticket.locale} title={ticket.title} signal={ticket.conversation_signal} conversationId={ticket.conversation_id} class="worker-row" active={ticket.id === selectedTicketId} quiet={ticket.stage === "done"}
        data-ticket-id={ticket.id} data-unread={ticket.conversation_signal?.message_for_owner === true} data-ticket-stage={ticket.stage} data-ticket-status={ticket.ticket_status} aria-current={ticket.id === selectedTicketId ? "page" : undefined} data-rail-motion={`row:${ticket.id}`}
        href={ticketHref(ticket.id)} draggable="false" onkeydown={spaceOpensRow}
        onclick={(event: MouseEvent) => { if (!opensInPlace(event)) return; event.preventDefault(); if (input(ticket).click(event)) onTicket?.(ticket.id); }}
        onpointerenter={(event: PointerEvent) => { event.stopPropagation(); input(ticket).pointerEnter(event); }} onpointerleave={(event: PointerEvent) => input(ticket).leave(event)} onpointerdown={(event: PointerEvent) => input(ticket).down(event)} onpointermove={(event: PointerEvent) => input(ticket).move(event)} onpointerup={() => input(ticket).end()} onpointercancel={() => input(ticket).cancel()} onfocus={(event: FocusEvent) => input(ticket).focus(event)} onblur={(event: FocusEvent) => input(ticket).leave(event)} />
    {/each}
  </div>
{/each}
<style>
  /* Headings and rows sit above the rail's selection and hover fills. */
  .bucket-label, .bucket :global(.worker-row) { position:relative; z-index:1; }
  /* A held row shows its preview, not the phone browser's own link popup. */
  .bucket :global(.worker-row) { -webkit-touch-callout:none; }
  /* A quiet group's working mark rests in the quiet tone. */
  .bucket[data-tone="quiet"] :global(.stage-mark--current-running) { border-color:var(--border-color); border-top-color:var(--tone-tertiary); border-right-color:var(--tone-tertiary); }
</style>
