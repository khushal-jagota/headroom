<script lang="ts">
  /** A Ticket the agent created in this chat: its title and "Ticket created", on one line
   *  that stands where the tool calls stand and opens the Ticket.
   *
   *  The row records the Ticket's ID and the title it was created with. The Ticket itself
   *  is read, so the line follows a rename. A deleted Ticket keeps the recorded title and
   *  is no longer a link. */
  import { createQuery } from "@tanstack/svelte-query";
  import { PlannerFetchError } from "../../lib/api";
  import { queries } from "../../lib/queryCatalogue";
  import { workspaceAddress } from "../../lib/workspaceAddress";

  let { ticketId, title }: { ticketId: string; title: string } = $props();

  const ticket = createQuery(() => ({ ...queries.workspaceTicket(ticketId), retry: false }));
  let deleted = $derived(ticket.error instanceof PlannerFetchError && ticket.error.status === 404);
  let name = $derived(deleted ? title : ticket.data?.title ?? title);
</script>

{#snippet body()}
  <svg class="cv-ticket-icon" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M4 7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v2.5a2.5 2.5 0 0 0 0 5V17a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-2.5a2.5 2.5 0 0 0 0-5Z" />
  </svg>
  <span class="cv-ticket-title">{name}</span>
  <span class="cv-ticket-state">{deleted ? "Ticket deleted" : "Ticket created"}</span>
{/snippet}

{#if deleted}
  <div class="cv-ticket is-deleted" data-conversation-row="ticket_created">{@render body()}</div>
{:else}
  <a
    class="cv-ticket"
    href={workspaceAddress({ kind: "ticket", id: ticketId })}
    data-conversation-row="ticket_created"
    data-link-name={name}
  >{@render body()}</a>
{/if}

<style>
  /* A tool call line's measure (32 tall, the glyph in the same column, the same hover
     fill), with the Ticket's title in ink: it names a thing, not a step. */
  .cv-ticket {
    display: flex;
    align-items: center;
    gap: var(--cv-s2);
    align-self: stretch;
    min-width: 0;
    height: 32px;
    margin-inline: calc(var(--cv-s2) * -1);
    padding: 0 var(--cv-s2);
    border-radius: var(--cv-r-pill);
    color: var(--cv-t3);
    font-family: var(--cv-font);
    font-size: var(--cv-type-control);
    line-height: var(--cv-leading-control);
    text-decoration: none;
  }
  a.cv-ticket { transition: background-color var(--cv-dur-fast) var(--cv-ease-out); }
  a.cv-ticket:hover { background-color: var(--cv-control); text-decoration: none; }
  a.cv-ticket:focus-visible {
    outline: var(--cv-focus-width) solid var(--cv-accent);
    outline-offset: calc(var(--cv-focus-width) * -1);
  }
  .cv-ticket-icon {
    flex: none;
    width: 16px;
    height: 16px;
    fill: none;
    stroke: var(--cv-quiet-ink);
    stroke-width: 1.5;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .cv-ticket-title {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--cv-ink);
    font-weight: var(--cv-weight-label);
  }
  .is-deleted .cv-ticket-title { color: var(--cv-t3); }
  .cv-ticket-state {
    flex: none;
    font-size: var(--cv-type-caption);
    line-height: var(--cv-leading-caption);
    white-space: nowrap;
  }
  @media (prefers-reduced-motion: reduce) {
    a.cv-ticket { transition: none; }
  }
</style>
