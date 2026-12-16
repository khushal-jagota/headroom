<script lang="ts">
  /** One tool call, as one conversation item: what was done, to what, and how it ended.
   *
   * Closed, it is one sentence ("Ran npm run check · Failed"). Its output is behind it,
   * because a thread that pastes a whole directory listing into the conversation is a file
   * the owner has to scroll past to find the reply. Opened, the output is capped and
   * scrolls in place, so no single row can push the rest of the conversation off the
   * screen. While the call runs, the ring stands in its icon's place.
   *
   * A call that runs a subagent is not a step: it is "Subagent" and the task, and it opens
   * onto the subagent's report. It is still while it runs with nothing to show.
   *
   * Whether this row is open is not this row's to keep. A turn that ends puts its work
   * behind a fold, which destroys these rows, so the answer belongs to the thread and is
   * handed back when the row is drawn again.
   */
  import { presentToolCall } from "../../lib/conversation/toolCallPresentation";
  import type { ToolCallRow } from "../../lib/conversation/transcript";
  import type { SvelteMap, SvelteSet } from "svelte/reactivity";
  import { DiagnosticExpiredError, DIAGNOSTIC_EXPIRED_MESSAGE } from "../../lib/conversation/diagnosticExpiry";
  import { readToolCallDetail } from "../../lib/conversation/wire";
  import ConversationItem from "./items/ConversationItem.svelte";
  import { toolIcon } from "./items/toolIcon";

  /** Outputs longer than this are drawn as one text run, not line by line. */
  const MARKED_LINES_MAXIMUM = 2_000;
  /** A line that says something broke leads with that word in the failure ink. */
  const PROBLEM_WORD = /\b(?:error|Error|ERROR|FAIL|FAILED|Failed|panic|fatal)\b/;

  let {
    row,
    conversationId,
    activityUncertain = false,
    openRows,
    wholeDetails,
    nested = false
  }: {
    row: ToolCallRow;
    conversationId: string;
    activityUncertain?: boolean;
    /** Which rows the reader has opened, by tool call id. Owned by the thread. */
    openRows: SvelteSet<string>;
    /** The whole output of every row the reader opened, so a row that is drawn again
     *  does not ask the server for text it already has. */
    wholeDetails: SvelteMap<string, string>;
    /** A step inside "Several steps", drawn in that row's card. */
    nested?: boolean;
  } = $props();

  let detailFailed = $state(false);
  let detailExpired = $state(false);
  /** One request at a time, however often the effect below is woken. */
  let selectedDetail = $state<string | null>(null);

  let open = $derived(openRows.has(row.toolCallId));
  let presentation = $derived(presentToolCall(row));
  let shownDetail = $derived(selectedDetail ?? wholeDetails.get(row.toolCallId) ?? presentation.detail);
  let outputLines = $derived((shownDetail ?? "").replace(/\n$/, "").split("\n"));
  let markedLines = $derived(outputLines.length <= MARKED_LINES_MAXIMUM ? outputLines.map(markProblem) : null);
  let hasOutput = $derived(Boolean(shownDetail) || row.cappedDetailSequence !== null);
  let icon = $derived(presentation.subagent ? { icon: "agent" as const, glyph: null } : toolIcon(presentation.glyphKind, presentation.iconPaths));

  function markProblem(line: string): { before: string; word: string; after: string } {
    const found = PROBLEM_WORD.exec(line);
    return found === null
      ? { before: line, word: "", after: "" }
      : { before: line.slice(0, found.index), word: found[0], after: line.slice(found.index + found[0].length) };
  }

  function toggle(): void {
    if (openRows.has(row.toolCallId)) {
      openRows.delete(row.toolCallId);
      return;
    }
    detailFailed = false;
    detailExpired = false;
    openRows.add(row.toolCallId);
  }

  // An open carries only the start of a long output. The rest is asked for when the row
  // is open and the thread does not hold it yet, which covers both the reader opening
  // this row and a row drawn again already open.
  $effect(() => {
    const at = row.cappedDetailSequence;
    const id = row.toolCallId;
    if (!open || at === null || wholeDetails.has(id) || detailFailed) return;
    const controller = new AbortController();
    void readToolCallDetail(conversationId, at, controller.signal).then(whole => {
      if (controller.signal.aborted || whole === null) return;
      selectedDetail = whole;
      if (whole.length * 2 <= 512 * 1024) wholeDetails.set(id, whole);
    }).catch(reason => {
      if (!controller.signal.aborted) { detailFailed = true; detailExpired = reason instanceof DiagnosticExpiredError; }
    });
    return () => { controller.abort(); selectedDetail = null; };
  });
</script>

{#snippet output()}
  {#if presentation.summaryInFull}<pre data-conversation-tool-call-in-full>{presentation.summaryInFull}</pre>{/if}
  {#if hasOutput}
    <pre data-conversation-tool-output>{#if markedLines !== null}{#each markedLines as line, index (index)}{line.before}{#if line.word}<span class="c2-tool-problem">{line.word}</span>{/if}{line.after}{index < markedLines.length - 1 ? "\n" : ""}{/each}{:else}{shownDetail ?? ""}{/if}</pre>
  {:else}
    <pre data-conversation-tool-no-output>{presentation.outcome === "running" ? "No output yet." : "No output."}</pre>
  {/if}
  {#if detailFailed}
    <div class="cv-item-words" data-conversation-tool-detail-failed>{detailExpired ? DIAGNOSTIC_EXPIRED_MESSAGE : "The rest of this output did not load."}</div>
  {/if}
{/snippet}

<ConversationItem
  icon={icon.icon}
  glyph={icon.glyph}
  status={presentation.outcome === "running" ? "running" : "done"}
  turning={!activityUncertain}
  label={presentation.title}
  preview={presentation.summary}
  previewLiteral={presentation.summaryIsLiteral}
  previewTitle={presentation.summaryInFull ?? presentation.summary ?? undefined}
  ended={presentation.ended}
  {open}
  {nested}
  onToggle={toggle}
  details={presentation.subagent && presentation.outcome === "running" && !hasOutput ? undefined : output}
  copyText={hasOutput ? () => shownDetail ?? "" : undefined}
  data-conversation-row="tool_call"
  data-conversation-tool={row.toolCallId}
  data-conversation-tool-status={row.status}
  data-conversation-tool-outcome={presentation.outcome}
  data-conversation-subagent={presentation.subagent ? "" : undefined}
/>

<style>
  .c2-tool-problem { color: var(--cv-failure-ink); }
</style>
