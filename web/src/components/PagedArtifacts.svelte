<script lang="ts">
  import SkeletonRegion from "./SkeletonRegion.svelte";
  import { SvelteSet } from 'svelte/reactivity';
  import { createQuery } from '@tanstack/svelte-query';
  import { jsonQuery } from '../lib/queryCatalogue';
  import { CATALOG_PAGE_SIZE, CATALOG_ROW_HEIGHT, CATALOG_OVERSCAN_ROWS, CATALOG_WINDOW_STEP } from '../lib/catalogs/config';
  import type { ArtifactOwnerKind, ArtifactDirectoryPage } from '../lib/catalogs/artifacts';
  import PageIcon from './pageKit/PageIcon.svelte';
  import FileDocument from './FileDocument.svelte';
  import { managedFileTargetFromLinkHref } from '../lib/artifactStrip';
  import { previewHashHref, resolvePreview } from '../lib/filePreview';
  import PagedArtifacts from './PagedArtifacts.svelte';
  let { owner, directory = '', preview = $bindable(null), observeRoot, onFolderChange }: {
    owner: { kind: ArtifactOwnerKind; id: string }; directory?: string; preview: string | null;
    observeRoot?: (revision: string) => void;
    onFolderChange: () => void;
  } = $props();
  let requestedPage = $state({ identity: "", offset: 0 });
  const identity = $derived(`${owner.kind}/${owner.id}/${directory}`);
  const offset = $derived(requestedPage.identity === identity ? requestedPage.offset : 0);
  let revision: string | undefined;
  let heldPage = $state<{ identity: string; page: ArtifactDirectoryPage }>();
  const displayed = $derived(heldPage?.identity === identity ? heldPage.page : undefined);
  const total = $derived(displayed?.total ?? 0);
  const displayedOffset = $derived(displayed?.offset ?? 0);
  const beforeHeight = $derived(displayedOffset * CATALOG_ROW_HEIGHT);
  const afterHeight = $derived(Math.max(0, total - displayedOffset - (displayed?.entries.length ?? 0)) * CATALOG_ROW_HEIGHT);
  let viewport = $state<HTMLDivElement | null>(null);
  let viewportScroll = $state(0);
  let pendingTop = $state(0);
  let pendingHeight = $state(0);
  const openFolders = new SvelteSet<string>();
  function toggleFolder(path:string) {
    if (openFolders.has(path)) {
      openFolders.delete(path);
      if (preview?.startsWith("managed:" + path + "/")) preview = null;
    }
    else { if(openFolders.size>=64) openFolders.delete(openFolders.values().next().value!); openFolders.add(path); }
  }
  // The dock changes the available height. Reveal the preview once its content has a size.
  function reveal(node: HTMLElement) {
    const observer = new ResizeObserver(() => {
      if (node.classList.contains("prose") && !node.textContent?.trim()) return;
      node.scrollIntoView({block:"nearest"});
      observer.disconnect();
    });
    observer.observe(node);
    return { destroy: () => observer.disconnect() };
  }
  const page = createQuery(() => jsonQuery<ArtifactDirectoryPage>(
    ['artifact-catalog',owner.kind,owner.id,directory,offset],
    `/api/artifact-catalog/${owner.kind}/${encodeURIComponent(owner.id)}?directory=${encodeURIComponent(directory)}&offset=${offset}&limit=${CATALOG_PAGE_SIZE}`));
  const pendingPage = $derived(page.isFetching && (!displayed || displayed.offset !== offset));
  // The pending page occupies only the currently empty part of the viewport.
  // Measure those viewport coordinates before the next page changes the spacers.
  $effect(() => {
    viewportScroll;
    if (!pendingPage || !displayed || !viewport) return;
    const content = viewport.querySelector<HTMLElement>(":scope > .skeleton-region > .skeleton-content > [data-artifact-page]");
    if (!content) return;
    const box = viewport.getBoundingClientRect();
    const contentBox = content.getBoundingClientRect();
    if (offset < displayedOffset) {
      pendingTop = 0;
      pendingHeight = Math.max(0, Math.min(viewport.clientHeight, contentBox.top - box.top));
    } else {
      pendingTop = Math.max(0, Math.min(viewport.clientHeight, contentBox.bottom - box.top));
      pendingHeight = viewport.clientHeight - pendingTop;
    }
  });
  $effect(() => {
    if (!page.data) return;
    if (observeRoot) observeRoot(page.data.revision);
    else if (revision !== undefined && revision !== page.data.revision) onFolderChange();
    revision = page.data.revision;
    heldPage = { identity, page: page.data };
    if (offset >= page.data.total && offset > 0) requestedPage = { identity, offset: Math.max(0,Math.floor((page.data.total-1)/CATALOG_PAGE_SIZE)*CATALOG_PAGE_SIZE) };
  });
  function scroll() {
    if (!viewport) return;
    viewportScroll = viewport.scrollTop;
    let logicalTop=viewport.scrollTop;
    const box=viewport.getBoundingClientRect();
    for (const child of viewport.querySelectorAll<HTMLElement>(
      ':scope > .skeleton-region > .skeleton-content > [data-artifact-page] > :is(.artifact-catalog-children, .file-row.expanded)'
    )) {
      const start=child.getBoundingClientRect().top-box.top+viewport.scrollTop;
      const rowHeight = child.matches('.file-row, .root') ? CATALOG_ROW_HEIGHT : 0;
      logicalTop -= Math.max(0, Math.min(child.offsetHeight - rowHeight, viewport.scrollTop - start - rowHeight));
    }
    const row = Math.max(0,Math.floor(logicalTop/CATALOG_ROW_HEIGHT)-CATALOG_OVERSCAN_ROWS);
    const next = Math.floor(row/CATALOG_WINDOW_STEP)*CATALOG_WINDOW_STEP;
    if (next !== offset) { viewport.scrollTop=logicalTop; requestedPage = { identity, offset: next }; }
  }
