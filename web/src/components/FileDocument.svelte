<script lang="ts">
  import { csvParseRows } from "d3-dsv";
  import FileUnavailable from "./FileUnavailable.svelte";
  import { clientFetch } from "../lib/clientIdentity";
  import type { RegisterManagedArtifactFrame } from "../lib/managedArtifactPress";
  import ManagedHtmlDocument from "./ManagedHtmlDocument.svelte";
  import SkeletonRegion from "./SkeletonRegion.svelte";
  /** A managed file in the viewer or the inline artifact tree.
   *
   * HTML runs directly from its managed file address. Markdown is fetched as source and
   * rendered through the ordinary markdown renderer, so managed links inside it keep the
   * same nested-preview and self-link bounds as everywhere else. Every other kind is the
   * shared preview at full size, which already knows how to draw an image, a player, or
   * a download line.
   */
  import { observeVisibleContent, holdVisibleContentHeight, resetVisibleContentHeight } from "../lib/visibleContent";
  import FilePreview from "./FilePreview.svelte";
  import MarkdownBlock from "./MarkdownBlock.svelte";
  import type { FilePreviewTarget } from "../lib/filePreview";
  import {
    resolvePreview
  } from "../lib/filePreview";

  let {
    target,
    reloadSignal = 0,
    registerArtifactFrame,
    inline = false, retainWhileSelected = false
  }: { target: FilePreviewTarget; reloadSignal?: number; registerArtifactFrame?: RegisterManagedArtifactFrame; inline?: boolean; retainWhileSelected?: boolean } = $props();

  let visible = $state(false);
  let selectedAdmitted = $state(false);
  let mounted = $derived(visible || retainWhileSelected && selectedAdmitted);
  let host: HTMLElement;
  function visibility(element: HTMLElement, _identity: string) {
    const stop = observeVisibleContent(element, next => { visible = next; if (next) selectedAdmitted = true; }, { canRetain: () => !error });
    return { destroy: stop, update() { resetVisibleContentHeight(element); } };
  }
  let resolved = $derived(resolvePreview(target));
  const csv = $derived(inline && resolved.label.toLowerCase().endsWith(".csv"));
  let source = $state<string | null>(null);
  let error = $state("");
  let markdownVisited = $derived(resolved.kind === "markdown" ? [resolved.href] : []);

  let displayedIdentity = "";
  $effect(() => {
    const current = resolved;
    const currentReloadSignal = reloadSignal;
    const identity = `${current.kind}/${current.href}`;
    const retained = mounted && displayedIdentity === identity;
    if (!retained) {
      source = null;
    }
    error = "";
    if (!mounted || (current.kind !== "markdown" && !csv)) return;

    const controller = new AbortController();
    clientFetch(current.href, {
      signal: controller.signal,
      cache: currentReloadSignal > 0 ? "no-store" : "default"
    })
      .then((response) => {
        if (!response.ok) throw new Error(`file fetch failed: ${response.status}`);
        return response.text();
      })
      .then((body) => {
        if (controller.signal.aborted) return;
        if (retained) holdVisibleContentHeight(host);
        source = body;
        displayedIdentity = identity;
      })
      .catch((err) => {
        if (!controller.signal.aborted) error = err instanceof Error ? err.message : String(err);
      });

    return () => controller.abort();
  });

</script>

<div class="visible-file-document" bind:this={host} use:visibility={`${resolved.kind}/${resolved.href}`} data-visible-content-failed={Boolean(error) || undefined}>
{#if !mounted}
  <div aria-hidden="true"></div>
{:else if resolved.kind === "html"}
  <ManagedHtmlDocument href={resolved.href} label={resolved.label} active={mounted} {reloadSignal} {registerArtifactFrame} full />
{:else if resolved.kind === "markdown" || csv}
  <SkeletonRegion shape="document" layout={inline ? "flow" : "fill"} loading={!error && source === null} loadingText="Loading preview...">
  {#if error}
    <FileUnavailable name={resolved.label} />
  {/if}
  {#if csv && source !== null}
    {@const rows = csvParseRows(source)}
    <table>
      <thead><tr>{#each rows[0] ?? [] as cell}<th>{cell}</th>{/each}</tr></thead>
      <tbody>{#each rows.slice(1) as row}<tr>{#each row as cell}<td>{cell}</td>{/each}</tr>{/each}</tbody>
    </table>
  {:else if source !== null}
    <article class="file-preview-markdown-document" data-file-preview-markdown>
      <MarkdownBlock baseHref={resolved.href} text={source} depth={1} visited={markdownVisited} />
    </article>
  {/if}
  </SkeletonRegion>
{:else}
  <FilePreview {target} mode="full" />
{/if}

</div>
<style>
  .visible-file-document { width: 100%; height: 100%; min-height: 0; }
  table { width:100%; border-collapse:collapse; font:var(--list-meta); color:var(--cv-narration-ink); }
  td, th { text-align:right; border-bottom:var(--border-hairline) solid var(--cv-line); padding:var(--cv-s1); }
  th { font-weight:var(--cv-weight-label); color:var(--cv-t3); }
  td:first-child, th:first-child { text-align:left; }
</style>
