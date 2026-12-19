<script lang="ts">
  import { createQuery } from '@tanstack/svelte-query';
  import { queries } from '../lib/queryCatalogue';
  import PagedArtifacts from './PagedArtifacts.svelte';
  import PageCardRow from './pageKit/PageCardRow.svelte';
  import type { ArtifactOwnerKind } from '../lib/catalogs/artifacts';

  let { owner }: { owner: {kind:ArtifactOwnerKind;id:string} } = $props();
  let preview = $state<string | null>(null);
  let open = $state(false);
  // Only watch one folder on a change check. A new inventory merits a fresh file count.
  const closed = createQuery(() => ({ ...queries.artifactCatalogSummary(owner.kind, owner.id), enabled: !open }));
  const summary = createQuery(() => queries.artifactCatalogCount(owner.kind, owner.id));
  const count = $derived(summary.data?.files);
  const truncated = $derived(summary.data?.truncated === true);
  let revision: string | undefined;
  function observeRoot(next: string) {
    if (revision !== undefined && revision !== next) void summary.refetch();
    revision = next;
  }
  $effect(() => {
    if (!open && closed.data) observeRoot(closed.data.revision);
  });
</script>

<PageCardRow icon="folder" name="Artifacts" bind:open data-artifacts-band
  meta={count !== undefined && (count || !truncated) ? `${count}${truncated ? "+" : ""} ${count === 1 && !truncated ? "file" : "files"}` : undefined}
  onToggle={(opened) => { if (opened) void summary.refetch(); }}>
  <nav aria-label="Artifacts" data-artifact-strip>
    {#if count === 0 && !truncated}
      <p class="page-meta empty">No artifacts yet.</p>
    {/if}
    <PagedArtifacts {owner} bind:preview {observeRoot} onFolderChange={() => void summary.refetch()} />
  </nav>
</PageCardRow>

<style>
  .empty { margin:0; padding:var(--cv-s2) var(--list-pad); }
  nav { padding-left:calc(var(--cv-mark-slot) + var(--cv-s2)); }
</style>
