<script lang="ts">
  /** The header of a Manager's page and of the Chief's page. */
  import type { Snippet } from "svelte";
  import type { WorkMoveOwner } from "../../../../server/work_moves/contracts";
  import ErrorLine from "../ErrorLine.svelte";
  import ManagerHeader from "../ManagerHeader.svelte";
  import HolderActions from "./HolderActions.svelte";
  import PageLine from "./PageLine.svelte";
  import PageRecap from "./PageRecap.svelte";
  import AvatarTrigger from "../avatars/AvatarTrigger.svelte";
  import type { RecapTimes } from "../../lib/pageHeader/contracts";

  let { owner, name, machineId, place, stateFact = null, settled = false, recap, title }: {
    owner: Extract<WorkMoveOwner, { kind: "manager" | "chief" }>;
    /** The owner's name, for its avatar's editor. */
    name: string;
    machineId?: string;
    place: string;
    stateFact?: string | null;
    /** Whether the Manager is settled; see HolderActions. */
    settled?: boolean;
    /** Absent until the recap has been read. */
    recap?: { text: string } & RecapTimes;
    title: Snippet;
  } = $props();

  let error = $state<unknown>(null);
</script>

{#snippet titleWithAvatar()}<AvatarTrigger {owner} {name} /><span class="holder-title-words">{@render title()}</span>{/snippet}
<ManagerHeader title={titleWithAvatar}>
  {#snippet line()}
    <PageLine facts={[place]} {stateFact} nameOwner={owner}>
      {#snippet controls()}
        <HolderActions {owner} {machineId} {settled} bind:error />
      {/snippet}
    </PageLine>
  {/snippet}
  {#if recap}
    <PageRecap kind={owner.kind} id={owner.kind === "chief" ? "chief" : owner.id} recap={recap.text} times={recap}>
      {#snippet outcomes()}{#if error}<ErrorLine {error} />{/if}{/snippet}
    </PageRecap>
  {:else if error}<ErrorLine {error} />{/if}
</ManagerHeader>

<style>
  .holder-title-words { display:block; min-width:0; overflow-wrap:anywhere; }
</style>
