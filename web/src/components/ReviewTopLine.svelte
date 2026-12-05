<script lang="ts">
  /** Review's top line: "Review" and the card's place in the pass on the left, the shown
   *  card's actions on the right. */
  import { getContext, type Snippet } from "svelte";
  import Button from "./Button.svelte";
  import { shortcutAttributes } from "../lib/keyboard/shortcuts";
  import PageLine from "./pageHeader/PageLine.svelte";
  import { REVIEW_PASS_CONTEXT, REVIEW_PLACE_CONTEXT, type ReviewPassContext, type ReviewPlaceContext } from "../lib/review/pass";

  let { controls: actions, card = false }: { controls: Snippet; card?: boolean } = $props();
  const place = getContext<ReviewPlaceContext | undefined>(REVIEW_PLACE_CONTEXT);
  // Read Review's context here, before the Stage renders the line outside Review.
  const pass = getContext<ReviewPassContext | undefined>(REVIEW_PASS_CONTEXT);
  const action = $derived(pass?.action() ?? null);
</script>

<PageLine facts={place?.facts() ?? ["Review"]} foldControls>
  {#snippet controls()}
    {#if card}
      <div class="review-ticket-decision-line review-ticket-decision-line--top" data-review-top-decisions>
        {#if action}<Button variant="ghost" data-review-pass {...shortcutAttributes(action.shortcut, action.label)} disabled={action.disabled} onclick={action.run}>{action.label}</Button>{/if}
        {@render actions()}
      </div>
    {:else}
      {@render actions()}
    {/if}
  {/snippet}
</PageLine>
