<script lang="ts">
  import { MessageExits } from '../../../lib/conversation/messageExits';
  import { reconcileDisplaySlots, isMessageRow, viewSlotItem, type MessageDisplaySlot } from '../../../lib/conversation/displaySlots';
  import type { SentMessage } from '../../../lib/conversation/sentMessages/fate';
  import ProjectedMessage from './ProjectedMessage.svelte';
  import { transcriptHistoryEdges, rowForBody } from '../../../lib/conversation/view/presentation';
  import { summarizeToolRun } from '../../../lib/conversation/toolCallPresentation';
  import type { ToolRunCounts } from '../../../lib/conversation/toolRunKind';
  import type { ToolCallRow as ToolCallRowType } from '../../../lib/conversation/transcript';
  import ToolRunSummary from '../ToolRunSummary.svelte';
  import { untrack } from 'svelte';
  import { SvelteMap, SvelteSet } from 'svelte/reactivity';
  import type { ConversationViewReader } from '../../../lib/conversation/view/reader.svelte';
  import { compareItems } from '../../../lib/conversation/view/reader.svelte';
  import type { ConversationViewItem, ViewHistoryScope, ViewPageCursor } from '../../../lib/conversation/view/contracts';
  import type { BackendModel } from '../../../lib/conversation/wire';
  import TurnAnchor from '../TurnAnchor.svelte';
  import ProjectedRow from './ProjectedRow.svelte';
  import ViewItem from './ViewItem.svelte';
  import LiveOutput from './LiveOutput.svelte';
  import TranscriptStatusRow from '../TranscriptStatusRow.svelte';
  import SystemLine from '../SystemLine.svelte';
  import { isOwnMessage, TURN_STOPPED_STATUS } from '../../../lib/conversation/transcript';
  let { activityUncertain = false,
    destinationName, reader, models, ownSenderLabel, outgoingMessages = [], withdrawnDisplayIds = new Set<string>(), onStopDrawingMessage, onSendAgain }: {
      outgoingMessages?: readonly SentMessage[];
      withdrawnDisplayIds?: ReadonlySet<string>;
      onStopDrawingMessage?: (id:string)=>Promise<void>|void;
      onSendAgain?: (id:string)=>Promise<void>|void;
      activityUncertain?: boolean;
    destinationName?: string;
      reader: ConversationViewReader;
      models: readonly BackendModel[];
      ownSenderLabel: string | null;
  } = $props();
  let openRows = $derived(reader.openTools);
  let wholeDetails = new SvelteMap<string, string>();
  // Only a deferred ending needs a body read to discover that it has no visual
  // output. Keep the disposition, not the body, and bind it to that exact version.
  let emptyEndings = new SvelteMap<string, string>();
  // Which runs of tool calls the reader opened in Full. Every run starts closed.
  let openRuns = new SvelteSet<string>();
  const everyItem = $derived.by(() => { const map = new Map<string, ConversationViewItem>(); for (const page of reader.pages)
      for (const item of page.items)
          map.set(item.key, item); return map; });
  /** A run of more than one call stands behind its summary; a run of one is its own row. */
  function summarized(group: ConversationViewItem | undefined): boolean {
      return group?.kind === 'work_group' && group.entry_count > 1;
  }
  /** A tool call outside every run: a subagent. */
  function standsAlone(item: ConversationViewItem & { kind: 'row' }): boolean {
      return item.work_group_key === null && (item.body.kind !== 'inline' || item.body.value.kind !== 'tool_call' || item.body.value.launches_subagent);
  }
  /** Each run's steps, in order, for its card. */
  const runSteps = $derived.by(() => {
      const steps = new Map<string, (ConversationViewItem & { kind: 'row' })[]>();
      for (const item of [...everyItem.values()].sort(compareItems))
          if (item.kind === 'row' && item.row_kind === 'tool_call' && item.work_group_key !== null)
              steps.set(item.work_group_key, [...(steps.get(item.work_group_key) ?? []), item]);
      return steps;
  });
  const items = $derived.by(() => { const map = everyItem; return [...map.values()].filter(item => {
      // Focus is focus, and so is Team: no step, no run and no count of them is drawn there. A
      // subagent is not a step: it stands alone, outside every run, and both show it.
      if (reader.lens !== 'full' && (item.kind === 'work_group' || item.kind === 'row' && item.row_kind === 'tool_call' && !standsAlone(item))) return false;
      // The steps of a run of several are drawn in its row's card, not in the thread.
      if (item.kind === 'row' && item.row_kind === 'tool_call' && item.work_group_key !== null && summarized(map.get(item.work_group_key))) return false;
      if (reader.lens === 'full' || item.kind !== 'row' || item.fold_rule !== 'earlier_message' || item.turn_key === null)
      return true; const turn = map.get(item.turn_key); return turn?.kind !== 'turn' || !turn.settled || turn.latest_message_key === item.key || reader.isExpanded({ kind: 'turn', key: turn.key }); }).sort(compareItems); });
  /** What the server counted of a closed run's calls, for its line before they are at hand. */
  function countedRun(group: ConversationViewItem & { kind: 'work_group' }): ToolRunCounts | null {
      const counted = group.call_summary;
      return counted === undefined ? null : { kinds: counted.kinds as ToolRunCounts['kinds'], failedCount: counted.failed_count };
  }
  /** Open or close a run. Opening it is what asks for its calls, once. */
  function toggleRun(groupKey: string): void {
      if (openRuns.has(groupKey)) { openRuns.delete(groupKey); return; }
      openRuns.add(groupKey);
      if (!reader.pages.some(page => page.scope.kind === 'work_group' && page.scope.key === groupKey))
          void reader.expand({ kind: 'work_group', key: groupKey }, true);
  }
  /** Each run's calls that are at hand, as rows, for its summary line. */
  const runRows = $derived.by(() => {
      const rows = new Map<string, ToolCallRowType[]>();
      for (const item of [...everyItem.values()].sort(compareItems)) {
          if (item.kind !== 'row' || item.row_kind !== 'tool_call' || item.work_group_key === null || item.body.kind !== 'inline') continue;
          const row = rowForBody(item, item.body.value);
          if (row.kind !== 'tool_call') continue;
          rows.set(item.work_group_key, [...(rows.get(item.work_group_key) ?? []), row]);
      }
      return rows;
  });
  const historyEdges = $derived(transcriptHistoryEdges(reader.pages, items));
  const exits = new MessageExits<MessageDisplaySlot>();
  let exitRevision = $state(0);
  let previousDisplay: MessageDisplaySlot[] = [];
  let ledger: MessageDisplaySlot[] = [];
  let ledgerConversation: string | null = null;
  const displaySlots = $derived.by(() => {
    exitRevision;
    if (ledgerConversation !== reader.id) { ledger = []; previousDisplay = []; ledgerConversation = reader.id; }
    const next = reconcileDisplaySlots(ledger, items, viewSlotItem, outgoingMessages, withdrawnDisplayIds, reader.coverage);
    // A confirmed queue destination transfers the display slot immediately. It is
    // not a dismissal, so retaining a fading transcript copy would draw it twice.
    const previous = previousDisplay.filter(slot => !withdrawnDisplayIds.has(slot.key));
    const retained = exits.retain(next, previous, () => { exitRevision += 1; });
    ledger = retained.filter(slot => slot.local !== null);
    previousDisplay = retained;
    return retained;
  });
  const workTurn = $derived(reader.status?.rest.background_work);
  const background = $derived(reader.status?.activity === 'background');
  /** The newest turn held: the one the dock's row speaks for. */
  const newestTurnKey = $derived.by(() => {
      let newest: ConversationViewItem | null = null;
      for (const item of everyItem.values())
          if (item.kind === 'turn' && (newest === null || compareItems(item, newest) > 0)) newest = item;
      return newest?.key ?? null;
  });
  /** A turn has one line in the thread, "Worked for 7m", and it stands where the turn ended:
   *  after the last item the turn drew, a message that steered into it included. A turn's gap
   *  never stands without it. While the newest turn runs, its background work included, the
   *  thread draws no clock: the dock's row above the message box says what the conversation is
   *  doing. A later turn ends that: an earlier turn whose background work still runs then ends
   *  with its line too, counting ("Working for 9m") until that work ends. A turn the person
   *  stopped ends with its own stopped line ("Stopped after 8m 45s"), which already says how
   *  long it ran. */
  function turnLineDrawn(item: ConversationViewItem & { kind: 'turn' }): boolean {
      const running = !item.settled || (stillWorking(item) && item.key === newestTurnKey);
      return !running && !item.stopped && item.ending !== 'interrupted';
  }
  /** Whether this settled turn's background work still runs. */
  function stillWorking(item: ConversationViewItem & { kind: 'turn' }): boolean {
      return background && workTurn?.key === item.key;
  }
  /** The thread's slots with each turn moved to just after the last slot of that turn. */
  const drawnSlots = $derived.by(() => {
      const turnOf = (item: ConversationViewItem | null): string | null =>
          item === null ? null : item.kind === 'turn' ? item.key : item.turn_key;
      const lastSlot = new Map<string, number>();
      displaySlots.forEach((slot, index) => { const key = turnOf(slot.item); if (key !== null) lastSlot.set(key, index); });
      const after = new Map<number, MessageDisplaySlot[]>();
      const result: MessageDisplaySlot[] = [];
      displaySlots.forEach((slot, index) => {
          const end = slot.item?.kind === 'turn' ? lastSlot.get(slot.item.key) ?? index : index;
          if (end > index) after.set(end, [...(after.get(end) ?? []), slot]);
          else result.push(slot);
          result.push(...(after.get(index) ?? []));
      });
      return result;
  });
  function hasPresentation(item: ConversationViewItem): boolean {
      if (item.kind === 'turn')
          return turnLineDrawn(item);
      // In Full a run of more than one call is drawn as its summary line.
      if (item.kind === 'work_group')
          return reader.lens === 'full' && item.entry_count > 1;
      if (item.row_kind === 'token_usage')
          return false;
      if (item.row_kind !== 'turn_ended')
          return true;
      if (item.body.kind === 'deferred')
          return emptyEndings.get(item.key) !== endingVersion(item.body.reference);
      const body = item.body.value;
      return body.kind !== 'turn_ended' || body.ending !== 'completed' || body.automatic_compaction_result === 'not_compacted';
  }
  function endingVersion(reference: { body_id: string; version: string }): string {
      return JSON.stringify([reference.body_id, reference.version]);
  }
  /** Where each drawn item stands in the thread's rhythm (design direction 2.5). The server's
   *  turn is the one boundary of a piece of work: "Worked for" ends it, and the turn's gap
   *  marks where it starts and where it ends. Inside one turn, rows stay together. Apart from
   *  that, only the person's own message stands a turn's gap from what is around it, and a
   *  message keeps its hover row's room under it. Items that draw nothing take no space. */
  type Rhythm = 'first' | 'turn' | 'break' | 'meta' | 'block' | 'row' | 'none';
  type Beat = 'own' | 'end' | 'work' | 'prose' | 'other';
  /** The record kinds drawn as one conversation item row (icon · label · preview). A message
   *  from another agent or from Panels is one too, and so is an agent-started turn's line. */
  const ITEM_ROWS: ReadonlySet<string> = new Set(['tool_call', 'background_task_started', 'background_task_ended', 'message_to_agent', 'safety_check_refused', 'system_notice', 'command_reply', 'ticket_created', 'proposal_filed', 'proposal_decided', 'permission_ask', 'user_input', 'credential_request', 'agent_turn_started']);
  /** Whether a message row is the person's own: the same check that draws it as their bubble.
   *  A body too large to arrive with the page is taken to be theirs until it is read, as before.
   *  A refused, uncertain or discarded message can carry no sender; its label decides. */
  function ownMessage(item: ConversationViewItem & { kind: 'row' }): boolean {
      const body = item.body.kind === 'inline' ? item.body.value : null;
      if (body === null || (body.kind !== 'prompt' && body.kind !== 'prompt_refused' && body.kind !== 'prompt_uncertain' && body.kind !== 'prompt_discarded')) return true;
      return isOwnMessage(body.sender ?? null, body.sender_label, ownSenderLabel);
  }
  const presentation = $derived.by(() => {
      const result = new Set<string>();
      for (const item of items)
          if (hasPresentation(item))
              result.add(item.key);
      return result;
  });
  /** The turn each row that opens one opens: the server places a turn at its opening row. */
  const openedTurns = $derived.by(() => {
      const result = new Map<number, string>();
      for (const item of everyItem.values())
          if (item.kind === 'turn')
              result.set(item.order.sequence, item.key);
      return result;
  });
  /** The server's turn an item belongs to. A row that opens a turn belongs to that turn. */
  function turnOf(item: ConversationViewItem | null): string | null {
      if (item === null) return null;
      if (item.kind === 'turn') return item.key;
      if (item.kind === 'row') return openedTurns.get(item.order.sequence) ?? item.turn_key;
      return item.turn_key;
  }
  const layout = $derived.by(() => {
      const result = new Map<string, Rhythm>();
      const before = new Set<string>();
      for (const boundary of historyEdges)
          if (boundary.anchorKey !== null && boundary.direction === 'older')
              before.add(boundary.anchorKey);
      let previous: Beat | null = null;
      let previousTurn: string | null = null;
      for (const slot of drawnSlots) {
          const item = slot.item;
          // A held page edge does not establish who is adjacent across the gap.
          if (item !== null && before.has(item.key)) previous = null;
          let beat: Beat | null;
          if (slot.local !== null) beat = 'own';
          else if (item === null || !presentation.has(item.key) && !isMessageRow(item)) beat = null;
          else if (isMessageRow(item)) beat = item.kind === 'row' && ownMessage(item) ? 'own' : 'work';
          else if (item.kind === 'turn') beat = 'end';
          // Steps and every other one-row item stack as one list, row on row.
          else if (item.kind === 'work_group' || ITEM_ROWS.has(item.row_kind)) beat = 'work';
          else if (item.row_kind === 'agent_message') beat = 'prose';
          else beat = 'other';
          if (beat === null) { result.set(slot.key, 'none'); continue; }
          // A row the server keeps outside every turn (a line between turns, a message still being
          // sent) stands with the rows around it: only a turn that changes sets work apart.
          const turn: string | null = (slot.local !== null ? null : turnOf(item)) ?? previousTurn;
          result.set(slot.key,
              previous === null ? 'first'
              // An agent message straight after an agent message in the same turn is set off by
              // a short break, not a bare gap.
              : previous === 'prose' && beat === 'prose' && turn === previousTurn ? 'break'
              // A message keeps its hover row's room under it (4 + 24, and 4 clear): what
              // follows it stands a turn's gap below, whatever it is.
              // After a turn's line, and wherever the turn changes, a new piece of work begins.
              : beat === 'own' || messageBeat(previous) || previous === 'end' || turn !== previousTurn ? 'turn'
              : beat === 'work' && previous === 'work' ? 'row'
              : 'block');
          previous = beat;
          previousTurn = turn;
      }
      return { rhythm: result, endsWithMessage: messageBeat(previous) };
  });
  const rhythm = $derived(layout.rhythm);
  /** A message (the person's or the agent's) carries the time-and-Copy row under it. */
  function messageBeat(beat: Beat | null): boolean {
      return beat === 'own' || beat === 'prose';
  }
  /** A line drawn after the last item (live output, the stopped line, the stopped line) keeps
   *  the turn gap under a message too. */
  const endsWithMessage = $derived(layout.endsWithMessage);
  const liveOutputDrawn = $derived(reader.lens === 'full' && (reader.status?.live_output?.byte_count ?? 0) > 0);
  const stoppedLineDrawn = $derived(reader.status?.stopped_without_ending === true);
  /** The first line drawn after the items, if any, takes the turn gap under a message. */
  const trailing = $derived(liveOutputDrawn ? 'live-output' : stoppedLineDrawn ? 'stopped' : null);
  // Bodies that stopped being true are dropped where they are held, so the rows that
  // read them read again. Nothing is unmounted to achieve it.
  $effect(() => { reader.discardedBodies; untrack(() => { wholeDetails.clear(); emptyEndings.clear(); }); });
  $effect(() => {
      const versions = new Map(items.flatMap(item => item.kind === 'row' && item.row_kind === 'turn_ended' && item.body.kind === 'deferred' ? [[item.key, endingVersion(item.body.reference)] as const] : []));
      for (const [key, version] of emptyEndings)
          if (versions.get(key) !== version)
              emptyEndings.delete(key);
  });
  // Tool outputs are expendable. Logical disclosure keys survive page admission changes.
  $effect(() => { let bytes = 0; for (const [key, value] of [...wholeDetails].reverse()) {
      bytes += value.length * 2;
      if (bytes > 512 * 1024)
          wholeDetails.delete(key);
  } const held = new Set(items.flatMap(i => i.kind === 'row' && i.body.kind === 'inline' && i.body.value.kind === 'tool_call' ? [i.body.value.tool_call_id] : [])); if (openRows.size > 300)
      for (const key of openRows)
          if (!held.has(key))
              openRows.delete(key); });
  function edge(node: HTMLElement, request: {
      scope: ViewHistoryScope;
      cursor: ViewPageCursor;
      direction: 'older' | 'newer';
  }) {
      let current = request;
      const observer = new IntersectionObserver(entries => { if (entries[0]?.isIntersecting && !['loading','placing','error'].includes(reader.entryPhase))
          void reader.load(current.scope, current.cursor, current.direction); }, { root: node.closest('[data-conversation-thread]'), rootMargin: '50% 0px' });
      observer.observe(node);
      $effect(() => { reader.entryPhase; observer.unobserve(node); observer.observe(node); });
      return { destroy: () => observer.disconnect(), update: (next: typeof request) => { current = next; observer.unobserve(node); observer.observe(node); } };
  }
  /** Ask for this Focus head's own bounded scope, but only once it is near the reader.
   *
   * Full asks for nothing here: its timeline already holds every turn's messages and runs,
   * and a run's calls load only when the person opens it.
   *
   * Every head in the retained window asking at once would be up to a hundred page
   * reads for a thread nobody has scrolled to yet. This is the only thing the
   * transcript ever needed visibility for, so it is the only thing that still has it. */
  function demand(node: HTMLElement, item: ConversationViewItem) {
      if (item.kind !== 'turn' && item.kind !== 'work_group') return { destroy: () => { } };
      const scope: ViewHistoryScope = { kind: item.kind === 'turn' ? 'turn' : 'work_group', key: item.key };
      const ask = (): void => {
          if (reader.lens === 'full' || ['loading','placing','error'].includes(reader.entryPhase)) return;
          // Focus reaches a run through its opened turn rather than one run at a time.
          const opened = reader.isExpanded(scope) || (item.kind === 'work_group' && item.turn_key !== null && reader.isExpanded({ kind: 'turn', key: item.turn_key }));
          if (!opened) return;
          if (reader.pages.some(page => page.scope.kind === scope.kind && page.scope.key === scope.key)) return;
          void reader.expand(scope, true);
      };
      const observer = new IntersectionObserver(entries => { if (entries[0]?.isIntersecting) ask(); },
          { root: node.closest('[data-conversation-thread]'), rootMargin: '100% 0px' });
      observer.observe(node);
      $effect(() => { reader.entryPhase; observer.unobserve(node); observer.observe(node); });
      return { destroy: () => observer.disconnect() };
  }
