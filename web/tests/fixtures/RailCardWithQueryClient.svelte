<script lang="ts">
  /** A sidebar card inside a query client that never fetches, as the app always provides one. */
  import type { ComponentProps } from "svelte";
  import { QueryClient, QueryClientProvider } from "@tanstack/svelte-query";
  import WorkspaceRailCard from "../../src/components/WorkspaceRailCard.svelte";
  let { card }: { card: ComponentProps<typeof WorkspaceRailCard> } = $props();
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
</script>

<QueryClientProvider {client}><WorkspaceRailCard {...card} /></QueryClientProvider>