</script>
<div class="artifact-catalog-frame">
<div class="artifact-catalog-window" bind:this={viewport} onscroll={scroll} style:max-height={!beforeHeight && !afterHeight ? undefined : directory ? '240px' : '360px'}>
  <div data-artifact-before style:height={`${beforeHeight}px`} aria-hidden="true"></div>
  {#if page.error}<p role="status">Artifacts could not load. <button onclick={() => page.refetch()}>Retry</button></p>{/if}
  <SkeletonRegion shape="rows" loading={pendingPage && !displayed} loadingText="Loading artifacts…">
  {#key `${identity}/${displayedOffset}`}
  <div data-artifact-page class:complete={!beforeHeight && !afterHeight}>
  {#each displayed?.entries ?? [] as item (item.key)}
    {@const target = managedFileTargetFromLinkHref(item.href)}
    {#if owner.kind === "ticket" && item.directory === "artifacts"}
      <!-- The Ticket's artifacts folder is the root already named by the heading. -->
      <div class="artifact-catalog-children root">
        <PagedArtifacts {owner} directory={item.directory} {onFolderChange} bind:preview />
      </div>
    {:else if item.directory}
      {@const expanded = openFolders.has(item.directory)}
      <button class="page-line folder disclosure-row" type="button" aria-expanded={expanded}
        data-artifact-folder={item.path} onclick={() => toggleFolder(item.directory!)}>
        <PageIcon name={expanded ? "folderOpen" : "folder"} />
        <span class="page-name">{item.path.split("/").at(-1)}</span><span class="page-meta">{item.child_count}</span>
      </button>
      {#if expanded}
        <div class="artifact-catalog-children"><PagedArtifacts {owner} directory={item.directory} {onFolderChange} bind:preview /></div>
      {/if}
    {:else if target}
      {@const expanded = preview === item.key}
      {@const ext = item.kind === "file" ? "" : "." + item.kind}
      <div class="file-row" class:expanded>
        <button type="button" class="page-line file disclosure-row" data-artifact-chip={item.path}
          aria-expanded={expanded} aria-label={item.label + ext}
          onclick={() => preview = expanded ? null : item.key}>
          <PageIcon name={item.kind === 'html' ? 'html' : item.kind === 'csv' ? 'csv' : 'file'} />
          <span class="page-name"><span class="stem">{item.label}</span><span class="page-meta ext">{ext}</span></span>
          {#if !expanded}<span class="eye"><PageIcon name="eye" /></span>{/if}
        </button>
        {#if expanded}
          <a class="viewer" href={previewHashHref(target)} aria-label={`Open ${item.label}${ext} in full viewer`} title="Open in full viewer">
            <PageIcon name="eye" />
          </a>
        {/if}
      </div>
      {#if expanded}
        <div use:reveal class="artifact-catalog-children well" class:prose={resolvePreview(target).kind === "markdown" || item.kind.toLowerCase() === "csv"}>
          <FileDocument inline {target} />
        </div>
      {/if}
    {:else}
      <span class="page-line" data-artifact-unavailable><span class="page-name">{item.label}</span><span class="page-meta">unavailable</span></span>
    {/if}
  {/each}
  </div>
  {/key}
  </SkeletonRegion>
  <div data-artifact-after style:height={`${afterHeight}px`} aria-hidden="true"></div>
</div>
{#key identity}
<div class="artifact-pending-page" style:top={`${pendingTop}px`} style:height={`${pendingHeight}px`}>
  <SkeletonRegion shape="rows" layout="fill" loading={Boolean(pendingPage && displayed && pendingHeight > 0)} loadingText="Loading artifacts…" />
</div>
{/key}
</div>
<style>
  .artifact-catalog-frame { position:relative; }
  .artifact-catalog-window { overflow-y:auto; overflow-anchor:none; }
  .artifact-pending-page { position:absolute; inset-inline:0; pointer-events:none; overflow:hidden; }
  .page-line { color:var(--rail-tone-title); min-height:calc(var(--cv-s6) + var(--cv-s1)); }
  @media (max-width:430px) { .complete > .page-line, .complete > .file-row > .page-line { min-height:var(--button-main-height); } }
  .folder .page-name { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
  .file .page-name { display:flex; align-items:baseline; }
  .stem { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .ext { flex:none; white-space:nowrap; }
  .eye { color:var(--cv-system-ink); opacity:0; transition:opacity var(--list-fade); }
  .file:focus-visible .eye { opacity:1; }
  @media (hover:hover) { .file:hover .eye { opacity:1; } }
  .file-row.expanded { display:flex; background:var(--cv-well); border-radius:var(--cv-r-lg); }
  .file[aria-expanded=true] { padding-right:0; flex:1; }
  .viewer {
    display:grid; align-items:center; padding-inline:var(--cv-s2) var(--list-pad);
    color:var(--cv-system-ink); border-radius:var(--cv-r-lg);
  }
  .viewer:hover, .viewer:focus-visible { color:var(--cv-t2); }
  .viewer:focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:calc(-1 * var(--cv-focus-offset)); }
  .file[aria-expanded=true] .page-name { display:block; padding-block:var(--cv-s2); text-wrap:wrap; }
  .file[aria-expanded=true] .stem { white-space:normal; }
  .artifact-catalog-children { position:relative; padding-left:calc(var(--cv-mark-slot) + var(--cv-s2)); }
  .artifact-catalog-children.root { padding:0; }
  .artifact-catalog-children:not(.well,.root)::before {
    content:""; position:absolute; inset:var(--cv-s1) auto var(--cv-s1) calc(var(--list-pad) + var(--cv-mark-slot) / 2);
    width:var(--border-hairline); background:var(--cv-line-strong);
  }
  .well {
    margin:var(--cv-s1) var(--cv-s2) var(--cv-s2) var(--list-pad); padding:var(--cv-s3) var(--cv-s4);
    height:var(--file-preview-markdown-max-height); overflow:auto;
    border-radius:var(--cv-r-md); background:var(--surface-recessed);
  }
  .well.prose { height:auto; min-height:var(--cv-s6); max-height:var(--file-preview-markdown-max-height); }
  .well.prose :global(.visible-file-document), .well :global(.file-preview-markdown-document) { height:auto; padding:0; overflow:visible; }
  .well :global(.markdown > :first-child) { margin-top:0; }
  .well :global(.markdown h3) { font:var(--cv-weight-label) var(--cv-type-prose)/var(--leading-body) var(--cv-font); color:var(--cv-t2); }
  .well :global(.markdown) { font:var(--cv-weight-body) var(--cv-type-prose)/var(--leading-body) var(--cv-font); color:var(--cv-narration-ink); }
  @media (max-width:430px) { .well { padding:var(--cv-s3); } }
</style>
