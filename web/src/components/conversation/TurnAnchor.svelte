<script lang="ts">
  /** A turn's head: the one line in the thread that does not move.
   *
   * It appears the moment the turn starts, before there is anything to put under it, and
   * it is still there when the turn is over. It binds to what follows it — the turn's
   * first words sit 8 px under it — so it reads as that turn's line, never as a stray
   * caption between two turns.
   *
   * It speaks about the turn, not about its tools. Tool calls are Full's to show, under
   * their own summaries, so the head never counts them and never opens onto them. In Focus
   * a settled turn that said more than its answer folds those earlier messages, and the
   * head is the one place to open them.
   *
   * While the turn runs it counts, honestly, from the moment the prompt landed, in the slot
   * where "Worked for" stands once it ends. The mark leads the words inside the column.
   * It turns for as long
   * as the line shows, unless the running turn waits on the person: then it says what it needs,
   * with the still waiting dot, as the conversation's activity says. It is drawn as the
   * conversation's one system line (SystemLine).
   */
  import {
    earlierMessagesSentence,
    formatDuration,
    workedSentence
  } from "../../lib/conversation/transcript";
  import { elapsedTurnTime } from "../../lib/conversation/elapsedTime.svelte";
  import { unknownActivityText } from "../../lib/ticketMachines";
  import { waitingWords, type AskWaitingFor } from "../../lib/conversation/dockPresentation";
  import type { ConversationActivity } from "../../../../server/conversation/activity.ts";
  import SystemLine from "./SystemLine.svelte";
  import ItemIcon from "./items/ItemIcon.svelte";

  let {
    activityUncertain = false,
    activity = null,
    waitingFor = null,
    destinationName,
    settled = false,
    stopped = false,
    startedAtUnixMilliseconds = null,
    durationSeconds = null,
    toolCallCount = 0,
    foldedMessageCount = 0,
    expanded = false,
    onToggle
  }: {
    activityUncertain?: boolean;
    /** What the conversation's agent is doing now, as the server says it. */
    activity?: ConversationActivity | null;
    /** Which ask the running turn waits on, for its words. */
    waitingFor?: AskWaitingFor;
    destinationName?: string;
    settled?: boolean;
    stopped?: boolean;
    /** When the turn began, in unix milliseconds, so a reload counts from the truth. */
    startedAtUnixMilliseconds?: number | null;
    durationSeconds?: number | null;
    /** Whether the turn did any work. Never said: it only keeps the head of a turn that
     *  stopped without an ending, because its work is still there to be read in Full. */
    toolCallCount?: number;
    /** How much of what the turn said is behind this fold, once the turn has settled. */
    foldedMessageCount?: number;
    /** Whether this turn's earlier messages are showing. */
    expanded?: boolean;
    /** Opens and closes the turn's earlier messages. Absent where the reading shows them. */
    onToggle?: () => void;
  } = $props();

  // Only the running turn is unsettled, so the conversation's waiting is this turn's.
  let waiting = $derived(!settled && activity === "waiting_for_you");
  const elapsed = elapsedTurnTime(() => settled || waiting ? null : startedAtUnixMilliseconds);

  let foldLabel = $derived(workedSentence(durationSeconds));
  let foldCount = $derived(onToggle === undefined ? "" : earlierMessagesSentence(foldedMessageCount));
  // A turn that stopped without an ending, with nothing it said or did, has nothing it can
  // honestly say: its own status line already says what happened.
  let visible = $derived(!settled || !stopped || toolCallCount > 0 || foldedMessageCount > 0);
</script>

{#if visible}
  <div
    class="c2-turn"
    data-conversation-turn
    data-conversation-turn-settled={settled ? "true" : "false"}
    data-conversation-turn-stopped={stopped ? "true" : undefined}
    data-conversation-turn-expanded={expanded ? "true" : "false"}
  >
    {#if settled && foldCount !== ""}
        <!-- The one place to open what this turn said before its answer. -->
        <button
          type="button"
          class="c2-turn-fold"
          data-conversation-turn-fold
          aria-expanded={expanded}
          onclick={() => onToggle?.()}
        >
          <span class="c2-turn-fold-mark" aria-hidden="true"><ItemIcon name="check" size={14} /></span>
          <span><span data-conversation-turn-label>{foldLabel}</span> · {foldCount}</span>
        </button>
    {:else}
      <!-- One line for the live and the plain settled head. Unknown activity has no mark,
           because nothing is known to be running. -->
      <SystemLine
        mark={settled ? "check" : activityUncertain ? null : waiting ? "waiting" : "spinner"}
        role={settled ? undefined : "status"}
        data-conversation-alive={settled ? undefined : ""}
        data-conversation-turn-settled-head={settled ? "" : undefined}
      >
        {#if settled}
          <span data-conversation-turn-label>{foldLabel}</span>
        {:else if activityUncertain}
          <span data-conversation-alive-word>{unknownActivityText(destinationName)}</span>
        {:else if waiting}
          <span data-conversation-alive-word>{waitingWords(waitingFor)}</span>
        {:else}
          <span data-conversation-alive-word>{elapsed.seconds === null ? "Working" : "Working for"}</span>{#if elapsed.seconds !== null}{" "}<span data-conversation-alive-clock>{formatDuration(elapsed.seconds)}</span>{/if}
        {/if}
      </SystemLine>
    {/if}
  </div>
{/if}

<style>
  .c2-turn { display: flex; flex-direction: column; align-items: flex-start; min-width: 0; max-width: 100%; }
  /* The fold is the line itself: a 32 px row that fills when pointed at, the check in the
     mark's slot, no chevron. */
  .c2-turn-fold {
    display: flex;
    align-items: center;
    gap: var(--cv-s2);
    box-sizing: border-box;
    width: calc(100% + var(--cv-s4));
    height: 32px;
    margin: -6px calc(var(--cv-s2) * -1);
    padding: 0 var(--cv-s2);
    border: 0;
    border-radius: var(--cv-r-md);
    background: none;
    color: var(--cv-system-ink);
    font-family: var(--cv-font);
    font-size: var(--cv-type-meta);
    line-height: var(--cv-leading-meta);
    font-variant-numeric: tabular-nums;
    text-align: start;
    cursor: pointer;
    transition: background-color var(--cv-dur-fast) var(--cv-ease-out);
  }
  .c2-turn-fold:hover { background: var(--cv-control); color: var(--cv-t2); }
  .c2-turn-fold:focus-visible { outline: var(--cv-focus-width) solid var(--cv-accent); outline-offset: calc(var(--cv-focus-width) * -1); }
  .c2-turn-fold-mark { flex: none; display: grid; place-items: center; width: var(--cv-mark-slot); height: var(--cv-mark-slot); }
  @media (prefers-reduced-motion: reduce) {
    .c2-turn-fold { transition: none; }
  }
</style>
