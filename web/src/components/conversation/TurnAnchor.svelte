<script lang="ts">
  /** A turn's line: "Worked for 7m", where the turn ended.
   *
   * It stands after the last thing the turn drew, the turn's own messages and any message
   * that reached it while it ran, so it reads as that turn's end. While the newest turn runs,
   * nothing in the thread counts: the dock's row above the message box says what the
   * conversation is doing ("Working for 2m 14s", "Needs your answer"), and it stays in place
   * while the conversation is open. A turn the person stopped ends with its own stopped line
   * instead.
   *
   * At a gap, the line is never missing. An earlier turn whose background work still runs
   * after a later turn began counts here, "Working for 9m", from its start until that work
   * ends, and then says "Worked for" with the total in the same place.
   *
   * It speaks about the turn, not about its tools. It is drawn as the conversation's one
   * system line (SystemLine).
   */
  import { formatDuration, workedSentence } from "../../lib/conversation/transcript";
  import { elapsedTurnTime } from "../../lib/conversation/elapsedTime.svelte";
  import SystemLine from "./SystemLine.svelte";

  let { durationSeconds = null, workingSinceUnixMilliseconds = null, activityUncertain = false }: {
    /** How long the turn ran, its background work included, or null when nobody measured it. */
    durationSeconds?: number | null;
    /** When the turn began, while its background work still runs; null once it has ended. */
    workingSinceUnixMilliseconds?: number | null;
    /** Whether no one can say what the conversation is doing now: the spinner stops. */
    activityUncertain?: boolean;
  } = $props();
  const elapsed = elapsedTurnTime(() => workingSinceUnixMilliseconds);
  const working = $derived(workingSinceUnixMilliseconds !== null);
</script>

<div class="c2-turn" data-conversation-turn data-conversation-turn-settled={working ? "false" : "true"}>
  <SystemLine mark={working ? "spinner" : "check"} turning={!activityUncertain} data-conversation-turn-settled-head="">
    <span data-conversation-turn-label>{working ? elapsed.seconds === null ? "Working" : `Working for ${formatDuration(elapsed.seconds)}` : workedSentence(durationSeconds)}</span>
  </SystemLine>
</div>

<style>
  .c2-turn { display: flex; flex-direction: column; align-items: flex-start; min-width: 0; max-width: 100%; }
</style>
