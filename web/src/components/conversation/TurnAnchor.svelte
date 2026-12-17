<script lang="ts">
  /** A finished turn's line: "Worked for 7m", where the turn ended.
   *
   * It stands after the last thing the turn drew, the turn's own messages and any message
   * that reached it while it ran, so it reads as that turn's end. While a turn runs, nothing
   * in the thread counts: the dock's row above the message box says what the conversation is
   * doing ("Working for 2m 14s", "Needs your answer"), and it stays in place while the
   * conversation is open. A turn the person stopped ends with its own stopped line instead.
   *
   * It speaks about the turn, not about its tools. It is drawn as the conversation's one
   * system line (SystemLine).
   */
  import { workedSentence } from "../../lib/conversation/transcript";
  import SystemLine from "./SystemLine.svelte";

  let { durationSeconds = null }: {
    /** How long the turn ran, its background work included, or null when nobody measured it. */
    durationSeconds?: number | null;
  } = $props();
</script>

<div class="c2-turn" data-conversation-turn data-conversation-turn-settled="true">
  <SystemLine mark="check" data-conversation-turn-settled-head="">
    <span data-conversation-turn-label>{workedSentence(durationSeconds)}</span>
  </SystemLine>
</div>

<style>
  .c2-turn { display: flex; flex-direction: column; align-items: flex-start; min-width: 0; max-width: 100%; }
</style>
