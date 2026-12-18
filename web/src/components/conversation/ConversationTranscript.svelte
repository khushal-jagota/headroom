<script lang="ts">
  /** The thread: what was said, and — folded down to its size — what was done between.
   *
   * The prompt is the only bubble, the agent is bubble-less prose, and the work in
   * between is a work log rather than a run of lines. Text still arriving is drawn at the
   * end and disappears the moment its finished row lands.
   */
  import MarkdownBlock from "../MarkdownBlock.svelte";
  import ConversationCredentialRequestCard from './ConversationCredentialRequestCard.svelte';
  import { MessageExits } from "../../lib/conversation/messageExits";
  import ViewItem from "./view/ViewItem.svelte";
  import UserMessage from "./UserMessage.svelte";
  import WorkerStepMessage from "./WorkerStepMessage.svelte";
  import type { SentMessage } from "../../lib/conversation/sentMessages/fate";
  import { reconcileDisplaySlots, type MessageDisplaySlot } from "../../lib/conversation/displaySlots";
  import MessagePieces from "./MessagePieces.svelte";
  import MessageActions from "./MessageActions.svelte";
  import TurnAnchor from "./TurnAnchor.svelte";
  import WorkGroup from "./WorkGroup.svelte";
  import TranscriptStatusRow from "./TranscriptStatusRow.svelte";
  import SystemLine from "./SystemLine.svelte";
  import TicketCreatedRow from "./TicketCreatedRow.svelte";
  import ProposalRow from "./ProposalRow.svelte";
  import ConversationItem from "./items/ConversationItem.svelte";
  import AskItem from "./items/AskItem.svelte";
  import MessageSentItem from "./items/MessageSentItem.svelte";
  import { SUBAGENT_LABEL } from "../../lib/conversation/toolCallPresentation";
  import { isPromptRow, type TranscriptRow } from "../../lib/conversation/transcript";
  import {
    type ThreadItem
  } from "../../lib/conversation/threadLayout";
  import {
    conversationThreadItemsForLens,
    type ConversationLens
  } from "../../lib/conversation/lens";
  import {
    AUTOMATIC_COMPACTION_NOT_CONFIRMED_SENTENCE,
    CONTEXT_COMPACTED_SENTENCE,
    promptLabelFor,
    turnEndingStatus,
    PROMPT_DISCARDED_SENTENCE,
    TURN_STOPPED_STATUS,
  } from "../../lib/conversation/transcript";
  import { modelDisplayName } from "../../lib/conversation/composer";
  import type { BackendModel } from "../../lib/conversation/wire";
  import { SvelteMap, SvelteSet } from "svelte/reactivity";

  let {
    activityUncertain = false,
    destinationName,
    rows,
    visibleRows,
    lens,
    conversationId,
    models = [],
    ownSenderLabel = null,
    projectedItems = null,
    narration = null,
    commandName = null,
    taskGone = false,
    outgoingMessages = [], onStopDrawingMessage, onSendAgain
  }: {
    outgoingMessages?: readonly SentMessage[];
    onStopDrawingMessage?: (id: string) => Promise<void> | void;
    onSendAgain?: (id: string) => Promise<void> | void;
    projectedItems?: readonly ThreadItem[] | null;
    /** The slash command a command reply answers ("/status"), when the thread holds it. */
    commandName?: string | null;
    /** A background task with no ending that the conversation no longer runs. */
    taskGone?: boolean;
    /** v6: whether an agent message is the turn's narration (not its final message, or any
     *  message while the turn is live), when the caller knows its turn. Null: told by toOwner. */
    narration?: boolean | null;
    activityUncertain?: boolean;
    destinationName?: string;
    rows: readonly TranscriptRow[];
    visibleRows: readonly TranscriptRow[];
    lens: ConversationLens;
    /** Which conversation these rows belong to, so a piece naming a file it kept has
     *  somewhere to fetch it from. */
    conversationId: string;
    models?: readonly BackendModel[];
    /** Moves whenever a live frame arrives, so a running turn can say it is alive. */
    /** The label this pane sends under. Messages carrying it are yours, and yours are
     *  not labelled — you know who wrote them. Everyone else's still are. */
    ownSenderLabel?: string | null;
  } = $props();

  let items = $derived<readonly ThreadItem[]>(projectedItems ?? conversationThreadItemsForLens(rows, visibleRows, lens));
  // Opening a turn opens every run inside it, so there is one place to open a turn
  // rather than one per batch of tool calls in it.
  let expandedTurns = $state<Record<string, boolean>>({});
  // Which tool calls the reader opened, and the whole output each of them fetched. A
  // settling turn folds its work away, which destroys those rows, so the answer is kept
  // here — by the thread, which outlives every fold in it — and keyed by tool call id
  // rather than by where the row sat on the page.
  let openToolCallRows = new SvelteSet<string>();
  let wholeToolCallDetails = new SvelteMap<string, string>();
  // A settled turn reads as one paragraph you can open. Everything it said on the way to
  // that paragraph is dropped from the thread until its fold is opened, and comes back in
  // the place it happened rather than gathered up at the end.
  let shown = $derived(
    lens === "full" ? items : items.filter(
      (item) =>
        item.kind !== "row" ||
        item.behindTheFoldOf === null ||
        expandedTurns[item.behindTheFoldOf] === true
    )
  );

  type Display = MessageDisplaySlot<ThreadItem>;
  const exits = new MessageExits<Display>();
  let exitRevision = $state(0);
  let previousDisplay: Display[] = [];
  let localSlots: Display[] = [];
  let slotsConversation: string | null = null;
  const display = $derived.by(() => {
    exitRevision;
    if (slotsConversation !== conversationId) { localSlots = []; previousDisplay = []; slotsConversation = conversationId; }
    const place = new Map(shown.map((item, index) => [item, index + 1]));
    const next = reconcileDisplaySlots(localSlots, shown, item => ({
      key: item.key, order: { sequence: place.get(item) ?? 0, slot: 0 },
      messageId: item.kind === 'row' && 'senderMessageId' in item.row ? item.row.senderMessageId ?? null : null
    }), outgoingMessages);
    const retained = exits.retain(next, previousDisplay, () => { exitRevision += 1; });
    localSlots = retained.filter(slot => slot.local !== null);
    previousDisplay = retained;
    return retained;
  });

  function runValuesLine(model: string | null, reasoningEffort: string | null): string {
    const parts = [modelDisplayName(models, model) ?? "the backend's own model"];
    // The effort is said as the composer says it: "High".
    if (reasoningEffort) parts.push(reasoningEffort.charAt(0).toUpperCase() + reasoningEffort.slice(1));
    return `Model changed to ${parts.join(" · ")}`;
  }

  /** Which items the reader opened, by row key. Each row draws its own transcript, so this
   *  lives as long as the row. */
  let openItems = new SvelteSet<string>();
  function toggleItem(key: string): void {
    if (openItems.has(key)) openItems.delete(key);
    else openItems.add(key);
  }
  function oneLine(text: string): string {
    return text.replace(/\s+/g, " ").trim();
  }
  /** Whether a line's preview, cut at its width, could leave words out. */
  function saysMoreThanItsLine(text: string): boolean {
    return text.includes("\n") || text.length > 72;
  }
  /** How a background task ended, when that is not the ordinary end. */
  function taskEnding(taskStatus: string | null): string | null {
    if (taskStatus === "timed_out") return "Timed out";
    return taskStatus === "failed" ? "Failed" : taskStatus === "killed" || taskStatus === "stopped" ? "Stopped" : null;
  }

