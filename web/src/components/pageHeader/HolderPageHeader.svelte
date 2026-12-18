<script lang="ts">
  /** The header of a Manager's page and of the Chief's page. */
  import type { Snippet } from "svelte";
  import type { WorkMoveOwner } from "../../../../server/work_moves/contracts";
  import ErrorLine from "../ErrorLine.svelte";
  import ManagerHeader from "../ManagerHeader.svelte";
  import HolderActions from "./HolderActions.svelte";
  import PageLine from "./PageLine.svelte";
  import PageRecap from "./PageRecap.svelte";
  import type { RecapTimes } from "../../lib/pageHeader/contracts";

  let { owner, machineId, place, stateFact = null, settled = false, recap, recapArrives = false, title }: {
    owner: Extract<WorkMoveOwner, { kind: "manager" | "chief" }>;
    machineId?: string;
    place: string;
    stateFact?: string | null;
    /** Whether the Manager is settled; see HolderActions. */
    settled?: boolean;
    /** Absent until the recap has been read. */
    recap?: { text: string } & RecapTimes;
    /** The recap comes after the page drew, with the page's body, so it fades in with it. */
    recapArrives?: boolean;
    title: Snippet;
  } = $props();

  let error = $state<unknown>(null);
</script>

<ManagerHeader {title}>
  {#snippet line()}
    <PageLine facts={[place]} {stateFact}>
      {#snippet controls()}
        <HolderActions {owner} {machineId} {settled} bind:error />
      {/snippet}
    </PageLine>
  {/snippet}
  {#if recap}
    <div class:page-arrives={recapArrives}>
    <PageRecap kind={owner.kind} id={owner.kind === "chief" ? "chief" : owner.id} recap={recap.text} times={recap}>
      {#snippet outcomes()}{#if error}<ErrorLine {error} />{/if}{/snippet}
    </PageRecap>
    </div>
  {:else if error}<ErrorLine {error} />{/if}
</ManagerHeader>