</script>
<div class="c2-transcript" data-conversation-transcript>
  {#if reader.status?.diagnostics_expired}<SystemLine mark="info" data-conversation-diagnostics-expired="">Some diagnostic history expired.</SystemLine>{/if}
  {#each reader.pages as page (`${page.scope.kind}:${page.scope.key}`)}
    {#if page.scope.kind==='timeline'&&page.older}<div use:edge={{scope:page.scope,cursor:page.older,direction:'older'}} data-conversation-history-edge="older" aria-hidden="true"></div>{/if}
  {/each}
  {#each drawnSlots as slot (slot.key)}
    {@const item = slot.item}
    {#each historyEdges.filter(boundary => boundary.direction === 'older' && boundary.anchorKey === item?.key) as boundary (`older:${boundary.scope.kind}:${boundary.scope.key}`)}
      <div use:edge={boundary} data-conversation-history-edge="older" aria-hidden="true"></div>
    {/each}
    {#if slot.local !== null || item !== null && isMessageRow(item)}
      <ViewItem itemKey={item?.key ?? slot.key} displayKey={slot.key} registerDisplayNode={exits.register} rhythm={rhythm.get(slot.key) ?? 'block'}>
        <ProjectedMessage item={item?.kind === 'row' ? item : null} local={slot.local} {reader} {ownSenderLabel} {onStopDrawingMessage} {onSendAgain}/>
      </ViewItem>
    {:else if item !== null}
    {#if item.kind!=='row'||presentation.has(item.key)}
    <ViewItem itemKey={item.key} rhythm={rhythm.get(slot.key) ?? 'block'}>
      {#if item.kind==='turn'}
        <div use:demand={item}>
          {#if turnLineDrawn(item)}
          <TurnAnchor {activityUncertain} durationSeconds={workTurn?.key === item.key ? workTurn.duration_seconds : item.duration_seconds} workingSinceUnixMilliseconds={stillWorking(item) ? item.started_at_unix_milliseconds : null}/>
          {/if}
        </div>
      {:else if item.kind==='work_group'}
        {@const groupKey = item.key}
        <div use:demand={item} data-conversation-work-group data-conversation-work-expanded={openRuns.has(groupKey) ? 'true' : 'false'}>
          {#if presentation.has(groupKey)}
            <ToolRunSummary summary={summarizeToolRun(runRows.get(groupKey) ?? [], item.entry_count, countedRun(item))} open={openRuns.has(groupKey)} {activityUncertain} onToggle={() => toggleRun(groupKey)}>
              {#snippet steps()}
                {#each runSteps.get(groupKey) ?? [] as step (step.key)}
                  <ProjectedRow {activityUncertain} {destinationName} item={step} {reader} {models} {ownSenderLabel} {openRows} {wholeDetails} nested onEmptyEnding={() => {}}/>
                {/each}
              {/snippet}
            </ToolRunSummary>
          {/if}
        </div>
      {:else}
        <ProjectedRow {activityUncertain} {destinationName} {item} {reader} {models} {ownSenderLabel} {openRows} {wholeDetails} onEmptyEnding={(reference)=>emptyEndings.set(item.key,endingVersion(reference))}/>
      {/if}
    </ViewItem>
    {/if}
    {/if}
    {#each historyEdges.filter(boundary => boundary.direction === 'newer' && boundary.anchorKey === item?.key) as boundary (`newer:${boundary.scope.kind}:${boundary.scope.key}`)}
      <div use:edge={boundary} data-conversation-history-edge="newer" aria-hidden="true"></div>
    {/each}
  {/each}
  {#each historyEdges.filter(boundary => boundary.anchorKey === null) as boundary (`${boundary.direction}:${boundary.scope.kind}:${boundary.scope.key}`)}
    <div use:edge={boundary} data-conversation-history-edge={boundary.direction} aria-hidden="true"></div>
  {/each}
  {#if reader.lens==='full'&&reader.status?.live_output}
    <ViewItem itemKey="live-output" rhythm={reader.status.live_output.byte_count===0 ? 'none' : endsWithMessage ? 'turn' : 'block'}><LiveOutput {reader}/></ViewItem>
  {/if}
  {#if stoppedLineDrawn}<TranscriptStatusRow status={TURN_STOPPED_STATUS} role="status" data-conversation-row="turn_stopped" data-rhythm={endsWithMessage && trailing === 'stopped' ? 'turn' : undefined}/>{/if}
  {#each reader.pages as page (`${page.scope.kind}:${page.scope.key}`)}
    {#if page.scope.kind==='timeline'&&page.newer}<div use:edge={{scope:page.scope,cursor:page.newer,direction:'newer'}} data-conversation-history-edge="newer" aria-hidden="true"></div>{/if}
  {/each}
</div>
<style>.c2-transcript{display:contents}[data-conversation-history-edge]{height:1px;flex:none;margin-block:-1px 0}</style>
