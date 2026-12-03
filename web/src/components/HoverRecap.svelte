<script lang="ts">
  import { recapRequestComplete } from "../lib/hoverRecap";
  import { mutateJson } from "../lib/mutate";
  import { fateSentence } from "../lib/conversation/composer";
  import type { PromptDeliveryFate } from "../lib/conversation/wire";

  let { recap, lines, target, hold }: {
    recap: string; lines: number; target: { kind: "ticket" | "manager" | "chief"; id: string } | null; hold: boolean;
  } = $props();
  let box = $state<HTMLDivElement | null>(null);
  let height = $state<number | null>(null);
  let waiting = $state(false);
  let sending = $state(false);
  let note = $state<string | null>(null);
  let uncertain = $state(false);
  let requestedText = $state("");
  let sawEmpty = $state(false);

  $effect(() => {
    if (!hold) height = null;
  });
  $effect(() => {
    if (!waiting) return;
    if (!recap) sawEmpty = true;
    else if (recapRequestComplete(recap, requestedText, sawEmpty)) waiting = false;
  });

  async function ask() {
    if (!target || waiting || sending || uncertain) return;
    height = box?.getBoundingClientRect().height ?? null;
    requestedText = recap;
    sawEmpty = !recap;
    note = null;
    uncertain = false;
    waiting = true;
    sending = true;
    try {
      const fate = await mutateJson<PromptDeliveryFate>("/api/recap-requests", {
        method: "POST", body: { target }
      });
      if (fate.fate === "refused" || fate.fate === "uncertain" || fate.fate === "suppressed") {
        note = fateSentence(fate) ?? "The recap request was not delivered.";
        uncertain = fate.fate === "uncertain";
        waiting = false;
      }
    } catch (problem) {
      note = problem instanceof Error ? problem.message : "The recap request was not delivered.";
      uncertain = problem instanceof Error && ("code" in problem) && (problem.code === "network" || problem.code === "timeout");
      if (uncertain) note = `${note} Check the result before another attempt.`;
      waiting = false;
    } finally {
      sending = false;
    }
  }
</script>

<div bind:this={box} class="recap" class:held={height !== null} style:height={height === null ? undefined : `${height}px`} data-recap-box>
  {#if target}
    <button class="action" class:waiting class:failed={note !== null} type="button" data-request-recap={`${target.kind}:${target.id}`} data-request-recap-action data-preview-tab-stop aria-disabled={waiting || sending || uncertain} aria-label={waiting ? "Writing a new recap" : note ? `${note}${uncertain ? "" : " Try again"}` : "Ask for a recap"} onclick={() => void ask()}>
      <span class="content" class:no-room={lines === 0 && !!recap && !note} data-recap-text style:--recap-lines={lines}>{note ? `${note}${uncertain ? "" : " · Try again"}` : (recap || "Ask for a recap")}</span>
      {#if waiting}<span class="shimmer" aria-hidden="true"></span><span class="waiting-label">Writing a new recap</span>
      {:else if recap && !note}<span class="ask-label" aria-hidden="true">Ask for a recap</span>{/if}
    </button>
    <span class="sr-only" role="status">{waiting ? "Writing a new recap" : note ?? ""}</span>
  {:else if recap}
    <div class="static-content" class:no-room={lines === 0} data-recap-text style:--recap-lines={lines}>{recap}</div>
  {/if}
</div>

<style>
  .recap { margin-top:var(--space-3); background:var(--rail-preview-well); border-radius:var(--radius-md); font-size:var(--rail-preview-recap-size); line-height:1.5; color:var(--tone-primary); }
  .action { position:relative; display:block; width:100%; height:100%; min-height:0; border:0; border-radius:inherit; padding:var(--space-3); color:inherit; background:transparent; font:inherit; line-height:inherit; text-align:left; cursor:pointer; overflow:hidden; transition:background var(--motion-base) var(--motion-ease); }
  .action:focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:var(--focus-offset); }
  .action:not(.waiting):hover, .action:not(.waiting):focus-visible { background:var(--surface-input-hover); }
  .content, .static-content { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:var(--recap-lines); line-clamp:var(--recap-lines); overflow:hidden; overflow-wrap:anywhere; transition:opacity var(--motion-base) var(--motion-ease); }
  .static-content { padding:var(--space-3); }
  .held .content { display:block; max-height:100%; overflow:auto; }
  .no-room { display:none; }
  .action:has(.ask-label):hover .content, .action:has(.ask-label):focus-visible .content { opacity:0; }
  .ask-label { position:absolute; inset:0; display:grid; place-items:center; opacity:0; transition:opacity var(--motion-base) var(--motion-ease); }
  .action:hover .ask-label, .action:focus-visible .ask-label { opacity:1; }
  .shimmer { position:absolute; inset:0; background:linear-gradient(105deg,#1d1d1d 25%,#393939 48%,#1d1d1d 71%); background-size:230% 100%; animation:shimmer 1.8s ease-in-out infinite; }
  @keyframes shimmer { from { background-position:100% 0; } to { background-position:-80% 0; } }
  .waiting-label, .sr-only { position:absolute; width:1px; height:1px; padding:0; margin:-1px; overflow:hidden; clip:rect(0,0,0,0); white-space:nowrap; border:0; }
  @media (prefers-reduced-motion:reduce) { .action, .content, .ask-label { transition:none; } .shimmer { animation:none; background:var(--surface-hover); } .waiting-label { position:absolute; inset:0; width:auto; height:auto; margin:0; clip:auto; display:grid; place-items:center; white-space:normal; } }
</style>
