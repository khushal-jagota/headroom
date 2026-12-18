<script lang="ts">
  /** The header of a Manager's page and of the Chief's page. */
  import type { Snippet } from "svelte";
  import type { WorkMoveOwner } from "../../../../server/work_moves/contracts";
  import ErrorLine from "../ErrorLine.svelte";
  import ManagerHeader from "../ManagerHeader.svelte";
  import HolderActions from "./HolderActions.svelte";
  import PageLine from "./PageLine.svelte";
  import PageRecap from "./PageRecap.svelte";
  import type { ConversationSignal } from "../../lib/conversationSignal";
  import type { RecapTimes } from "../../lib/pageHeader/contracts";

  let { owner, machineId, place, stateFact = null, settled = false, recap, title, signal, conversationId = null }: {
    owner: Extract<WorkMoveOwner, { kind: "manager" | "chief" }>;
    machineId?: string;
    place: string;
    stateFact?: string | null;
    /** Whether the Manager is settled; see HolderActions. */
    settled?: boolean;
    /** Absent until the recap has been read. */
    recap?: { text: string } & RecapTimes;
    title: Snippet;
    signal?: Partial<ConversationSignal>;
    conversationId?: string | null;
  } = $props();

  let error = $state<unknown>(null);
</script>

<ManagerHeader {title} {signal} {conversationId}>
  {#snippet line()}
    <PageLine facts={[place]} {stateFact}>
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
