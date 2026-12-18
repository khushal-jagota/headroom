<script lang="ts">
  /** Review's top line: the shown card's owner on the left (reviewPlaceFacts), the card's
   *  actions on the right. On a phone the actions take their short labels, so the owner fits. */
  import { getContext, type Snippet } from "svelte";
  import Button from "./Button.svelte";
  import { shortcutAttributes } from "../lib/keyboard/shortcuts";
  import PageLine from "./pageHeader/PageLine.svelte";
  import { wideLayout } from "../lib/stage/frame.svelte";
  import { REVIEW_PASS_CONTEXT, REVIEW_PLACE_CONTEXT, type ReviewPassContext, type ReviewPlaceContext } from "../lib/review/pass";

  let { controls: actions, card = false }: { controls: Snippet; card?: boolean } = $props();
  const place = getContext<ReviewPlaceContext | undefined>(REVIEW_PLACE_CONTEXT);
  // Read Review's context here, before the Stage renders the line outside Review.
  const pass = getContext<ReviewPassContext | undefined>(REVIEW_PASS_CONTEXT);
  const action = $derived(pass?.action() ?? null);
</script>

<PageLine facts={place?.facts() ?? ["Review"]} factOwner={place?.owner() ?? null} foldControls>
  {#snippet controls()}
    {#if card}
      <div class="review-ticket-decision-line review-ticket-decision-line--top" data-review-top-decisions>
        {#if action}<Button variant="ghost" data-review-pass {...shortcutAttributes(action.shortcut, action.label)} aria-label={action.label} disabled={action.disabled} onclick={action.run}>{wideLayout.current ? action.label : action.phoneLabel ?? action.label}</Button>{/if}
        {@render actions()}
      </div>
    {:else}
      {@render actions()}
    {/if}
  {/snippet}
</PageLine>
