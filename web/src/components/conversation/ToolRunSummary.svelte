<script lang="ts">
  /** A run of tool calls: one row that says what the run did, and opens onto its steps.
   *
   * The work is the agent's, not the conversation's, so even Full keeps it one press
   * away. The row is the run's own sentence ("Read 1 file, searched 1 time, ran 1
   * command"); while a call is running it says that call instead, with the ring in the
   * icon's place. A failure is never folded out of sight: the row says it ("1 failed"),
   * in the same quiet ink as every other ending. Opened, the steps stand in its card.
   */
  import type { Snippet } from "svelte";
  import type { ToolRunSummary } from "../../lib/conversation/toolCallPresentation";
  import ConversationItem from "./items/ConversationItem.svelte";
  import { toolIcon } from "./items/toolIcon";

  let {
    summary,
    open = false,
    activityUncertain = false,
    onToggle,
    steps
  }: {
    summary: ToolRunSummary;
    open?: boolean;
    activityUncertain?: boolean;
    onToggle: () => void;
    /** The run's own rows, drawn in the card while it is open. */
    steps: Snippet;
  } = $props();

  let live = $derived(summary.running !== null);
  let icon = $derived(toolIcon(summary.glyphKind, summary.iconPaths));
</script>

{#snippet nest()}
  <div class="c2-run-steps" data-conversation-work-entries>{@render steps()}</div>
{/snippet}

<ConversationItem
  icon={icon.icon}
  glyph={icon.glyph}
  status={live ? "running" : "done"}
  turning={!activityUncertain}
  label={live && summary.running ? summary.running.title : summary.sentence}
  preview={live && summary.running ? summary.running.summary : null}
  previewLiteral={live && summary.running ? summary.running.summaryIsLiteral : false}
  ended={summary.failedCount > 0 ? `${summary.failedCount} failed` : null}
  {open}
  {onToggle}
  details={nest}
  data-conversation-work-summary=""
  data-conversation-work-failed={summary.failedCount > 0 ? "true" : undefined}
/>

<style>
  .c2-run-steps { display: flex; flex-direction: column; padding: var(--cv-s1) 0 var(--cv-s1) var(--cv-s5); }
</style>
