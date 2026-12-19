<script lang="ts">
  import { documentBlockHeight } from "../lib/skeleton/config";
  // What a page shows under its head while its body waits a second or more (lib/pageBody).
  let { loadingText }: { loadingText: string } = $props();
</script>

<span class="skeleton-status" role="status">{loadingText}</span>
<div class="skeleton page-body-placeholder" aria-hidden="true">
  {#each [0, 1, 2] as _}<div class="skeleton-block skeleton-document-block" style:height={`${documentBlockHeight}px`}></div>{/each}
</div>

<style>
  .page-body-placeholder { padding-top:var(--page-body-gap); }
</style>
