<script lang="ts">
  /** The prompt that opens or resumes a Ticket's Worker step. Each decision it carries is its
   *  own item, and the Worker brief after them is one folded item, "Worker brief", that opens
   *  to its words. Focus shows the decisions the server marks for it, and no brief; Full shows
   *  every decision and the brief. */
  import ConversationItem from "./items/ConversationItem.svelte";
  import StepDecisionItem from "./items/StepDecisionItem.svelte";
  import MessageWords from "./items/MessageWords.svelte";
  import type { ViewWorkerStepOpener } from "../../lib/conversation/view/contracts";
  import type { ConversationLens } from "../../lib/conversation/lens";

  let { opener, lens, conversationId }: { opener: ViewWorkerStepOpener; lens: ConversationLens; conversationId: string } = $props();
  let open = $state(false);
  const decisions = $derived(lens === "focus" ? opener.decisions.filter(decision => decision.in_focus) : opener.decisions);
  const brief = $derived(opener.brief.trim());
  const preview = $derived(brief.split("\n", 1)[0] ?? "");
</script>

{#snippet briefWords()}<MessageWords content={[{ piece: "text", text: brief }]} {conversationId} />{/snippet}

<article class="chat-system" data-conversation-row="prompt" data-conversation-worker-step="">
  {#each decisions as decision, index (index)}<StepDecisionItem {decision} {conversationId} />{/each}
  {#if lens === "full" && brief}
    <ConversationItem icon="panels" label="Worker brief" {preview} {open} onToggle={() => (open = !open)}
      details={briefWords} copyText={() => brief} data-conversation-worker-brief="" />
  {/if}
</article>
