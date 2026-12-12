<script lang="ts">
  import Horizon from "./Horizon.svelte";
  import ReviewChiefMessage from './ReviewChiefMessage.svelte';
  import ErrorLine from './ErrorLine.svelte';
  import Button from './Button.svelte';
  import ReviewTopLine from './ReviewTopLine.svelte';
  import { shortcutAttributes } from '../lib/keyboard/shortcuts';
  import type { ReviewPassAction } from '../lib/review/pass';
  import { reviewFinalStatus } from '../lib/review/return';
  import type { ReviewSummary } from '../lib/navigation/contracts';
  import { workspaceAddress } from '../lib/workspaceAddress';

  let { summary, pending = false, runningWorkerCount, returnError = null, reviewNew, reviewSkipped, messageBusy = $bindable(false) }: {
    summary: ReviewSummary | null;
    /** The queue view is one request behind. With no summary of its own to keep, the hero stays blank. */
    pending?: boolean;
    runningWorkerCount: number | null;
    returnError?: unknown;
    reviewNew: ReviewPassAction | null;
    reviewSkipped: ReviewPassAction | null;
    messageBusy?: boolean;
  } = $props();
  const blank = $derived(pending && !summary);
  const status = $derived(blank ? ['\u00a0','\u00a0'] as const : reviewFinalStatus(summary));
  const count = $derived(summary ? summary.new + summary.skipped : null);
</script>

<ReviewTopLine>
  {#snippet controls()}<Button variant="ghost" href={workspaceAddress({kind:'chief'})}>Open Chief</Button>{/snippet}
</ReviewTopLine>
<div class="review-final" data-review-empty data-review-final-count={blank ? 'pending' : count ?? 'unknown'}>
  <div class="review-final-hero">
    <div class="column">
      {#if !blank}<Horizon />{/if}
      <h2 data-review-final-status role="status"><span class="lead">{status[0]}</span> <span class="detail">{status[1]}</span></h2>
      {#if count !== null && count > 0}
        <div class="review-final-return">
          {#if reviewNew}
            <Button variant="primary" class="review-final-return-button" data-review-return="new"
              {...shortcutAttributes(reviewNew.shortcut, reviewNew.label)} disabled={reviewNew.disabled} onclick={reviewNew.run}>{reviewNew.label}</Button>
          {/if}
          {#if reviewSkipped}
            <Button variant="secondary" class="review-final-return-button" data-review-return="skipped"
              {...shortcutAttributes(reviewSkipped.shortcut, reviewSkipped.label)} disabled={reviewSkipped.disabled} onclick={reviewSkipped.run}>{reviewSkipped.label}</Button>
          {/if}
        </div>
      {/if}
      {#if returnError}<div class="review-final-error"><ErrorLine error={returnError} /></div>{/if}
    </div>
  </div>
  <div class="review-final-dock column">
    {#if runningWorkerCount !== null && runningWorkerCount > 0}
      <p class="review-final-working">{runningWorkerCount} {runningWorkerCount === 1 ? 'agent' : 'agents'} working</p>
    {/if}
    <ReviewChiefMessage onBusy={value => messageBusy = value} />
  </div>
</div>

<style>
  .column { width:100%; padding-inline:var(--page-gutter); }
  .review-final { flex:1; min-height:0; display:flex; flex-direction:column; width:100%; }
  .review-final-hero { flex:1; text-align:center; min-height:0; overflow-y:auto; scrollbar-width:none; }
  .review-final-hero .column { padding-top:max(var(--space-7), calc(16cqh - var(--page-top) - var(--page-band-height))); }
  /* The wide layout lifts the top line out of the page flow. */
  @media (min-width:721px) { .review-final-hero .column { padding-top:max(var(--space-7), calc(16cqh - var(--page-top))); } }
  h2 { margin:var(--space-4) 0 0; font-family:var(--font-display); font-size:var(--type-review-hero); line-height:1.1; letter-spacing:var(--tracking-review-hero); font-variant-numeric:tabular-nums; }
  h2 span { display:block; }
  .lead { color:var(--tone-strong); font-weight:600; }
  .detail { color:var(--tone-secondary); font:450 var(--type-page-section)/1.5 var(--font-ui); margin-top:var(--space-2); letter-spacing:0; }
  @media(max-height:630px) { .review-final-hero .column { padding-top:var(--space-4); } .review-final-hero :global(svg) { display:none; } }
  .review-final-return { margin-top:var(--space-5); display:flex; justify-content:center; flex-wrap:wrap; gap:var(--space-3); }
  .review-final-return :global(.review-final-return-button) { height:var(--button-main-height); padding-inline:calc(var(--space-3) * 1.5); }
  .review-final-error { margin-top:var(--space-3); }
  .review-final-dock { flex:none; padding-bottom:var(--space-5); }
  .review-final-working { margin:0 0 var(--space-3); color:var(--tone-tertiary); font-size:var(--type-small); font-weight:var(--weight-small); font-variant-numeric:tabular-nums; }
  @container (max-width:720px) {
    .column { padding-inline:var(--space-4); }
  }
  @container (max-width:600px) {
    h2 { font-size:var(--type-review-hero-compact); }
    .review-final-dock { padding-bottom:var(--space-3); }
  }
</style>
