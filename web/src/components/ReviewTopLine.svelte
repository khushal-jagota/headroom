<script lang="ts">
  /** Review's top line: "Review" and the card's place in the pass on the left, the shown
   *  card's actions on the right. */
  import { getContext, type Snippet } from "svelte";
  import PageLine from "./pageHeader/PageLine.svelte";
  import { REVIEW_PLACE_CONTEXT, type ReviewPlaceContext } from "../lib/review/pass";

  let { controls }: { controls: Snippet } = $props();
  const place = getContext<ReviewPlaceContext | undefined>(REVIEW_PLACE_CONTEXT);
</script>

<PageLine facts={place?.facts() ?? ["Review"]} {controls} foldControls />
