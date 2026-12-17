<script lang="ts">
  import { createQuery } from '@tanstack/svelte-query';
  import { jsonQuery } from '../lib/queryCatalogue';
  import PagedArtifacts from './PagedArtifacts.svelte';
  import PageIcon from './pageKit/PageIcon.svelte';
  import type { ArtifactDirectoryPage, ArtifactOwnerKind } from '../lib/catalogs/artifacts';

  let { owner }: { owner: {kind:ArtifactOwnerKind;id:string} } = $props();
  let preview = $state<string | null>(null);
  let open = $state(true);
  const path = $derived(`/api/artifact-catalog/${owner.kind}/${encodeURIComponent(owner.id)}`);
  // Only watch one folder on a change check. A new inventory merits a fresh file count.
  const closed = createQuery(() => ({
    ...jsonQuery<ArtifactDirectoryPage>(['artifact-catalog-summary',owner.kind,owner.id], path + '?limit=1'),
    enabled: !open
  }));
  const summary = createQuery(() => ({
    ...jsonQuery<{files:number}>(['artifact-catalog-count',owner.kind,owner.id], path + '?count=files'),
    meta: {resourceBody:true, followsChangeStream:false}
  }));
  const count = $derived(summary.data?.files);
  let revision: string | undefined;
  function observeRoot(next: string) {
    if (revision !== undefined && revision !== next) void summary.refetch();
    revision = next;
  }
  $effect(() => {
    if (!open && closed.data) observeRoot(closed.data.revision);
  });
</script>

<div class="page-list" data-artifacts-band>
  <button type="button" class="page-line folder" aria-expanded={open} onclick={() => {
    open = !open;
    if (open) void summary.refetch();
  }}>
    <PageIcon name={open ? "folderOpen" : "folder"} />
    <span class="page-name">Artifacts</span>
    <span class="page-meta">{count === undefined ? "…" : `${count} ${count === 1 ? "file" : "files"}`}</span>
  </button>
  {#if open}
    <nav aria-label="Artifacts" data-artifact-strip>
      <PagedArtifacts {owner} bind:preview {observeRoot} onFolderChange={() => void summary.refetch()} />
    </nav>
  {/if}
</div>

<style>
  .page-line.folder { color:var(--rail-tone-title); }
  nav { padding-left:calc(var(--cv-mark-slot) + var(--cv-s2)); }
</style>