</script>

<div class="c2-transcript" data-conversation-transcript>
  {#each display as slot (slot.key)}
    {@const item = slot.item}
    {#if slot.local !== null}
      <ViewItem itemKey={item?.key ?? slot.key} displayKey={slot.key} registerDisplayNode={exits.register} rhythm="turn">
      <UserMessage presentationRowKey={item?.key ?? null} row={item?.kind === 'row' && isPromptRow(item.row) ? item.row : null} local={slot.local} {conversationId} {ownSenderLabel} {onStopDrawingMessage} {onSendAgain}/>
      </ViewItem>
    {:else if item !== null}
    {#if item.kind === "turn"}
      <!-- Only a finished turn has a line in the thread; the dock's row says a running one. -->
      {#if item.settled && !item.stopped}<TurnAnchor durationSeconds={item.durationSeconds} />{/if}
    {:else if item.kind === "work_group"}
      <!-- Focus shows no tool calls at all; Full keeps each run behind its own summary. -->
      <WorkGroup {activityUncertain}
        openRows={openToolCallRows}
        wholeDetails={wholeToolCallDetails}
        entries={item.entries}
        hidden={lens !== "full"}
        {conversationId}
      />
    {:else if item.row.kind === "prompt" && item.row.workerStep}
      <WorkerStepMessage opener={item.row.workerStep} {lens} {conversationId} />
    {:else if isPromptRow(item.row)}
      <UserMessage presentationRowKey={item.key} row={item.row} {conversationId} {ownSenderLabel}/>
    {:else if item.row.kind === "agent_turn_started"}
      <SystemLine mark="dot" data-conversation-row="agent_turn_started">{item.row.reason}</SystemLine>
    {:else if item.row.kind === "background_task_started" || item.row.kind === "background_task_ended"}
      <!-- One row for the task's whole life: the ring while it runs, its icon once it ends. -->
      {@const subagent = item.row.kind === "background_task_started" && item.row.launchesSubagent}
      {@const taskStatus = item.row.taskStatus}
      <ConversationItem icon={subagent ? "agent" : "background"} status={taskStatus === null && !taskGone ? "running" : "done"} turning={!activityUncertain}
        label={subagent ? SUBAGENT_LABEL : "Background task"} preview={item.row.taskDescription} ended={taskEnding(taskStatus)}
        data-conversation-row={item.row.kind} data-conversation-task-status={taskStatus ?? (taskGone ? "gone" : "running")}/>
    {:else if item.row.kind === "message_to_agent"}
      <MessageSentItem row={item.row} {conversationId}/>
    {:else if item.row.kind === "agent_message"}
      <!-- A message written to the person is never narration, whenever in its turn it came. -->
      {@const isNarration = lens === "full" && !item.row.toOwner && (narration ?? true)}
      <!-- In Full the agent's own narration sits beside what it said to the person. The
           narration steps back a tone and a size, so a message to the person reads as the
           turn's voice by tone and weight alone, with no rule or label beside it. -->
      <article class="chat-a" class:chat-a--narration={isNarration} data-conversation-row="agent_message" data-conversation-to-owner={item.row.toOwner ? "" : undefined} data-conversation-source-key={item.row.key}>
        <MessagePieces presentationRowKey={item.key} content={item.row.content} {conversationId} />
        <MessageActions content={item.row.content} createdAt={item.row.createdAt} />
      </article>
    {:else if item.row.kind === "streaming_agent_message"}
      <article class="chat-a c2-streaming" data-conversation-row="streaming">
        <MarkdownBlock text={item.row.text} />
      </article>
    {:else if item.row.kind === 'credential_request'}
      <ConversationCredentialRequestCard request={item.row.request} />
    {:else if item.row.kind === "permission_ask" || item.row.kind === "user_input"}
      <!-- Waiting, the card above the composer asks it and this row says so; answered or
           over, this row is its record. -->
      <AskItem row={item.row} {activityUncertain} {destinationName} {conversationId}/>
    {:else if item.row.kind === "model_changed"}
      <SystemLine mark="model" role="separator" data-conversation-row="model_changed">{runValuesLine(item.row.model, item.row.reasoningEffort)}</SystemLine>
    {:else if item.row.kind === "context_compacted"}
      <!-- The seam the old pane drew for the same thing, in the same stylesheet. What was
           before it has gone from the agent's memory, and a thread that just stopped
           mentioning it would read as an agent that forgot. -->
      <SystemLine mark="compact" role="separator" data-conversation-row="context_compacted">{CONTEXT_COMPACTED_SENTENCE}</SystemLine>
    {:else if item.row.kind === "safety_check_refused"}
      {@const reason = item.row.reason}
      {@const key = item.key}
      <ConversationItem icon="shield-x" label="Safety check blocked" preview={item.row.toolName} previewLiteral
        open={openItems.has(key)} onToggle={() => toggleItem(key)}
        detailsWords={reason ?? undefined} data-conversation-row="safety_check_refused"/>
    {:else if item.row.kind === "system_notice"}
      <!-- What the model's side said about itself (a rate limit, a retry). A long one opens
           onto the whole of it. -->
      {@const text = item.row.noticeText}
      {@const key = item.key}
      <ConversationItem icon="model" label="Model" preview={oneLine(text)}
        open={openItems.has(key)} onToggle={() => toggleItem(key)}
        detailsWords={saysMoreThanItsLine(text) ? text : undefined} copyText={saysMoreThanItsLine(text) ? () => text : undefined}
        data-conversation-row="system_notice"/>
    {:else if item.row.kind === "ticket_created"}
      <TicketCreatedRow ticketId={item.row.ticketId} title={item.row.title} />
    {:else if item.row.kind === "proposal_filed" || item.row.kind === "proposal_decided"}
      <ProposalRow ticketId={item.row.ticketId} ticketTitle={item.row.ticketTitle} fieldLabel={item.row.fieldLabel}
        decision={item.row.kind === "proposal_decided" ? item.row.decision : null} />
    {:else if item.row.kind === "command_reply"}
      <!-- The backend answered a slash command itself. Its words are kept whole, quiet and
           in the tool voice, because they are the backend's output rather than the agent's. -->
      {@const reply = item.row.replyText}
      {@const key = item.key}
      <ConversationItem icon="command" label="Command" preview={commandName ?? null} previewLiteral
        open={openItems.has(key)} onToggle={() => toggleItem(key)}
        detailsOutput={reply} copyText={() => reply} data-conversation-row="command_reply"/>
    {:else if item.row.kind === "turn_ended" && item.row.automaticCompactionResult === "not_compacted"}
      <SystemLine role="status" data-conversation-row="turn_ended">{AUTOMATIC_COMPACTION_NOT_CONFIRMED_SENTENCE}</SystemLine>
    {:else if item.row.kind === "turn_ended" && turnEndingStatus(item.row.ending, item.row.errorSummary) !== null}
      <TranscriptStatusRow status={turnEndingStatus(item.row.ending, item.row.errorSummary)!} role={item.row.ending === "failed" ? "alert" : "status"} data-conversation-row="turn_ended"/>
    {:else if item.row.kind === "turn_stopped"}
      <TranscriptStatusRow status={TURN_STOPPED_STATUS} role="status" data-conversation-row="turn_stopped"/>
    {/if}
    {/if}
  {/each}
</div>

<style>
  .c2-transcript { display: contents; }
  .chat-a { position: relative; }
</style>
