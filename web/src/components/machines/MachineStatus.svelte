<script lang="ts">
  import { createQueries, createQuery } from "@tanstack/svelte-query";
  import { queryClient } from "../../lib/queryClient";
  import { queries } from "../../lib/queryCatalogue";
  import { machineName, measuredContact, machinePresenceLabel, machineTicketActivityLabel, machineVersionDescription, type MachineStatus, type MachineTicketFacts } from "../../lib/ticketMachines";
  import { workspaceAddress } from "../../lib/workspaceAddress";
  import { machineUpdateStatusLabel, machineUpdateNeedsAttention } from "../../lib/machines/machineUpdateStatus";
  // Show what the Ticket is doing while its machine is away.
  let { health, ticket, machineId }: { health?: MachineStatus; ticket?: MachineTicketFacts; machineId?: string } = $props();
  const machines = createQuery(() => queries.machines(), () => queryClient);
  const name = $derived(machineName(ticket?.locale, machineId, machines.data?.machines));
  const refusal = $derived(health?.presence === "refused" ? health.refusal ?? null : null);
  const presenceLabel = $derived(machinePresenceLabel(health, undefined, undefined, name));
  const ticketLabel = $derived(ticket ? machineTicketActivityLabel(health, ticket, name) : null);
  const update = $derived(health?.update);
  const cleanup = $derived(health?.cleanup_uncertainties ?? []);
  const cleanupTickets = createQueries(() => ({ queries: cleanup.map(item => queries.ticket(item.ticket_id)) }), () => queryClient);
  const legacyCleanup = $derived(health?.legacy_cleanup_notice);
</script>

{#if update || refusal || presenceLabel || cleanup.length || legacyCleanup}
  <div class="machine-status" class:needs-attention={Boolean(refusal) || cleanup.length > 0 || Boolean(legacyCleanup) || machineUpdateNeedsAttention(update)} data-machine-status={refusal ? "refused" : update?.phase ?? health?.presence} role="status">
    {#if update}
      <span class="machine-status-title">{machineUpdateStatusLabel(update, name)}</span>
      <span class="machine-version">Target {update.target_revision.slice(0, 12)}</span>
      {#if update.detail}<span class="machine-contact">{update.detail}</span>{/if}
    {/if}
    {#if refusal}
      <span class="machine-status-title">{name} {refusal.reason}</span>
      {#if refusal.peer_identity}<span class="machine-version">{name}: {machineVersionDescription(refusal.peer_identity)}</span>{/if}
      <span class="machine-version">Server: {machineVersionDescription(refusal.server_identity)}</span>
      <span class="machine-contact">Last refusal: {new Date(refusal.refused_at_ms).toLocaleString()}. {name} is not connected.</span>
    {:else if presenceLabel}
      {#if ticketLabel}<span class="machine-status-title" data-machine-ticket-activity>{ticketLabel}</span>{/if}
      <span class="machine-contact" data-machine-presence>{presenceLabel}</span>
    {/if}
    {#each cleanup as item, index}
      <span class="machine-status-title" data-worker-cleanup-notice>Worker cleanup not proven</span>
      <span class="machine-contact"><a href={workspaceAddress({kind:"ticket",id:item.ticket_id})}>{cleanupTickets[index]?.data?.title ?? "Affected Ticket"}</a>: {item.reason}</span>
    {/each}
    {#if legacyCleanup}<span class="machine-contact" data-worker-cleanup-notice>{legacyCleanup}</span>{/if}
    <span class="machine-contact">{measuredContact(health)}</span>
  </div>
{/if}

<style>
  .machine-status { display:flex; flex-direction:column; gap:var(--space-1); padding:var(--space-3); font-size:var(--type-sm); line-height:1.5; overflow-wrap:anywhere; }
  .needs-attention { border-radius:var(--radius-md); background:var(--accent-surface); }
  .machine-status-title { color:var(--text-strong); font-weight:660; }
  .machine-version { color:var(--text-default); }
  .machine-contact { color:var(--text-muted); }
</style>
