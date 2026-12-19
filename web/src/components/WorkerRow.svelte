<script lang="ts">
  import TicketMark from "./TicketMark.svelte";
  import type { WorkItemTicketFacts } from "../lib/workItemPresentation";

  let {
    ticket,
    href = null,
    active = false,
    onclick = undefined,
    lead = undefined,
    titleMark = undefined,
    class: extraClass = "",
    ...rest
  }: {
    ticket: WorkItemTicketFacts;
    href?: string | null;
    active?: boolean;
    onclick?: ((event: MouseEvent) => void) | undefined;
    /** A mark drawn before the title, in the row's own leading space. */
    lead?: import("svelte").Snippet;
    /** A mark drawn at the start of the title, inside the title line. */
    titleMark?: import("svelte").Snippet;
    class?: string;
    [key: string]: unknown;
  } = $props();
</script>

{#snippet content()}
  {#if lead}<span class="ticket-row-lead">{@render lead()}</span>{/if}
  <span class="ticket-row-title">{#if titleMark}{@render titleMark()}{/if}<span class="ticket-row-text">{ticket.title}</span></span>
  <TicketMark {ticket} />
{/snippet}

{#if href === null}
  <button
    type="button"
    class={`ticket-row${extraClass ? ` ${extraClass}` : ""}`}
    class:ticket-row--active={active}
    class:ticket-row--quiet={ticket.stage === "done"}
    {onclick}
    {...rest}
  >
    {@render content()}
  </button>
{:else}
  <a
    class={`ticket-row${extraClass ? ` ${extraClass}` : ""}`}
    class:ticket-row--active={active}
    class:ticket-row--quiet={ticket.stage === "done"}
    {href}
    {onclick}
    {...rest}
  >
    {@render content()}
  </a>
{/if}

<style>
  .ticket-row-title { display:flex; align-items:center; gap:var(--space-2); }
  .ticket-row-text { min-width:0; overflow:hidden; text-overflow:ellipsis; }
  .ticket-row-title :global(.machine-identity) { max-width:40%; min-width:0; }
  .ticket-row :global(.rail-mark) { grid-column:2; justify-self:end; }
</style>
