<script lang="ts">
  /** The header of a Manager's page and of the Chief's page. */
  import type { Snippet } from "svelte";
  import { createQuery } from "@tanstack/svelte-query";
  import type { WorkMoveOwner } from "../../../../server/work_moves/contracts";
  import ErrorLine from "../ErrorLine.svelte";
  import ManagerHeader from "../ManagerHeader.svelte";
  import WorkMoveDialog from "../machines/WorkMoveDialog.svelte";
  import PageActionsMenu from "./PageActionsMenu.svelte";
  import PageLine from "./PageLine.svelte";
  import PageRecap from "./PageRecap.svelte";
  import type { ConversationSignal } from "../../lib/conversationSignal";
  import type { PageMenuEntry, RecapTimes } from "../../lib/pageHeader/contracts";
  import { queries } from "../../lib/queryCatalogue";
  import { machineName } from "../../lib/ticketMachines";

  let { owner, machineId, place, stateFact = null, movable = true, actions = [], recap, error = null, title, signal, conversationId = null }: {
    owner: Extract<WorkMoveOwner, { kind: "manager" | "chief" }>;
    machineId?: string;
    place: string;
    stateFact?: string | null;
    /** Whether the menu offers a machine move. */
    movable?: boolean;
    /** The page's own menu rows, before the machine move. */
    actions?: PageMenuEntry[];
    /** Absent until the recap has been read. */
    recap?: { text: string } & RecapTimes;
    error?: unknown;
    title: Snippet;
    signal?: Partial<ConversationSignal>;
    conversationId?: string | null;
  } = $props();

  const machines = createQuery(() => queries.machines());
  let move = $state<{ openDialog: () => void } | null>(null);
  const groups = $derived<PageMenuEntry[][]>([[
    ...actions,
    ...(movable ? [{ id: "move", label: "Move machine…", value: machineName(undefined, machineId, machines.data?.machines), run: () => move?.openDialog() }] : [])
  ]]);
</script>

<ManagerHeader {title} {signal} {conversationId}>
  {#snippet line()}
    <PageLine facts={[place]} {stateFact}>
      {#snippet controls()}
        <WorkMoveDialog bind:this={move} {owner} currentMachineId={machineId} trigger="status" />
        {#if groups[0].length}<PageActionsMenu {groups} />{/if}
      {/snippet}
    </PageLine>
  {/snippet}
  {#if recap}
    <PageRecap kind={owner.kind} id={owner.kind === "chief" ? "chief" : owner.id} recap={recap.text} times={recap}>
      {#snippet outcomes()}{#if error}<ErrorLine {error} />{/if}{/snippet}
    </PageRecap>
  {:else if error}<ErrorLine {error} />{/if}
</ManagerHeader>
