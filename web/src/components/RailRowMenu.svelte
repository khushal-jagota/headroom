<script lang="ts" module>
  /** The sidebar row a right-click menu belongs to, read off the row's own link. */
  export type RailRowMenuTarget =
    | { kind: "ticket"; id: string; href: string; terminal: boolean; machineId?: string; locale?: import("../lib/ticketMachines").TicketLocale }
    | { kind: "manager"; id: string; href: string; settled: boolean }
    | { kind: "chief"; href: string };
</script>

<script lang="ts">
  /* The right-click menu on a sidebar row. Its actions are the row's own page menu, the same
   * component the page's ••• button uses (TicketLifecycleControls, HolderActions), led by the
   * row's link rows. It stays mounted after the menu closes, so a machine move it started
   * keeps its dialog and what became of an action stays shown until the next row's menu. */
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "../lib/queryCatalogue";
  import { panelsOrigin } from "../lib/appPreview";
  import type { PageMenuEntry } from "../lib/pageHeader/contracts";
  import TicketLifecycleControls from "./TicketLifecycleControls.svelte";
  import HolderActions from "./pageHeader/HolderActions.svelte";
  import ErrorLine from "./ErrorLine.svelte";

  let { target, at, onclose }: {
    target: RailRowMenuTarget;
    at: { x: number; y: number } | null;
    onclose: (returnFocus: boolean) => void;
  } = $props();

  let error = $state<unknown>(null);
  let note = $state<string | null>(null);

  const ticket = createQuery(() => ({ ...queries.ticket(target.kind === "ticket" ? target.id : ""), enabled: target.kind === "ticket" }));
  const manager = createQuery(() => ({ ...queries.managerWorkspaceContent(target.kind === "manager" ? target.id : ""), enabled: target.kind === "manager" }));
  const chief = createQuery(() => ({ ...queries.chiefSettings(), enabled: target.kind === "chief" }));
  $effect(() => { if (ticket.error || manager.error || chief.error) { error = ticket.error ?? manager.error ?? chief.error; onclose(false); } });

  async function copyLink(href: string): Promise<void> {
    error = null;
    try { await navigator.clipboard.writeText(new URL(href, `${panelsOrigin()}/`).href); }
    catch { error = new Error("The link could not be copied."); }
  }
  // The desktop app has one window, and it opens its own pages there, so it offers no new tab.
  const lead = $derived<PageMenuEntry[]>([
    ...(location.protocol === "panels:" ? [] : [{ id: "open-new-tab", label: "Open in new tab", run: () => void window.open(target.href, "_blank", "noopener") }]),
    { id: "copy-link", label: "Copy link", run: () => void copyLink(target.href) }
  ]);
</script>

<!-- The menu and the move dialog draw in the top layer. The move status button that each
     page shows on its own top line stays out of the sidebar. -->
<div class="rail-row-menu-actions">
{#if target.kind === "ticket" && ticket.data}
  <TicketLifecycleControls ticket={ticket.data} terminal={target.terminal} machineId={target.machineId} locale={target.locale}
    bind:cleanupNote={note} bind:error {at} {onclose} {lead} />
{:else if target.kind === "manager" && manager.data}
  <HolderActions owner={{ kind: "manager", id: target.id }} machineId={manager.data.machine_id} settled={target.settled} bind:error {at} {onclose} {lead} />
{:else if target.kind === "chief" && chief.data}
  <HolderActions owner={{ kind: "chief" }} machineId={chief.data.machine_id} bind:error {at} {onclose} {lead} />
{/if}
</div>
{#if error}<ErrorLine {error} />{:else if note}<p class="rail-row-menu-note" role="status">{note}</p>{/if}

<style>
  .rail-row-menu-actions { position:absolute; width:0; height:0; overflow:hidden; }
  .rail-row-menu-note { margin:var(--space-2) var(--rail-pad, 12px); color:var(--tone-tertiary); font-size:var(--type-small); }
</style>
