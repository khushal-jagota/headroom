<script lang="ts">
  /** The update take-over. One sheet fills the window inside a frame of the update's blue. Review's
   *  final-page type says where the update stands, the line under it says what it does now, and
   *  Review's dot field grows from the corner as it moves on. */
  import { fade } from "svelte/transition";
  import { springProgress } from "../lib/motion/springs";
  import { UPDATE_STEP_WORDS, type UpdateCoverView, type UpdateStep } from "../lib/updates/cover";
  import Button from "./Button.svelte";
  import ReviewFinalDots from "./ReviewFinalDots.svelte";
  import UpdateFlip from "./UpdateFlip.svelte";

  let { view, boot = false, oncontinue, onretry, onhidden, error }: {
    view: UpdateCoverView | null;
    boot?: boolean;
    oncontinue?: () => void;
    onretry?: () => void;
    onhidden?: () => void;
    error?: string | null;
  } = $props();
  const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let panel = $state<HTMLDialogElement>();
  $effect(() => {
    if (view && panel && !panel.open) panel.showModal();
  });

  // The time counts in place, once a second, from the press.
  let now = $state(Date.now());
  $effect(() => {
    if (!view?.step || !view.startedAt) return;
    now = Date.now();
    const timer = window.setInterval(() => { now = Date.now(); }, 1000);
    return () => window.clearInterval(timer);
  });
  const elapsed = $derived.by(() => {
    if (!view?.startedAt) return null;
    const seconds = Math.max(0, Math.floor((now - view.startedAt) / 1000));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  });

  // The dots grow with the step's place in the update, eased within the step, and stop short
  // of full until it is done. A lost connection keeps the place it had.
  const ORDER: UpdateStep[] = ["backup", "pausing", "restarting", "machines", "mac"];
  const EXPECTED_SECONDS = [20, 5, 50, 20, 10];
  let place = $state({ index: 0, since: Date.now() });
  $effect(() => {
    const index = view?.step ? ORDER.indexOf(view.step) : -1;
    if (index >= 0 && index !== place.index) place = { index, since: Date.now() };
  });
  const progress = $derived.by(() => {
    if (view?.phase === "done") return 1;
    if (view?.phase === "failed") return 0.08;
    const within = 1 - Math.exp(-Math.max(0, now - place.since) / 1000 / EXPECTED_SECONDS[place.index]!);
    return Math.min(0.97, (place.index + 0.9 * within) / ORDER.length);
  });
  const running = $derived(!!view?.step);
  const stepWords = $derived(view?.step ? UPDATE_STEP_WORDS[view.step] : "");
</script>

{#if view}
  <dialog class="cover" class:boot data-update-cover data-update-phase={view.phase}
    aria-label={view.title} bind:this={panel} oncancel={(event) => event.preventDefault()}
    in:fade={{ easing: springProgress("move").easing, duration: boot || reducedMotion() ? 0 : springProgress("move").duration }}
    out:fade={{ easing: springProgress("move").easing, duration: reducedMotion() ? 0 : springProgress("move").duration }}
    onoutroend={() => { panel?.close(); onhidden?.(); }}>
    <div class="frame" aria-hidden="true"></div>
    <div class="drag" aria-hidden="true"></div>
    <div class="sheet">
      <ReviewFinalDots animate={false} reach={0.12 + 0.88 * progress} faint={view.phase === "failed"} />
      <div class="scroll"><div class="column">
        <div role={view.phase === "failed" ? "alert" : "status"} aria-live={view.phase === "failed" ? "assertive" : "polite"}>
          <h1><UpdateFlip class="lead" text={view.title} /><UpdateFlip class="detail" text={view.lead} /></h1>
          {#if running}
            <p class="now">
              <span class="spinner" aria-hidden="true"></span>
              {#if elapsed}<span class="time">{elapsed}</span><span class="separator" aria-hidden="true">·</span>{/if}
              <UpdateFlip class="what" text={stepWords} />
            </p>
          {:else if view.phase === "failed"}
            {#if view.detail}<p class="reason">{view.detail}</p>{/if}
          {:else if view.detail}
            <p class="now"><UpdateFlip class="what" text={view.detail} /></p>
          {/if}
        </div>
        {#if view.retry || view.continue}
          <div class="actions">
            {#if view.retry}<Button variant="secondary" class="button--main" onclick={onretry}>{view.retry}</Button>{/if}
            {#if view.continue}<Button variant="primary" class="button--main" onclick={oncontinue}>{view.continue}</Button>{/if}
          </div>
        {/if}
        {#if error && view.phase === "failed"}<p class="reason" role="alert">{error}</p>{/if}
      </div></div>
    </div>
  </dialog>
{/if}

<style>
  .cover { position: fixed; inset: 0; width: 100%; height: 100dvh; max-width: none; max-height: none; margin: 0; padding: 0; border: 0; overflow: visible; background: transparent; color: var(--text-default); outline: none; }
  .cover::backdrop { background: transparent; }
  /* The ground round the sheet takes the update's blue, by the place seams' rule. Over the
     page it crossfades from the place's own colour; the sheet arrives with the cover. */
  .frame { position: absolute; inset: 0; background: color-mix(in srgb, var(--accent-bright) var(--seam-tint), var(--stage-ground)); animation: frame-in var(--seam-crossfade) var(--motion-ease) both; }
  .boot .frame { animation: none; }
  .drag { display: none; }
  :global(:root[data-desktop-window]) .drag { display: block; position: absolute; inset: 0 0 auto; height: var(--window-top-row); -webkit-app-region: drag; }
  .sheet { position: absolute; inset: var(--stage-gap); border-radius: var(--radius-lg); background: var(--surface-1); overflow: hidden; isolation: isolate; container-type: size; }
  .scroll { position: absolute; inset: 0; overflow: auto; }
  .column { width: min(var(--page-measure), 100%); margin: 0 auto; padding: 30cqh var(--page-gutter) var(--space-6); box-sizing: border-box; }
  h1 { margin: 0; font-size: var(--type-review-hero); line-height: 1.1; letter-spacing: var(--tracking-review-hero); }
  h1 :global(.lead) { color: var(--tone-strong); font-weight: 700; }
  h1 :global(.detail) { color: var(--tone-tertiary); font-weight: 600; }
  .now { display: flex; align-items: center; gap: var(--space-2); height: 18px; margin: 22px 0 0; font-size: var(--type-small); line-height: 18px; color: var(--tone-tertiary); font-variant-numeric: tabular-nums; }
  .now :global(.what) { flex: 1; min-width: 0; height: 18px; }
  .time { min-width: 30px; }
  .separator { color: var(--tone-faint); }
  .spinner { flex: none; width: 12px; height: 12px; box-sizing: border-box; border: 1.5px solid currentColor; border-right-color: transparent; border-radius: var(--radius-pill); animation: spin var(--motion-loop-spin) linear infinite; }
  .reason { margin: 22px 0 0; font-size: var(--type-small); color: var(--tone-tertiary); overflow-wrap: anywhere; user-select: text; }
  .actions { display: flex; flex-wrap: wrap; gap: var(--space-2); margin-top: var(--space-6); }
  @keyframes frame-in { from { opacity: 0; } }
  @keyframes spin { to { transform: rotate(360deg); } }
  @container (max-width: 720px) { h1 { font-size: var(--type-review-hero-compact); } }
  @media (max-width: 720px) { .sheet { inset: 0; border-radius: 0; } }
  @media (prefers-reduced-motion: reduce) { .frame, .spinner { animation: none; } }
</style>
