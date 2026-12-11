<script lang="ts">
  /** The sidebar's Usage card inside a query client that already holds one account reading. */
  import { QueryClient, QueryClientProvider } from "@tanstack/svelte-query";
  import UsageCard from "../../src/components/usage/UsageCard.svelte";
  import type { UsageAccounts } from "../../src/lib/usage/usageAccounts";
  let { reading }: { reading: UsageAccounts } = $props();
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  // The query keeps the resource body with its version and selects the body.
  client.setQueryData(["usage-accounts"], { body: reading, epoch: null, revision: null, decodedBytes: 0 });
</script>

<QueryClientProvider {client}><UsageCard /></QueryClientProvider>
