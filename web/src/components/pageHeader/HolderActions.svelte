<script lang="ts">
  /** The actions of a Manager or of the Chief: Settle or Reopen for a Manager, then the
   *  machine move. The page header's ••• menu and the sidebar's right-click menu on the row
   *  are both this component, so both menus hold one list. What became of Settle is bound out. */
  import { createQuery } from "@tanstack/svelte-query";
  import type { WorkMoveOwner } from "../../../../server/work_moves/contracts";
  import WorkMoveDialog from "../machines/WorkMoveDialog.svelte";
  import PageActionsMenu from "./PageActionsMenu.svelte";
  import type { PageMenuEntry } from "../../lib/pageHeader/contracts";
  import { mutateJsonAndWaitForScreen } from "../../lib/mutate";
  import { queries } from "../../lib/queryCatalogue";
  import { machineName } from "../../lib/ticketMachines";

  let { owner, machineId, settled = false, error = $bindable(null), at = undefined, onclose = undefined, lead = [] }: {
    owner: Extract<WorkMoveOwner, { kind: "manager" | "chief" }>;
    machineId?: string;
    /** Whether the Manager is settled. A settled Manager offers Reopen and no machine move. */
    settled?: boolean;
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

  async function setSettled(id: string, next: boolean): Promise<void> {
    busy = true;
    error = null;
    try {
      await mutateJsonAndWaitForScreen(`/api/managers/${encodeURIComponent(id)}/settled`, { method: "PATCH", body: { settled: next } });
    } catch (err) {
      error = err instanceof Error ? err : new Error("The manager could not be updated.");
    } finally {
      busy = false;
    }
  }

  const groups = $derived<PageMenuEntry[][]>([lead, [
    ...(owner.kind === "manager"
      ? [{ id: "settle", label: settled ? "Reopen" : "Settle", disabled: busy, run: () => void setSettled(owner.id, !settled) }]
      : []),
    ...(settled ? [] : [{ id: "move", label: "Move machine…", value: machineName(undefined, machineId, machines.data?.machines), run: () => move?.openDialog() }])
  ]]);
</script>

<WorkMoveDialog bind:this={move} {owner} currentMachineId={machineId} trigger="status" />
<PageActionsMenu {groups} {at} {onclose} />
