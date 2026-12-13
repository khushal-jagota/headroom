<script lang="ts">
  import { revealWhenLoaded } from "../../lib/mediaFrame";
  import { chatMediaPreviewHref, readChatMediaPreview } from "../../lib/chatMediaPreview";

  let { href, kind, alt, preview = false, inView, outgoing, onerror, onDuration }: {
    href: string;
    kind: "image" | "video";
    alt: string;
    preview?: boolean;
    inView: () => boolean;
    outgoing?: boolean;
    onerror?: () => void;
    onDuration?: (seconds: number) => void;
  } = $props();

  let rendition = $state<{ href: string; url: string | null } | null>(null);
  const previewHref = $derived(preview ? chatMediaPreviewHref(href) : null);
  const previewResult = $derived(rendition?.href === href ? rendition : null);
  const drawing = $derived(previewHref === null || previewResult ? previewResult?.url ?? href : null);
  const poster = $derived(Boolean(previewResult?.url));

  $effect(() => {
    const current = href;
    const source = previewHref;
    if (!source) return;
    const controller = new AbortController();
    let objectURL: string | undefined;
    void readChatMediaPreview(source, controller.signal, () => inView()).then(result => {
      if (controller.signal.aborted) return;
      if (result) {
        objectURL = URL.createObjectURL(result.blob);
        onDuration?.(result.duration);
      }
      rendition = { href: current, url: objectURL ?? null };
    }).catch(() => {
      if (!controller.signal.aborted) rendition = { href: current, url: null };
    });
    return () => {
      controller.abort();
      if (objectURL) URL.revokeObjectURL(objectURL);
      rendition = null;
    };
  });

  function failed() {
    if (poster) {
      rendition = { href, url: null };
      onDuration?.(0);
    } else {
      onerror?.();
    }
  }

  function readDuration(video: HTMLVideoElement) {
    const read = () => onDuration?.(video.duration);
    if (video.readyState >= HTMLMediaElement.HAVE_METADATA) read();
    video.addEventListener("loadedmetadata", read);
    return { destroy: () => video.removeEventListener("loadedmetadata", read) };
  }
</script>

{#if drawing}
  {#key drawing}
    {#if kind === "image" || poster}
      <img class={kind === "image" ? "file-preview-image" : "file-preview-video-poster"}
        data-conversation-piece={outgoing !== undefined ? "image" : undefined}
        data-conversation-piece-outgoing={outgoing ? "true" : undefined}
        data-chat-media-preview={poster ? "" : undefined}
        src={drawing} alt={kind === "video" ? "" : alt} decoding="async"
        use:revealWhenLoaded onerror={failed} />
    {:else}
      <video class="file-preview-video-poster" src={`${drawing}#t=0.1`} preload="metadata"
        muted playsinline tabindex="-1" aria-hidden="true"
        use:revealWhenLoaded use:readDuration onerror={failed}></video>
    {/if}
  {/key}
{/if}
