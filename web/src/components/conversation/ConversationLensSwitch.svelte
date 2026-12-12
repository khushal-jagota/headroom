<script lang="ts">
  /** Focus and Full: two named choices rather than one control whose label is the state it is
   *  in, so which lens you are in and which you can move to are both on the screen. F moves
   *  between them (ConversationPane). */
  import type { ConversationLens } from "../../lib/conversation/lens";
  let { lens = $bindable("focus") }: { lens?: ConversationLens } = $props();
</script>

<div class="cv-segmented" role="group" aria-label="How much of the conversation to show (F)" data-conversation-lens-group>
  <button type="button" class="cv-segment" data-conversation-lens-choice="focus" aria-pressed={lens === "focus"}
    title="What is said to you (F)" onclick={() => (lens = "focus")}>Focus</button>
  <button type="button" class="cv-segment" data-conversation-lens-choice="full" aria-pressed={lens === "full"}
    title="Also the work as it happens (F)" onclick={() => (lens = "full")}>Full</button>
</div>

<style>
  /* A quiet track with the shown lens filled: 28 tall, its segments 24, radius 8 and 6. */
  .cv-segmented { display:inline-flex; flex:none; gap:2px; padding:2px; border-radius:var(--cv-r-md); background:var(--cv-surface); }
  .cv-segment { height:24px; padding:0 10px; border:0; border-radius:6px; background:transparent; color:var(--cv-t2);
    font:var(--cv-weight-body) 12.5px/24px var(--cv-font); cursor:pointer;
    transition:color var(--cv-dur-fast) var(--cv-ease-out), background-color var(--cv-dur-fast) var(--cv-ease-out); }
  .cv-segment:hover { background:var(--cv-control); color:var(--cv-ink); }
  .cv-segment[aria-pressed="true"], .cv-segment[aria-pressed="true"]:hover { background:var(--cv-control-hover); color:var(--cv-t1); font-weight:var(--cv-weight-label); }
  .cv-segment:focus-visible { outline:var(--cv-focus-width) solid var(--cv-accent); outline-offset:var(--cv-focus-offset); }
</style>
