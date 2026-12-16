<script lang="ts">
  import type { Snippet } from "svelte";
  import type { SkeletonShape, SkeletonLayout } from "../lib/skeleton/contracts";
  import ErrorLine from "./ErrorLine.svelte";
  import { errorCode } from "../lib/ui";
  import SkeletonRegion from "./SkeletonRegion.svelte";

  let { error, loading = false, hasData = false, loadingText, shape, layout = "flow", children }: {
    error?: unknown;
    loading?: boolean;
    hasData?: boolean;
    loadingText: string;
    shape: SkeletonShape;
    layout?: SkeletonLayout;
    children?: Snippet;
  } = $props();
  // A read that got no answer, or no answer in time, is the connection's trouble, which the
  // connection sign shows. Data already on screen stays without a line. A page with nothing yet
  // says it waits, and the read runs again when Panels is back.
  const code = $derived(errorCode(error));
  const shownError = $derived(!error ? null : code !== "network" && code !== "timeout" ? error
    : hasData ? null : code === "timeout" ? error : { code: "network", message: "Can't load this until Panels is back." });
</script>

<!-- Data takes precedence over errors and background reads. Keep the shared
     region mounted so ready content replaces the placeholder immediately. -->
<SkeletonRegion {shape} {layout} {loadingText} loading={!hasData && !error && loading}>
  {#if shownError}<ErrorLine error={shownError} />{/if}
  {#if hasData || !error}{@render children?.()}{/if}
</SkeletonRegion>
