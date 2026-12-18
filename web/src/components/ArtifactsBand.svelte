<script lang="ts">
  import { untrack } from 'svelte';
  import { createQuery } from '@tanstack/svelte-query';
  import { jsonQuery } from '../lib/queryCatalogue';
  import PagedArtifacts from './PagedArtifacts.svelte';
  import PageIcon from './pageKit/PageIcon.svelte';
  import type { ArtifactDirectoryPage, ArtifactOwnerKind } from '../lib/catalogs/artifacts';

  let { owner }: { owner: {kind:ArtifactOwnerKind;id:string} } = $props();
  let preview = $state<string | null>(null);
  let open = $state(untrack(() => owner.kind === 'ticket'));
  const path = $derived(`/api/artifact-catalog/${owner.kind}/${encodeURIComponent(owner.id)}`);
  // Only watch one folder on a change check. A new inventory merits a fresh file count.
  const closed = createQuery(() => ({
    ...jsonQuery<ArtifactDirectoryPage>(['artifact-catalog-summary',owner.kind,owner.id], path + '?limit=1'),
    enabled: !open
  }));
  const summary = createQuery(() => ({
    ...jsonQuery<{files:number; truncated?:boolean}>(['artifact-catalog-count',owner.kind,owner.id], path + '?count=files'),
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
    {#if count !== undefined && (count || !summary.data?.truncated)}
      <span class="page-meta">{count}{summary.data?.truncated ? "+" : ""} {count === 1 && !summary.data?.truncated ? "file" : "files"}</span>
    {/if}
  </button>
  {#if open}
    <nav aria-label="Artifacts" data-artifact-strip>
      {#if count === 0 && !summary.data?.truncated}
        <p class="page-meta empty">No artifacts yet.</p>
      {/if}
      <PagedArtifacts {owner} bind:preview {observeRoot} onFolderChange={() => void summary.refetch()} />
    </nav>
  {/if}
</div>

<style>
  .page-line.folder { color:var(--rail-tone-title); }
  .empty { margin:0; padding:var(--cv-s2) var(--list-pad); }
  nav { padding-left:calc(var(--cv-mark-slot) + var(--cv-s2)); }
</style>
