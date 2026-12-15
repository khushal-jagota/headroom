<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "../lib/queryCatalogue";
  import type { NavigationReviewProposalItem } from "../lib/types";

  // The key stays with the proposal when it becomes current. Queue refreshes must
  // not cancel and restart its in-flight request.
  let { proposal }: { proposal: NavigationReviewProposalItem } = $props();
  createQuery(() => queries.reviewProposal(proposal));
</script>
