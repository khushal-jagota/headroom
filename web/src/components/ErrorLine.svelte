<script lang="ts">
  import { errorCode, errorMessage } from "../lib/ui";
  import { isPastUnreachable, shownConnection } from "../lib/connectionSign";

  let { error }: { error: unknown } = $props();
  // A send or a press that did not go because Panels was out of reach says so only during that drop.
  const hidden = $derived(isPastUnreachable(error, $shownConnection));
</script>

{#if !hidden}
<div class="error-line" data-error-code={errorCode(error)}>
  <span class="error-message">{errorMessage(error)}</span>
</div>
{/if}
