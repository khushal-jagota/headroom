<script lang="ts">
  import FileUnavailable from "./FileUnavailable.svelte";
  import { unavailableFrameFile } from "../lib/fileUnavailable";
  import type { RegisterManagedArtifactFrame } from "../lib/managedArtifactPress";
  import SkeletonRegion from "./SkeletonRegion.svelte";

  let { href, label, active = true, reloadSignal = 0, full = false, registerArtifactFrame }: {
    href: string; label: string; active?: boolean; reloadSignal?: number; full?: boolean; registerArtifactFrame?: RegisterManagedArtifactFrame;
  } = $props();
  let loaded = $state(false);
  let unavailable = $state<string | null>(null);
  function frameLoaded(event: Event): void {
    loaded = true;
    unavailable = null;
    const frame = event.currentTarget as HTMLIFrameElement;
    try {
      const page = frame.contentDocument;
      if (page) unavailable = unavailableFrameFile(page.URL, window.location.origin, page.contentType,
        page.querySelector("pre")?.textContent ?? page.body?.textContent ?? "");
    } catch { /* Outside pages do not expose their document. */ }
  }
  $effect(() => { href; active; reloadSignal; loaded = false; unavailable = null; });
  function artifactFrame(element: HTMLIFrameElement) {
    return { destroy: registerArtifactFrame?.(element) };
  }
</script>

<div class:full class="managed-html-document">
  <SkeletonRegion shape={full ? "document" : "frame"} layout={full ? "fill" : "flow"}
    loading={active && !full && !loaded} loadingText="Loading preview...">
    {#if active}
      <!-- Refresh draws a new frame at the artifact's own address. A reload of the frame
           would reload whatever page the artifact moved to, such as a linked image. -->
      {#key `${href}\n${reloadSignal}`}
        <iframe use:artifactFrame class={full ? "file-preview-document-frame" : "file-preview-frame"}
          data-file-preview-html class:unavailable={unavailable !== null} src={href} title={label} onload={frameLoaded}></iframe>
      {/key}
    {/if}
  </SkeletonRegion>
  {#if unavailable}<div class="unavailable-message"><FileUnavailable name={unavailable} /></div>{/if}
</div>
<style>
  .managed-html-document { position: relative; min-height: 0; width: 100%; }
  .managed-html-document.full { height: 100%; display: flex; flex-direction: column; }
  iframe.unavailable { visibility: hidden; }
  .unavailable-message { position: absolute; inset: 0; background: var(--surface-1); }
</style>
