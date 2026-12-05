<script lang="ts">
  /** The recap under a page title, with its age and the ask for a new one. While a recap
   *  that was asked for is awaited, its place says so. */
  import type { Snippet } from "svelte";
  import Button from "../Button.svelte";
  import ClampedText from "../ClampedText.svelte";
  import InlineEdit from "../InlineEdit.svelte";
  import MarkdownBlock from "../MarkdownBlock.svelte";
  import RecapSlot from "../RecapSlot.svelte";
  import RequestRecapAction from "../RequestRecapAction.svelte";
  import { RECAP_AGE_TICK_MS, RECAP_AWAIT_LIMIT_MS } from "../../lib/pageHeader/config";
  import type { RecapTimes } from "../../lib/pageHeader/contracts";
  import { recapAgeText, recapAwaitedUntil } from "../../lib/pageHeader/logic/recap";

  let { kind, id, recap, times, stageChanged = false, onSave, outcomes }: {
    kind: "ticket" | "manager" | "chief";
    id: string;
    recap: string;
    times: RecapTimes;
    stageChanged?: boolean;
    /** A recap that the owner can write here. Without it, the recap is only read. */
    onSave?: (raw: string) => Promise<unknown>;
    /** What became of the page's own actions, under the recap. */
    outcomes?: Snippet;
  } = $props();

  let note = $state<string | null>(null);

  let expanded = $state(false);
  let canExpand = $state(false);
  let now = $state(Date.now());
  const written = $derived(Boolean(recap.trim()));
  const awaitedUntil = $derived(recapAwaitedUntil(recap, times.requestedAt, RECAP_AWAIT_LIMIT_MS));
  const awaited = $derived(awaitedUntil !== null && now < awaitedUntil);
  // A recap being typed here stays in place, even when a new one is asked for elsewhere.
  let typing = $state(false);
  // A recap that replaces the wait arrives softly. One that was already there does not move.
  let waited = $state(false);
  $effect(() => { if (awaited) waited = true; });

  // Nothing is written when a wait runs out or a recap grows older, so the page reads the clock.
  $effect(() => {
    const until = awaitedUntil;
    const aging = times.updatedAt !== null;
    now = Date.now();
    const age = aging ? setInterval(() => { now = Date.now(); }, RECAP_AGE_TICK_MS) : undefined;
    const end = until !== null && until > Date.now()
      ? setTimeout(() => { now = Date.now(); }, until - Date.now()) : undefined;
    return () => { clearInterval(age); clearTimeout(end); };
  });
</script>

<div class="page-recap" data-page-recap>
  <RecapSlot>
    {#snippet children()}
      {#if awaited && !typing}
        <div class="page-recap-pending" role="status" data-recap-pending>Writing a new recap</div>
      {:else}
        <div class:page-recap-arrived={waited && written}
          onfocusin={() => (typing = Boolean(onSave))} onfocusout={() => (typing = false)}>
          {#if onSave}
            <ClampedText contentKey={recap} moreControl={false} bind:expanded bind:canExpand data-recap>
              <InlineEdit value={recap} markdown multiline placeholder="+ add orientation" {onSave} />
            </ClampedText>
          {:else if written}
            <ClampedText class="manager-workspace-recap" contentKey={recap} moreControl={false} bind:expanded bind:canExpand data-manager-recap>
              <MarkdownBlock text={recap} quiet="" />
            </ClampedText>
          {/if}
        </div>
      {/if}
    {/snippet}
  </RecapSlot>
  {#if !awaited}
    <div class="page-recap-meta">
      {#if written}
        {#if canExpand}<span><Button variant="ghost" class="page-recap-link" aria-expanded={expanded} data-recap-toggle onclick={() => (expanded = !expanded)}>{expanded ? "Show less" : "Show more"}</Button></span>{/if}
        {#if times.updatedAt !== null}<span data-recap-age>{recapAgeText(times.updatedAt, now)}</span>{/if}
        {#if stageChanged}<span data-recap-stage-changed>stage changed since</span>{/if}
      {:else if !onSave}
        <span>No recap yet</span>
      {/if}
      <span><RequestRecapAction {kind} {id} class="page-recap-ask" bind:note noteInline={false} /></span>
    </div>
  {/if}
  {#if note}<p class="page-recap-note" role="status" data-request-recap-note>{note}</p>{/if}
  {@render outcomes?.()}
</div>

<style>
  .page-recap { max-width:var(--page-prose-measure); margin-top:var(--page-sub-gap); overflow-wrap:anywhere; }
  /* A long recap ends in an ellipsis. Editing shows the whole text again. */
  .page-recap :global(.ticket-recap--clamped:not(:focus-within)) { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:var(--clamp-lines); line-clamp:var(--clamp-lines); }
  .page-recap-pending { min-height:calc(var(--type-body) * var(--leading-body)); color:var(--tone-tertiary); font-family:var(--font-ui); font-size:var(--type-body); line-height:var(--leading-body); animation:page-recap-in var(--motion-base) var(--motion-ease); }
  .page-recap-arrived { animation:page-recap-in var(--motion-enter) var(--motion-ease); }
  @keyframes page-recap-in { from { opacity:0; transform:translateY(2px); } }
  .page-recap-meta { display:flex; flex-wrap:wrap; align-items:center; min-height:24px; margin-top:var(--space-1); color:var(--tone-tertiary); font-family:var(--font-ui); font-size:var(--type-small); font-weight:var(--weight-small); font-variant-numeric:tabular-nums; }
  .page-recap-meta > span { display:inline-flex; align-items:center; }
  .page-recap-meta > span + span::before { content:"·"; content:"·" / ""; padding-inline:6px; }
  /* The shared button as a text control in the meta row. */
  .page-recap-meta :global(.button) { height:auto; min-height:24px; margin:0 calc(-1 * var(--space-1)); padding:0 var(--space-1); border-radius:var(--radius-sm); color:var(--tone-tertiary); font-size:inherit; font-weight:inherit; }
  .page-recap-meta :global(.request-recap-action) { color:var(--tone-secondary); }
  .page-recap-meta :global(.button:hover:not(:disabled)) { color:var(--tone-strong); }
  .page-recap-note { margin:var(--space-2) 0 0; color:var(--tone-tertiary); font-size:var(--type-small); line-height:18px; }
  @media (pointer: coarse) { .page-recap-meta :global(.button) { min-height:32px; } }
  @media (prefers-reduced-motion: reduce) { .page-recap-pending, .page-recap-arrived { animation:none; } }
</style>
