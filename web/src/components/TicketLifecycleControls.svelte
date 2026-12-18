<script lang="ts">
  /* The Ticket's own page controls, at the right end of its top line: a machine move's
   * status while there is one, and the ••• menu. What became of an action is bound out,
   * so the page can show it under the recap. The sidebar's right-click menu on a Ticket
   * row is this same component, given `at`, so both menus hold one list. */
  import { createQuery } from "@tanstack/svelte-query";
  import type { TicketDetail } from "../lib/types";
  import { mutateJsonAndWaitForScreen } from "../lib/mutate";
  import { queries } from "../lib/queryCatalogue";
  import { machineName, type TicketLocale } from "../lib/ticketMachines";
  import { ticketMenuGroups } from "../lib/pageHeader/logic/ticketMenu";
  import { recheckWorkerCleanup, workerCleanupMessage } from "../lib/workerCleanup";
  import WorkMoveDialog from "./machines/WorkMoveDialog.svelte";
  import PageActionsMenu from "./pageHeader/PageActionsMenu.svelte";
  import type { PageMenuEntry } from "../lib/pageHeader/contracts";

  let { ticket, terminal, machineId, locale, cleanupNote = $bindable(null), error = $bindable(null), at = undefined, onclose = undefined, lead = [] }: {
    ticket: TicketDetail;
    terminal: boolean;
    machineId?: string;
    locale?: TicketLocale;
    cleanupNote?: string | null;
    error?: unknown;
    /** A right-click menu's place; see PageActionsMenu. */
    at?: { x: number; y: number } | null;
    onclose?: (returnFocus: boolean) => void;
    /** Rows that only the right-click menu has, put first. */
    lead?: PageMenuEntry[];
  } = $props();
  const machines = createQuery(() => queries.machines());
  let move = $state<{ openDialog: () => void } | null>(null);
  let busy = $state(false);

  async function act(action: () => Promise<unknown>): Promise<void> {
    if (busy) return;
    busy = true;
    error = null;
    cleanupNote = null;
    try {
      await action();
    } catch (err) {
      cleanupNote = null;
      error = err;
    } finally {
      busy = false;
    }
  }

  const path = () => `/api/tickets/${encodeURIComponent(ticket.id)}`;
  /** The branch saves even while another action runs, so what was typed is never dropped. */
  async function saveStartingBranch(branch: string): Promise<void> {
    error = null;
    try {
      await mutateJsonAndWaitForScreen(path(), { method: "PATCH", body: { starting_branch: branch || null } });
    } catch (err) {
      error = err;
    }
  }
  const groups = $derived(ticketMenuGroups({
    terminal,
    backlogged: Boolean(ticket.is_backlogged),
    busy,
    machineName: machineName(locale, machineId, machines.data?.machines),
    startingBranch: ticket.starting_branch ?? null
  }, {
    setBacklogged: backlogged => void act(() =>
      mutateJsonAndWaitForScreen(`${path()}/${backlogged ? "backlog" : "resume"}`, { method: "POST", body: {} })),
    moveMachine: () => move?.openDialog(),
    saveStartingBranch: branch => void saveStartingBranch(branch),
    recheckCleanup: () => void act(async () => {
      cleanupNote = "Checking Worker cleanup…";
      cleanupNote = workerCleanupMessage(await recheckWorkerCleanup(ticket.id));
    })
  }));
</script>

<WorkMoveDialog bind:this={move} owner={{ kind: "ticket", id: ticket.id }} currentMachineId={machineId} trigger="status" />
<PageActionsMenu groups={[lead, ...groups]} {at} {onclose} />
