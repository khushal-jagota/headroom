<script lang="ts">
  import type { UploadDestination, ComposerSendContext } from "../../lib/conversation/videoUploads/contracts";
  import type { ConversationViewStatus } from "../../lib/conversation/view/contracts";
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "../../lib/queryCatalogue";
  import { machineName, macActivityKnown, type TicketLocale } from "../../lib/ticketMachines";
  import { executorAnswerAvailable, executorAnswerSentence, executorAskUncertain } from "../../lib/conversation/executorEvidence";
  import type { HistoryOwnerKind } from "../../lib/catalogs/history";
  /** A conversation, bound to the system that runs it.
   *
   * The pane above this draws; this is what makes it live. It opens a conversation by id,
   * replays the rows after the one it holds and then keeps going, keeps the messages this
   * browser has sent that the record has not caught up with yet, and turns the pane's four
   * gestures — send, stop, answer, New — into the calls that do them.
   *
   * Opening, reloading, and opening on a second device are the same act: say which row you
   * hold and take everything after it. That is why nothing here is special-cased for a
   * reload, and why coming back to the tab is the same call as arriving.
   *
   * A caller with no conversation yet passes null. Nothing here starts one: the message is
   * what brings a conversation into being, and ``sendMessage`` says which one it went into.
   * So a Ticket nobody has run and a Ticket mid-turn are the same box, and there is no state
   * a person has to get themselves out of before they can type.
   */
  import {SvelteSet} from "svelte/reactivity";
  import { onMount, setContext, tick, untrack, type Snippet } from "svelte";
  import ConversationPane from "./ConversationPane.svelte";
  import { statusForAsks } from "../../lib/conversation/askEntrance";
  import {ConversationViewReader,type ViewReaderAnchor} from "../../lib/conversation/view/reader.svelte";
  import {rowForBody} from "../../lib/conversation/view/presentation";
  import { conversationSendOutcomeOfFate, fateSentence, sendBodyFor, type ConversationSendOutcome, type RunValues } from "../../lib/conversation/composer";
  import { ATTACHMENT_NOT_READ_BACK, editablePiecesFromRecorded, RESEND_RECORDED_MESSAGE, sentPiecesFromRecorded, type ResendRecordedMessage } from "../../lib/conversation/resendRefused";
  import type { ComposerRunSelection } from "../../lib/conversation/runControls/contracts";
  import { ownerSendOutcomeAsDelivery, ownerSendPath, postOwnerSend, readOwnerSend, type SendOwner } from "../../lib/conversation/ownerSend";
  import { heldPromptRows, MACHINE_WAITING_REASON, type MachineWaitingReason } from "../../lib/conversation/heldPrompts";
  import { acceptedPendingMessages } from "../../lib/conversation/transcriptOutgoing";
  import {
    heldPromptIsInLens,
    conversationLensPreference,
    rememberConversationLensPreference,
    type ConversationLens
  } from "../../lib/conversation/lens";
  import type { ConversationState } from "../../lib/conversation/conversationState";
  import {
    eligibleOwnerReadSequence,
    watchOwnerReadAttention
  } from "../../lib/conversation/ownerRead";
  import { queryClient } from "../../lib/queryClient";
  import { refreshScreen } from "../../lib/resourceVersions/refresh";
  import { withinScreenWait } from "../../lib/mutate";
  import { navigationApplication } from "../../lib/navigation/application.svelte";
  import { get } from "svelte/store";
  import { connectionStatus, onConnected } from "../../lib/liveSocket";
  import SystemLine from "./SystemLine.svelte";
  import {
    afterTheRecordHasBeenRead,
    anOutgoingMessageIsWaitingOnTheRecord,
    mintOutgoingMessage,
    moveRememberedOutgoingMessages,
    outgoingPersistenceConversationId,
    outgoingReceiptBatches,
    retainOutgoingPresentations,
    recallOutgoingMessages,
    releaseOutgoingMessageFiles,
    releaseOutgoingMessageImages,
    rememberOutgoingMessages,
    reserveOutgoingMessageFiles,
    reserveOutgoingMessageImages,
    reserveRecalledOutgoingMessages,
    tellWhenAWaitRunsOut,
    theServerRefusedTheSend,
    theMachineIsOfflineRefusal,
    type OutgoingMessage,
    type OutgoingMessageKnownFate
  } from "../../lib/conversation/outgoing";
  import {
    liveAskFrom,
    liveUserInputFrom,
    ASK_CARD_CONTEXT,
    type AskCardReading
  } from "../../lib/conversation/transcript";
  import {
    answerPermissionAsk,
    answerUserInput,
    advanceOwnerRead,
    discardHeldPrompt,
    interruptConversation,
    promoteHeldPrompt,
    readConversation,
    readComposerCatalog,
    ConversationWireError,
    type BackendSnapshot,
    type ConversationBackendKey,
    type ConversationStartValues,
    type ComposerCatalogEntry,
    type ConversationView,
    type DeliveredMessage,
    type OwnerSendBody,
    type PastConversation,
    type PromptDeliveryMode,
    type SentMessagePiece,
    type UserInputAnswers
  } from "../../lib/conversation/wire";

  let {
    locale,
    machineId,
    conversationId = null,
    ownerLoading = false,
    persistenceKey,
    uploadOwner = null,
    label,
    backends = $bindable([]),
    senderLabel = "owner",
    startValues = null,
    runningBackendKey = $bindable(),
    conversationState = $bindable(null),
    waitingOnPage = null,
    composerPlaceholder,
    emptyState,
    sendMessage,
    onNewConversation,
    readOnly = false,
    historyOwner,
    pastConversations = [],
    selectedPastConversationId = $bindable(null),
    workerSetup = null,
    title = null,
    subtitle = null
  }: {
    /** Who this conversation is with, for the pane's top bar. */
    title?: string | null;
    /** Who is doing the work, said quietly after the title ("Debugging worker"). */
    subtitle?: string | null;
    /** The conversation to show, or null for a caller that has not started one. */
    locale?: TicketLocale;
    machineId?: string;
    conversationId?: string | null;
    /** The owner is still reading which conversation belongs here. */
    ownerLoading?: boolean;
    /** Stable owner identity used before the server assigns a Conversation id. */
    persistenceKey: string;
    uploadOwner?: Pick<UploadDestination, "kind" | "id"> | null;
    label: string;
    backends?: readonly BackendSnapshot[];
    /** Who the messages sent from here are from. Recorded on the row, display-only. */
    senderLabel?: string;
    /** What a conversation started here right now would run on, as the owner that would
     *  start it answers. It is what the rail and the pickers show while there is no
     *  conversation, and it is only ever shown: a message still carries nothing but what
     *  somebody picked. Null is nobody having answered yet — the caller has not asked, or
     *  the read has not come back — and then there is nothing to show rather than a guess. */
    startValues?: ConversationStartValues | null;
    /** The backend in force, read back out for a caller that says so in its own words:
     *  what this conversation is running on, or what one started here would be. Null
     *  until one of those two can answer. */
    runningBackendKey?: ConversationBackendKey | null;
    /** How far open the conversation is, for a page that wants it as a layer over itself;
     *  null for one that does not, which is the conversation filling its container as it
     *  always has. The page says what it opens in by initialising what it binds; the
     *  conversation writes back when the person moves it. Nothing here reads it — it goes
     *  straight through to the pane, which is where the state is drawn. */
    conversationState?: ConversationState | null;
    /** A proposal on the page awaits the person's approval (see ConversationPane). */
    waitingOnPage?: "approval" | null;
    composerPlaceholder?: string;
    emptyState?: Snippet;
    /** Hand a message to whoever owns this conversation, and say what became of it. A
     *  sender with no conversation is making one, and the answer names it. */
    sendMessage: (body: OwnerSendBody) => Promise<DeliveredMessage>;
    onNewConversation?: () => Promise<void>;
    /** One display boundary for historical transcripts. The pane removes every action. */
    readOnly?: boolean;
    /** The owner's earlier conversations, handed straight to the pane. The caller says
     *  which ones are past, because only it knows which conversation is the current one. */
    historyOwner?: {kind:HistoryOwnerKind;id:string};
    pastConversations?: readonly PastConversation[];
    /** Which earlier conversation the owner picked, or null for the current one. The
     *  caller opens what this names by passing it back as ``conversationId``. */
    selectedPastConversationId?: string | null;
    /** The owning Ticket's Worker being prepared, handed straight to the pane's status line. */
    workerSetup?: import("../../lib/navigation/contracts").WorkerSetup | null;
  } = $props();

  let view = $state<ConversationView | null>(null);
  // Ticket suggestions use the same resolved workspace as ordinary creation.
  let pickerTicketId = $derived(uploadOwner?.kind === "ticket" ? uploadOwner.id : null);
  const destinationMachineId = $derived(view?.machine_id ?? machineId ?? startValues?.machine_id);
  const machines = createQuery(() => ({...queries.machines(), enabled: !!destinationMachineId}), () => queryClient);
  const destinationName = $derived(machineName(locale, destinationMachineId, machines.data?.machines));
  let remote = $derived(locale === "macos");
  const healthQuery = createQuery(() => ({...queries.executorHealth(machineId), enabled:remote}), () => queryClient);
  let activityUncertain = $derived(remote && (healthQuery.isError || !macActivityKnown(healthQuery.data)));
  const pickerQuery = createQuery(() => ({
    ...queries.ticketBackends(pickerTicketId ?? "", [machineId, locale, startValues?.workspace_folder, startValues?.workspace_path_policy]),
    // A Mac Panels cannot reach cannot list its models: the read would only be refused (409)
    // again on every change. It reads when the Mac is back.
    enabled: pickerTicketId !== null && !readOnly && startValues?.workspace_folder !== undefined && !activityUncertain
  }), () => queryClient);
  let pickerReadError = $derived(pickerTicketId !== null && pickerQuery.error ? sentenceFor(pickerQuery.error) : null);
  async function retryScopedChoices(): Promise<void> {
    if (pickerTicketId === null) return;
    await queryClient.fetchQuery({...queries.ticketBackends(pickerTicketId,
      [machineId, locale, startValues?.workspace_folder, startValues?.workspace_path_policy], true), staleTime: 0});
  }

  // The record says why messages wait for the machine, so it is read again when the
  // machine's presence moves. The first presence seen is the one the open already read.
  let presenceSeen: string | null = null;
  $effect(() => {
    const presence = remote && healthQuery.data ? `${healthQuery.data.mode}:${healthQuery.data.presence}` : null;
    const previous = presenceSeen;
    presenceSeen = presence;
    if (presence !== null && previous !== null && presence !== previous && openedId) untrack(() => void refreshView());
  });
  let reader = $state<ConversationViewReader | null>(null);
  let viewAnchor=$state<ViewReaderAnchor|null>(null);
  let viewFolds=new Set<string>();
  let openTools=new SvelteSet<string>();
  let acknowledgedMessageIds = $state(new SvelteSet<string>());
  /** How many frames have said the conversation is alive. Only its movement is read, and
   *  it is held apart from the feed so that saying "still working" costs the thread
   *  nothing: a frame with no words in it moves this and touches no row. */
  /** What this browser has sent that the record does not have yet, oldest first. */
  let sentMessages = $state<readonly OutgoingMessage[]>([]);
  /** Sends whose confirmed queue fate precedes the next server snapshot. */
  let connectionTrouble = $state(false);
  let fateNote = $state<string | null>(null);
  let fateNoteIsTerminal = $state(false);
  let fateNoteMessageId = $state<string | null>(null);
  let visibleFateNote = $derived(fateNote);
  let errorNote = $state<string | null>(null);
  let askNote = $state<string | null>(null);
  let askNoteSaved = $state(false);
  const currentAskNote = $derived(askNoteSaved ? executorAnswerSentence("saved", destinationName) : askNote);
  let askNoteKey = $state<string | null>(null);
  /** The asks that the server took an answer for. A card stays until the tail says that
   *  its ask is over, and a second press in that moment must not send a second answer. */
  let answeredPermissionAsk: string | null = null;
  let answeredUserInput: string | null = null;
  let busy = $state(false);
  let outgoingReady = $state(false);
  let opening = $state(false);
  // Focus or Full is one reading preference for this browser: it opens the way it was left.
  let lens = $state<ConversationLens>(conversationLensPreference());
  $effect(() => { rememberConversationLensPreference(lens); });
  /** The conversation this component currently has open. It follows the prop, and a start
   *  sets it directly, because the message that caused the start has to go somewhere now
   *  rather than after the parent's own state has come back round. */
  let openedId = $state<string | null>(null);
  /** The identity under which this tab's optimistic rows are currently durable. It can
   *  remain the stable owner key when session storage refuses a canonical-id migration;
   *  record reconciliation then empties that exact key instead of orphaning it. */
  let activePersistenceId = $state<string | null>(null);
  let documentIsVisible = $state(false);
  let windowIsFocused = $state(false);
  /** Every browser attention event moves this value. Focus can return without changing
   *  the cached booleans, and that event must still retry rows that arrived while away. */
  let attentionPulse = $state(0);

  /** Whether there is a conversation here at all. Holding an id is not the same as one
   *  existing: a Ticket names its conversation before a person opens the page, and this
   *  page puts an id in the address before anything has been started under it. Only the
   *  record answering is a conversation. */
  let started = $derived(view !== null);
  /** Known to hold nothing yet: no conversation has been started here, or the record
   *  answered and has no events at all. Loading is neither, so nothing shows meanwhile. */
  let nothingSaidYet = $derived(
    (!started && (conversationId ?? null) === null && !ownerLoading)
    || (reader !== null && reader.status !== null && !reader.loading && reader.coverage === 0
      && reader.pages.every(page => page.items.length === 0))
  );
  let rows = $derived((reader?.pages ?? []).flatMap(page=>page.items.flatMap(item=>
    item.kind==='row'&&item.body.kind==='inline' ? [rowForBody(item,item.body.value)] : [])));
  let visibleRows = $derived(rows);
  /** The replaced reader, while its successor for the same conversation has no status yet. */
  let replacedReader=$state.raw<{id:string;status:ConversationViewStatus|null}|null>(null);
  let askStatus=$derived(statusForAsks(reader,replacedReader));
  let ask = $derived.by(()=>{
    if(askStatus?.pending_permission===null)return null;
    const row=liveAskFrom(visibleRows);if(row!==null)return row;
    const pending=view?.pending_permission_ask;
    return pending&&pending.ask_id===askStatus?.pending_permission?.request_id ? {askId:pending.ask_id,title:pending.title,detail:pending.detail,options:pending.options}:null;
  });
  let userInput = $derived.by(()=>{
    if(askStatus?.pending_user_input===null)return null;
    const row=liveUserInputFrom(visibleRows);if(row!==null)return row;
    const pending=view?.pending_user_input;
    return pending&&pending.request_id===askStatus?.pending_user_input?.request_id ? {requestId:pending.request_id,questions:pending.questions}:null;
  });
  // An ask that is over can come again under the same id, so its answer is forgotten.
  $effect(() => { if (ask === null) answeredPermissionAsk = null; });
  $effect(() => { if (userInput === null) answeredUserInput = null; });
  let permissionAvailable = $derived(executorAnswerAvailable(view,"permission",ask?.askId,locale,
    askStatus?.pending_permission?.request_id === ask?.askId));
  let userInputAvailable = $derived(executorAnswerAvailable(view,"user_input",userInput?.requestId,locale,
    askStatus?.pending_user_input?.request_id === userInput?.requestId));
  let executorAnswers = $derived(rows.filter(row => (row.kind === "permission_ask" || row.kind === "user_input") && row.answerFate).flatMap(row => { const sentence = executorAnswerSentence((row as {answerFate:"saved"|"applied"|"unconfirmed"}).answerFate, destinationName); return sentence === null ? [] : [{answerId:row.key,sentence}]; }));
  const permissionCustomNote = $derived(askNoteKey === `permission:${ask?.askId}` ? currentAskNote : null);
  const userInputCustomNote = $derived(askNoteKey === `user_input:${userInput?.requestId}` ? currentAskNote : null);
  const permissionAvailabilityUnknown = $derived(permissionCustomNote === null && remote && !permissionAvailable);
  const userInputAvailabilityUnknown = $derived(userInputCustomNote === null && remote && !userInputAvailable);
  let permissionNote = $derived(permissionCustomNote ?? (permissionAvailabilityUnknown ? executorAskUncertain(destinationName) : null));
  let userInputNote = $derived(userInputCustomNote ?? (userInputAvailabilityUnknown ? executorAskUncertain(destinationName) : null));
  // The transcript leaves a waiting ask to the card that reports its unknown availability.
  setContext<AskCardReading>(ASK_CARD_CONTEXT, {
    saysAvailabilityUnknown: (kind, id) => kind === "permission"
      ? ask?.askId === id && permissionAvailabilityUnknown
      : userInput?.requestId === id && userInputAvailabilityUnknown
  });
  // What the composer has picked, so a refused message sent again from the thread runs
  // under the model the person is looking at — the one its next step asks them to choose.
  let composerSelection: ComposerRunSelection | null = null;
  let pane: ReturnType<typeof ConversationPane> | undefined;
  const sendOwner = $derived<SendOwner | null>(
    uploadOwner && uploadOwner.kind !== "conversation" ? { kind: uploadOwner.kind, id: uploadOwner.id } : null
  );
  const sendStatusChecks = new Set<string>();
  // Resend on a message the conversation turned away: the same words and kept files, read
  // back from the conversation, as a new message. Queued behind a running turn, started
  // otherwise, as the composer would send it.
  setContext<MachineWaitingReason>(MACHINE_WAITING_REASON, () => view?.machine_waiting_reason ?? null);
  setContext<ResendRecordedMessage>(RESEND_RECORDED_MESSAGE, {
    available: () => !readOnly,
    edit: async (recordedIn, content) => {
      if (readOnly || recordedIn !== openedId) return false;
      const {pieces, needsReattachment} = await editablePiecesFromRecorded(recordedIn, content);
      return !readOnly && recordedIn === openedId && editUnsentMessage(pieces, needsReattachment);
    },
    editLocal: async messageId => {
      const candidate = sentMessages.find(message => message.messageId === messageId);
      if (readOnly || !candidate || (candidate.knownFate !== "not_sent" && candidate.knownFate !== "machine_offline")) return false;
      const editable = candidate.content.filter(piece => piece.piece !== "video_upload" && piece.piece !== "attachment_upload");
      if (!editUnsentMessage(editable, editable.length !== candidate.content.length)) return false;
      // Keep the attempted payload available after reload. The live draft holds
      // its image and file objects only while the composer stays mounted.
      return true;
    },
    resend: async (recordedIn, content, refusedSequence) => {
      if (readOnly || recordedIn !== openedId) return false;
      let pieces: SentMessagePiece[];
      try {
        pieces = await sentPiecesFromRecorded(recordedIn, content);
      } catch (error) {
        errorNote = error instanceof Error ? error.message : ATTACHMENT_NOT_READ_BACK;
        return false;
      }
      if (readOnly || recordedIn !== openedId) return false;
      return (await send(pieces, running ? "queue" : "steer", {
        model: composerSelection?.pickedModel ?? null,
        reasoningEffort: composerSelection?.pickedReasoningEffort ?? null,
        backendKey: null,
        ...(composerSelection?.effortIsSet === undefined ? {} : { effortIsSet: composerSelection.effortIsSet })
      }, undefined, undefined, refusedSequence)) !== "refused";
    }
  });
  function editUnsentMessage(content: readonly SentMessagePiece[], reattachFile: boolean): boolean {
    const edited = pane?.takeBackUnsentMessage(content) ?? false;
    if (!edited) errorNote = "Finish your current draft before editing this message.";
    else errorNote = reattachFile ? "Attach any missing files again before sending." : null;
    return edited;
  }

  const navigation = navigationApplication();
  const refreshedReadThrough = new Map<string, number>();
  let advancingRead: { conversationId: string; sequence: number } | null = null;
  $effect(() => {
    void attentionPulse;
    if (view !== null && !(reader && ['loading', 'placing', 'error'].includes(reader.entryPhase))) {
      const eligibleSequence = eligibleOwnerReadSequence({
        conversationState,
        documentIsVisible,
        // Focus can leave the top document through a preview iframe without a window
        // blur event. Ask the document again when a new row is about to be credited.
        windowIsFocused: windowIsFocused && document.hasFocus(),
        deliveredLatestSequence: reader?.transcript ? reader.safeReadThroughSequence : 0,
        snapshot: {
          latestSequence: view.latest_sequence,
          ownerReadThroughSequence: view.owner_read_through_sequence
        }
      });
      if (
        eligibleSequence === null
        || (advancingRead?.conversationId === view.conversation_id
          && eligibleSequence <= advancingRead.sequence)
      ) return;
      const reading = view;
      const latestOwnerMessage = reader?.status?.rest.latest_owner_message_sequence ?? 0;
      const request = {
        conversationId: reading.conversation_id,
        sequence: eligibleSequence
      };
      advancingRead = request;
      void advanceOwnerRead(reading.conversation_id, eligibleSequence)
        .then((advanced) => {
          // A confirmed read invalidates its exact conversation before any recovery can
          // reuse older knowledge, even after a pane switch or the Query optimization.
          navigation?.owner.invalidateDurableFact(reading.conversation_id, "message_for_owner", advanced);
          void navigation?.owner.recover().catch(() => undefined);
          const previouslyReadThrough = Math.max(
            reading.owner_read_through_sequence,
            refreshedReadThrough.get(reading.conversation_id) ?? 0
          );
          if (latestOwnerMessage > previouslyReadThrough && latestOwnerMessage <= advanced) {
            refreshedReadThrough.set(reading.conversation_id, advanced);
            // The server accepted this read. Start the ordinary refresh for current truth,
            // even if the owner switched conversations while the request was pending.
            void refreshScreen();
          }
          if (view?.conversation_id === reading.conversation_id) {
            view = {
              ...view,
              owner_read_through_sequence: Math.max(view.owner_read_through_sequence, advanced)
            };
          }
        })
        .catch(() => {
          if (advancingRead === request) {
            advancingRead = null;
          }
        });
    }
  });

  onMount(() => watchOwnerReadAttention(document, window, (attention) => {
    // The saved anchor goes through hiding unchanged. A reader scrolled up comes back
    // to that line, and a reader at the newest line comes back to the newest line,
    // including anything that arrived while the tab was hidden.
    documentIsVisible = attention.documentIsVisible;
    windowIsFocused = attention.windowIsFocused;
    attentionPulse += 1;
  }));
  let running = $derived(reader?.status ? reader.status.activity === "working" || reader.status.activity === "waiting_for_you" : view?.is_running ?? false);
  // The conversation's own backend, and before there is one what starting it would use.
  // Those are the only two answers there are: a backend nobody has said is not shown.
  let backendKey = $derived<ConversationBackendKey | null>(
    view?.backend_key ?? startValues?.backend_key ?? null
  );
  $effect(() => {
    runningBackendKey = backendKey;
  });
  let pickerBackends = $derived(pickerTicketId === null ? backends : pickerQuery.data ?? []);
  let backendSnapshot = $derived(
    pickerBackends.find((snapshot) => snapshot.backend_key === backendKey) ?? null
  );
  let current = $derived<RunValues>({model:view?.model??null,reasoningEffort:view?.reasoning_effort??null});
  const admittedMessageIds = $derived(new Set(reader?.pages.flatMap(page => page.items)
    .filter(item => item.kind === "row" && ["prompt", "prompt_refused", "prompt_uncertain", "prompt_discarded"].includes(item.row_kind))
    .flatMap(item => item.kind === "row" && item.sender_message_id ? [item.sender_message_id] : []) ?? []));
  const committedMessageIds = $derived(new Set([...acknowledgedMessageIds, ...admittedMessageIds]));
  /** Messages home accepted from other senders that the conversation has not placed yet.
   *  Each shows as accepted for delivery until its prompt row replaces it. */
  let pendingMessages = $derived(acceptedPendingMessages(
    (view?.pending_messages ?? []).filter(pending => heldPromptIsInLens(pending, lens, senderLabel)),
    committedMessageIds, sentMessages));
  let visibleHeldRows = $derived(heldPromptRows(
    (view?.held_prompts ?? []).filter((held) => heldPromptIsInLens(held, lens, senderLabel)
      && (held.sender_message_id == null || !committedMessageIds.has(held.sender_message_id)
        && !sentMessages.some(message => message.messageId === held.sender_message_id && message.accepted))),
    []
  ));

  // A queued or accepted-steer note describes traffic that a turn ending settles. A
  // refusal or uncertainty survives unrelated endings. Its own later receipt settles it.
  $effect(() => {
    if (!running && fateNote !== null && !fateNoteIsTerminal) fateNote = null;
  });

  /** What the system said about itself last time it was asked, as far as turns go.
   *
   * A turn stopping is when it has something to say that the rows do not carry. The
   * commands an agent reports arrive moments after its session starts, which is during its
   * first turn — so a conversation opened before that turn was told none, and only asking
   * again puts that right. It is the same read a reconnect does, on an occasion that has
   * already happened rather than on a clock.
   */
  let wasRunning = false;
  $effect(() => {
    const nowRunning = running;
    if (wasRunning && !nowRunning) {
      void refreshView();
      void refreshComposerCatalog();
    }
    wasRunning = nowRunning;
  });

  /**
   * A send is answered once home has the message, and the queue may take it just after.
   * The view stream says when the held prompts change, so the queue and its controls
   * follow at once instead of waiting for the next recorded row.
   */
  let heldPromptsSeen: string | null = null;
  $effect(() => {
    const status = reader?.status;
    const seen = status ? `${status.runtime_epoch}:${status.waiting_messages_revision}` : null;
    if (seen !== null && heldPromptsSeen !== null && seen !== heldPromptsSeen) void refreshView();
    heldPromptsSeen = seen;
  });

  /** The composer's typeahead menu, read on open and when a turn ends.
   *
   * Not on every appended row, which is when the record is re-read: a menu of commands
   * and skills does not change because an agent wrote a line. And not lazily on the first
   * keystroke either, because a backend only reports its commands a moment into its first
   * turn, so a strictly lazy read would show an empty menu where a full one is today.
   *
   * The cost of that choice, stated plainly: for the length of one turn the menu can be
   * out of date. A skill or command added while a turn is streaming is not offered until
   * the turn ends or the conversation is reopened.
   */
  let composerCatalog = $state<readonly ComposerCatalogEntry[]>([]);
  async function refreshComposerCatalog(requestedId: string | null = openedId): Promise<void> {
    if (requestedId === null) return;
    try {
      const entries = await readComposerCatalog(requestedId);
      if (openedId === requestedId) composerCatalog = entries;
    } catch {
      // An unavailable menu is an empty menu. Everything else on the screen still works,
      // and the next turn ending asks again.
    }
  }

  // The caller changed which conversation this is. That happens when a Ticket's link is
  // written, when New clears it, and on the first render.
  $effect(() => {
    const wanted = conversationId;
    if (wanted === untrack(() => openedId)) return;
    if (wanted === null) {
      closeStream();
      openedId = null;
      opening = false;
      view = null;
      reader = null;
      void adoptUnopenedPersistence(persistenceKey);
      return;
    }
    void adopt(wanted);
  });

  async function adopt(id: string): Promise<void> {
    closeStream();
    outgoingReady = false;
    sentMessages = [];
    activePersistenceId = null;
    openedId = id;
    // Restoring this tab's messages is part of opening. App recovery must not start
    // a second opening while that asynchronous restoration still owns the first.
    opening = true;
    refreshedReadThrough.clear();
    viewAnchor=null;
    viewFolds=new Set();
    openTools=new SvelteSet();
    acknowledgedMessageIds=new SvelteSet();
    view = null;
    reader = null;
    // A reload can happen after the first request reached the server but before its
    // response moved this tab's recovery pointer. Reconcile the owner's stable identity
    // into the canonical Conversation before looking for remembered messages there.
    const persistenceMoved = readOnly || persistenceKey === id
      || await moveRememberedOutgoingMessages(persistenceKey, id);
    if (openedId !== id) return;
    activePersistenceId = persistenceMoved ? id : persistenceKey;
    if (!persistenceMoved) {
      errorNote = "The browser could not restore a pending file into this conversation.";
    }
    // Whatever this tab was still holding for this conversation when it was last here.
    const recalled = await recallOutgoingMessages(activePersistenceId);
    if (openedId !== id) return;
    sentMessages = reserveRecalledOutgoingMessages(recalled.filter(message =>
      !message.settledConversationId || message.settledConversationId === id
    ));
    outgoingReady = true;
    void checkSendReceipts();
    await openConversation(id);
  }

  async function adoptUnopenedPersistence(storageKey: string): Promise<void> {
    outgoingReady = false;
    sentMessages = [];
    activePersistenceId = null;
    const recalled = reserveRecalledOutgoingMessages(await recallOutgoingMessages(storageKey));
    if (openedId !== null || conversationId !== null || persistenceKey !== storageKey) return;
    activePersistenceId = storageKey;
    sentMessages = recalled;
    outgoingReady = true;
    theRecordHasBeenRead();
    void checkSendReceipts();
  }

  function closeStream(): void {reader?.close();reader=null;}

  async function reconcileReceipts(local:ConversationViewReader):Promise<void>{
    // Mounted receipt-backed content is not another receipt candidate.
    for (const ids of outgoingReceiptBatches(sentMessages, acknowledgedMessageIds)) {
      const receipts = await local.receipts(ids);
      if (reader !== local) return;
      const recorded = new Set(receipts.receipts.map(receipt => receipt.sender_message_id));
      if (recorded.size === 0) continue;
      for (const id of recorded) acknowledgedMessageIds.add(id);
      const accepted = new Set(receipts.receipts.filter(receipt => receipt.fate === "prompt").map(receipt => receipt.sender_message_id));
      await holdOnTo(sentMessages.map(message => recorded.has(message.messageId) ? {...message, accepted: accepted.has(message.messageId)} : message));
      await tick();
      if (reader !== local) return;
    }
    await holdOnTo(retainOutgoingPresentations(sentMessages, acknowledgedMessageIds, admittedMessageIds, local.transcript));
    // Prune presentation while all receipt identities still exist, before bounding the
    // mounted ledger. Otherwise an evicted acknowledged copy becomes durable again.
    const retainedIds = new Set(sentMessages.map(message => message.messageId));
    for (const id of acknowledgedMessageIds) {
      if (acknowledgedMessageIds.size <= 300) break;
      if (!retainedIds.has(id)) acknowledgedMessageIds.delete(id);
    }
  }
  /** The conversation whose open failed at its tail. The reader keeps retrying on its own, and
   *  opening the pane can replace it, so the first good snapshot of any reader of that
   *  conversation is the end of that open, as if it had never failed. */
  let openAwaitingTail:string|null=null;
  function finishOpen(local:ConversationViewReader):void{
    openAwaitingTail=null;
    void reconcileReceipts(local).then(()=>{if(reader===local)theRecordHasBeenRead();}).catch(()=>undefined);
  }
  /** One cancellable reader per selected lens and visible transcript demand. */
  function attachReader(id:string,transcript=documentIsVisible&&conversationState!=="rest",useKept=true):ConversationViewReader{
    // Read before closing: a closed reader forgets its status.
    replacedReader=reader===null?null:{id:reader.id,status:statusForAsks(reader,replacedReader)};
    closeStream();
    let lastCoverage=-1;
    const local=new ConversationViewReader(id,lens,transcript,()=>{
      if(reader!==local)return;
      // The kept window could not be brought up to date: read it again from nothing.
      if(local.keptWindowRefused){const next=attachReader(id,local.transcript);void next.connect().catch(()=>{if(reader===next)connectionTrouble=true;});return;}
      connectionTrouble=local.trouble;
      if(!local.trouble&&openAwaitingTail===id)finishOpen(local);
      if(local.coverage!==lastCoverage){
        lastCoverage=local.coverage;
        // The record is read again only when the tail passes what it already holds. A new
        // reader for the same conversation, as on a lens change, starts where the record is.
        if(view?.conversation_id!==id||local.coverage>view.latest_sequence)void refreshView(id);
        void reconcileReceipts(local).catch(()=>undefined);
      }
    },viewAnchor,viewFolds,openTools,useKept);
    reader=local;
    return local;
  }
  // A tab that comes back reconnects its socket before the tail can say what changed while
  // it was away, so a kept window would appear stale and then grow. It reads afresh.
  let lastVisible=false;
  $effect(()=>{
    const selectedLens=lens;
    const visible=documentIsVisible;
    const returning=visible&&!lastVisible;
    lastVisible=visible;
    const opened=conversationState!=="rest";
    const currentReader=untrack(()=>reader);
    if(currentReader===null)return;
    // Returning to the dock keeps a transcript already read, so opening again draws it at
    // once instead of reconnecting and redrawing it. The viewport holds its place at rest
    // and places it when the conversation opens; owner reads still wait for the open state.
    const transcript=visible&&(opened||currentReader.transcript);
    if(currentReader.lens===selectedLens&&currentReader.transcript===transcript)return;
    const next=untrack(()=>attachReader(currentReader.id,transcript,!returning));
    void next.connect().catch(()=>{if(reader===next)connectionTrouble=true;});
  });
  async function openConversation(id: string): Promise<void> {
    if(openedId!==id)return;
    opening=true;
    try{
      const snapshot=await readConversation(id);
      if(openedId!==id)return;
      view=snapshot;
      void refreshComposerCatalog(id);
      const local=attachReader(id);
      // A failed tail shows the reader's own trouble mark, and the reader tries again by itself.
      try{await local.connect();}
      catch{openAwaitingTail=id;return;}
      if(reader!==local)return;
      await reconcileReceipts(local);
      theRecordHasBeenRead();
      connectionTrouble=false;
    }catch(error){
      if(openedId!==id)return;
      if(error instanceof ConversationWireError&&error.status===404)theRecordHasBeenRead();
      // A read that never reached the server is a lost connection. While the socket is down the
      // connection card reports it, and the return opens the conversation again.
      else if(error instanceof ConversationWireError&&error.status===0)connectionTrouble=get(connectionStatus)==="connected";
      else{errorNote=sentenceFor(error);connectionTrouble=true;}
    }finally{if(openedId===id)opening=false;}
  }

  /** The record has answered, so the messages brought back from before the page reloaded
   *  can be told what became of them.
   *
   * Everything the record turned out to have has already stopped being drawn — the rows
   * take those away themselves — so whatever is still here is something the record does
   * not have, and that is the point at which it is true to say nobody ever said whether it
   * arrived. Not one moment before: a browser that announces the uncertainty on its way to
   * looking puts a frightening sentence on a message that is about to turn out fine.
   */
  function theRecordHasBeenRead(): void {
    const told = afterTheRecordHasBeenRead(sentMessages);
    if (told !== sentMessages) void holdOnTo(told);
  }

  /** Reads of the view, in a queue of one, so a burst of them is one request.
   *
   * Opening a conversation reads the view, and then the tail immediately says it is
   * connected and hands over its held prompts. Each of those asks for the view again,
   * about the same conversation at the same moment. A caller that arrives while a read
   * is in flight waits behind it rather than starting its own — but it does start its
   * own once that one lands, because it knows something the read in flight did not, and
   * an answer fetched before its fact existed is not an answer to it.
   */
  let viewBeingRead: {conversationId:string;done:Promise<void>}|null=null;
  let viewReadDirty=false;
  function refreshView(requestedId:string|null=openedId):Promise<void>{
    if(requestedId===null||openedId!==requestedId)return Promise.resolve();
    if(viewBeingRead?.conversationId===requestedId){viewReadDirty=true;return viewBeingRead.done;}
    const read=async()=>{
      do{
        viewReadDirty=false;
        try{const refreshed=await readConversation(requestedId);if(openedId===requestedId)view=refreshed;}catch{}
      }while(viewReadDirty&&openedId===requestedId);
    };
    const entry={conversationId:requestedId,done:read()};viewBeingRead=entry;
    void entry.done.finally(()=>{if(viewBeingRead===entry)viewBeingRead=null;});
    return entry.done;
  }

  function sentenceFor(error: unknown): string {
    if (error instanceof ConversationWireError) return error.message;
    return error instanceof Error ? error.message : String(error);
  }

  async function reconcileLocalSend(messageId: string): Promise<boolean> {
    for (const key of new Set([activePersistenceId, openedId, conversationId, persistenceKey])) {
      if (!key) continue;
      if ((await recallOutgoingMessages(key)).some(message => message.messageId === messageId)) return true;
    }
    if (reader) return (await reader.receipts([messageId])).receipts.some(receipt => receipt.sender_message_id === messageId);
    if (opening || ownerLoading) throw new Error("Conversation is still loading.");
    return false;
  }

  async function send(
    content: SentMessagePiece[],
    mode: PromptDeliveryMode,
    picked: RunValues,
    displayMessageId?: string,
    sendContext?: ComposerSendContext,
    reconcilesSequence?: number,
    /** The composer waits on this answer and takes back a refused message's words. */
    fromComposer = false
  ): Promise<ConversationSendOutcome> {
    if (readOnly || !outgoingReady) return "refused";
    if (sendContext?.destination && (sendContext.destination.kind !== uploadOwner?.kind || sendContext.destination.id !== uploadOwner?.id)) {
      errorNote = "This pending message belongs to another destination. Return it to the original composer.";
      return "refused";
    }
    errorNote = null;
    fateNote = null;
    // Save the words before transport, but draw them only after their destination is known.
    const message: OutgoingMessage = { ...mintOutgoingMessage({
      content,
      senderLabel,
      mode,
      pickedModel: picked.model,
      pickedReasoningEffort: picked.reasoningEffort,
      effortIsSet: picked.effortIsSet,
      pickedBackend: picked.backendKey
    }), queueWhilePending: sendContext?.queueWhilePending ?? (mode === "queue" && running), ...(sendContext ? {
      messageId: sendContext.messageId,
      sentAtUnixMilliseconds: sendContext.sentAtUnixMilliseconds ?? Date.now(),
      attachmentNames: sendContext.attachmentNames
    } : {}), ...(displayMessageId ? {displayMessageId} : {}),
      ...(reconcilesSequence === undefined ? {} : {reconcilesSequence}) };
    const body = sendBodyFor({
      message, current, picked,
      conversationId: sendContext ? sendContext.expectedConversationId : sendOwner ? openedId ?? conversationId : started ? openedId : null
    });
    if (sendOwner) {
      const { conversation_id, backend_key, model, reasoning_effort } = body;
      message.sendTarget = { conversation_id, backend_key, model, reasoning_effort };
    }
    if (!reserveOutgoingMessageImages(message)) {
      errorNote = "Wait for an outstanding image message to reach the conversation.";
      return "refused";
    }
    if (!reserveOutgoingMessageFiles(message)) {
      releaseOutgoingMessageImages(message.messageId);
      errorNote = "Wait for an outstanding file message to reach the conversation.";
      return "refused";
    }
    const persistenceConversationId = outgoingPersistenceConversationId(
      openedId,
      conversationId ?? persistenceKey,
      message.messageId
    );
    if (!await holdOnTo([...sentMessages, message], persistenceConversationId)) {
      forgetUndurableMessage(message.messageId);
      errorNote = "The file could not be saved in this browser. It was returned to the composer.";
      return "refused";
    }
    activePersistenceId = persistenceConversationId;
    try {
      const delivered = await sendMessage(body);
      return await applySendResult(message, delivered, fromComposer);
    } catch (error) {
      return await applySendError(message, error, fromComposer);
    }
  }

  /** ``liveSend``: the composer is waiting on this answer. A refusal then goes back to the
   *  composer with its reason under the box, rather than staying in the thread as unsent. */
  async function applySendResult(
    message: OutgoingMessage, delivered: DeliveredMessage, liveSend = false
  ): Promise<ConversationSendOutcome> {
    if (!sentMessages.some(candidate => candidate.messageId === message.messageId)) return "accepted";
    // Only the canonical conversation pointer can open a conversation. A valid retry can
    // return a receipt for a conversation that has since been reset.
    const id = delivered.conversation_id;
    const destinationIsCurrent = id !== null && id === openedId;
    const awaitingFirstLink = id !== null && openedId === null && conversationId === null;
    switch (delivered.fate) {
      case "accepted":
        // Home holds it. A conversation that does not exist yet names no ID, and the words
        // stay until a row says what became of them.
        if (id !== null && !destinationIsCurrent && !awaitingFirstLink) await stopDrawing(message.messageId);
        else await updateOutgoing(message.messageId, {
          knownFate: "accepted_for_delivery", ...(id === null ? {} : {settledConversationId: id})
        });
        break;
      case "started":
      case "injected":
        if (!destinationIsCurrent && !awaitingFirstLink) {
          await stopDrawing(message.messageId);
          return "accepted";
        }
        await updateOutgoing(message.messageId, {accepted: true, settledConversationId: id ?? undefined});
        break;
      case "queued":
        if (destinationIsCurrent || awaitingFirstLink) await updateOutgoing(message.messageId, {
          knownFate: "waiting_for_the_agent", settledConversationId: id ?? undefined
        });
        else await stopDrawing(message.messageId);
        break;
      case "refused":
      case "suppressed":
        if (!message.sendTarget || liveSend) {
          errorNote = fateSentence(delivered);
          await stopDrawing(message.messageId);
          return "refused";
        }
        await updateOutgoing(message.messageId, {
          knownFate: "not_sent",
          failureNote: fateSentence(delivered) ?? "The message did not reach the agent."
        });
        break;
      case "uncertain":
        await updateOutgoing(message.messageId, {
          knownFate: "agent_unconfirmed",
          failureNote: "The agent did not confirm receipt."
        });
        break;
    }
    if (destinationIsCurrent && id !== null) void refreshView(id);
    return conversationSendOutcomeOfFate(delivered);
  }

  async function applySendError(message: OutgoingMessage, error: unknown, liveSend = false): Promise<ConversationSendOutcome> {
    if (committedMessageIds.has(message.messageId)) return "accepted";
    const machineOffline = theMachineIsOfflineRefusal(error);
    if (theServerRefusedTheSend(error)) {
      if (message.sendTarget && !liveSend) {
        await updateOutgoing(message.messageId, {
          knownFate: machineOffline ? "machine_offline" : "not_sent",
          refusal: machineOffline ?? undefined,
          failureNote: sentenceFor(error)
        });
        return "refused";
      }
      errorNote = sentenceFor(error);
      await stopDrawing(message.messageId);
      return "refused";
    }
    // No answer came back, so the message may or may not be there.
    await updateOutgoing(message.messageId, {knownFate: "answer_never_came_back"});
    void checkSendReceipts([message]);
    return "uncertain";
  }

  async function checkSendReceipts(messages = sentMessages): Promise<void> {
    const owner = sendOwner;
    if (owner === null || readOnly) return;
    await Promise.all(messages.map(async message => {
      if (message.accepted || acknowledgedMessageIds.has(message.messageId) || sendStatusChecks.has(message.messageId)
        || message.knownFate === "not_sent" || message.knownFate === "machine_offline"
        || message.knownFate === "agent_unconfirmed" || message.knownFate === "nothing_yet" && messages === sentMessages) return;
      sendStatusChecks.add(message.messageId);
      try {
        const result = await readOwnerSend(owner, message.messageId);
        if (result && !readOnly && owner.kind === sendOwner?.kind && owner.id === sendOwner.id) {
          await applySendResult(message, ownerSendOutcomeAsDelivery(result));
        }
      } catch {
        // The stored send is available for the next connection or a manual retry.
      } finally {
        sendStatusChecks.delete(message.messageId);
      }
    }));
  }

  async function holdOnTo(
    messages: readonly OutgoingMessage[],
    persistenceConversationId: string | null = (
      activePersistenceId ?? openedId ?? conversationId ?? persistenceKey
    )
  ): Promise<boolean> {
    const stillHeld = new Set(messages.map((message) => message.messageId));
    for (const message of sentMessages) {
      if (!stillHeld.has(message.messageId)) {
        releaseOutgoingMessageImages(message.messageId);
        releaseOutgoingMessageFiles(message.messageId);
      }
    }
    sentMessages = messages;
    if (persistenceConversationId !== null) {
      return rememberOutgoingMessages(persistenceConversationId, messages.filter(message => !acknowledgedMessageIds.has(message.messageId)));
    }
    return true;
  }

  function forgetUndurableMessage(messageId: string): void {
    sentMessages = sentMessages.filter((message) => message.messageId !== messageId);
    releaseOutgoingMessageImages(messageId);
    releaseOutgoingMessageFiles(messageId);
  }

  async function sendTheseWordsAgain(messageId: string): Promise<void> {
    const message = sentMessages.find(candidate => candidate.messageId === messageId);
    const owner = sendOwner;
    if (!message || !owner || readOnly || sendStatusChecks.has(messageId)) return;
    const currentDestination = () => conversationId ?? openedId;
    const currentOwner = () => !readOnly && owner.kind === sendOwner?.kind && owner.id === sendOwner.id;
    const startingDestination = currentDestination();
    sendStatusChecks.add(messageId);
    let repeated = false;
    try {
      const outcome = await readOwnerSend(owner, messageId);
      const known = outcome === null ? null : ownerSendOutcomeAsDelivery(outcome);
      if (!currentOwner() || !sentMessages.some(candidate => candidate.messageId === messageId)) return;
      if (known && known.fate !== "refused" && known.fate !== "suppressed") {
        await applySendResult(message, known);
        return;
      }
      const target = message.sendTarget;
      // Older attempts do not carry the original request settings. Only a real refusal
      // authorizes a new send from one of those attempts.
      const failed = known !== null || message.knownFate === "not_sent" || message.knownFate === "machine_offline";
      if (!target && !failed) return;
      // A message sent without a conversation (a first message) may start the current one again,
      // even after home accepted it into a conversation whose start was later refused.
      const pinnedConversation = target ? target.conversation_id ?? null : known?.conversation_id ?? null;
      if (failed && ((pinnedConversation !== null && pinnedConversation !== currentDestination()) || startingDestination !== currentDestination())) {
        errorNote = "This message belongs to an earlier conversation.";
        return;
      }
      if (failed) {
        await stopDrawing(messageId);
        if (!currentOwner() || startingDestination !== currentDestination()) return;
        const away = (await send(message.content, message.mode, {
          model: message.pickedModel ?? null,
          reasoningEffort: message.pickedReasoningEffort ?? null,
          effortIsSet: message.effortIsSet,
          backendKey: message.pickedBackend
        }, message.displayMessageId ?? message.messageId)) !== "refused";
        if (!away) await holdOnTo([...sentMessages, message]);
        return;
      }
      if (!target || !sentMessages.some(candidate => candidate.messageId === messageId)) return;
      repeated = true;
      const result = await postOwnerSend(ownerSendPath(owner), {
        ...target,
        mode: message.mode,
        sender_label: message.senderLabel,
        sender_message_id: message.messageId,
        sent_at_unix_milliseconds: message.sentAtUnixMilliseconds,
        content: message.content,
        reconciles_sequence: message.reconcilesSequence
      });
      await applySendResult(message, result);
    } catch (error) {
      sendStatusChecks.delete(messageId);
      if (repeated && currentOwner()) await applySendError(message, error);
      else errorNote = sentenceFor(error);
    } finally {
      sendStatusChecks.delete(messageId);
    }
  }

  function stopDrawing(messageId: string, retainPresentation = false): Promise<boolean> {
    if (!retainPresentation) acknowledgedMessageIds.delete(messageId);
    return holdOnTo(sentMessages.filter((message) => message.messageId !== messageId));
  }

  function updateOutgoing(messageId: string, changes: Partial<OutgoingMessage>): Promise<boolean> {
    const messages = sentMessages.map(message =>
      message.messageId === messageId ? {...message, ...changes} : message
    );
    return holdOnTo(messages);
  }

  async function stop(): Promise<void> {
    if (readOnly || openedId === null) return;
    try {
      await interruptConversation(openedId);
      void refreshView();
    } catch (error) {
      errorNote = sentenceFor(error);
    }
  }

  /** Throw away a message that is still waiting for the agent.
   *
   * The record is what takes the copy off the screen: a discarded message gets its own
   * row, and this browser stops drawing anything the record has a row for. So there is
   * nothing to undo here if the answer is no — the message has already run, and its row
   * is on its way.
   */
  async function discard(heldPromptId: string, forEdit = false): Promise<boolean> {
    if (readOnly || openedId === null) return false;
    errorNote = null;
    const senderMessageId = view?.held_prompts.find((held) => held.held_prompt_id === heldPromptId)?.sender_message_id ?? null;
    let discarded: boolean;
    try {
      ({ discarded } = await discardHeldPrompt(openedId, heldPromptId, forEdit));
    } catch (error) {
      errorNote = sentenceFor(error);
      // No answer is not a refusal: the server can still discard the message. Only the
      // record says what happened, so this one case waits for it.
      await refreshView();
      return !(view?.held_prompts ?? []).some((held) => held.held_prompt_id === heldPromptId);
    }
    // Taken back to edit: the record keeps no row for it, so nothing else takes this
    // tab's copy off the screen. Its words are in the composer now.
    if (forEdit && senderMessageId !== null) await stopDrawing(senderMessageId);
    // The write is answered. The row leaves when the record is read again, and the
    // caller waits for that only a short, limited time.
    await withinScreenWait(refreshView());
    return discarded;
  }

  async function promote(heldPromptId: string, mode: "send_now" | "steer"): Promise<void> {
    if (readOnly || openedId === null) return;
    errorNote = null;
    try {
      const promotedMessageId = view?.held_prompts.find(
        (held) => held.held_prompt_id === heldPromptId
      )?.sender_message_id ?? null;
      const result = await promoteHeldPrompt(openedId, heldPromptId, mode);
      if (result.promoted && (result.fate === "started" || result.fate === "injected") && promotedMessageId !== null) {
        await holdOnTo(sentMessages.map(message => message.messageId === promotedMessageId ? {...message, accepted: true} : message));
      }
      if (result.promoted && (result.fate === "refused" || result.fate === "uncertain")) {
        fateNote = fateSentence(result);
        fateNoteIsTerminal = true;
        fateNoteMessageId = promotedMessageId;
      }
      await withinScreenWait(refreshView());
    } catch (error) {
      errorNote = sentenceFor(error);
    }
  }

  async function answer(optionId: string): Promise<void> {
    const askId = ask?.askId;
    if (readOnly || busy || !permissionAvailable || askId === undefined || openedId === null) return;
    if (answeredPermissionAsk === askId) return;
    askNoteKey = `permission:${askId}`;
    askNote = null;
    askNoteSaved = false;
    busy = true;
    try {
      const { fate } = await answerPermissionAsk(openedId, askId, optionId);
      askNoteSaved = fate === "saved";
      askNote = fate !== "refused"
        ? null
        : "The backend did not take that answer. Cancelling the turn always works.";
      if (fate !== "refused") answeredPermissionAsk = askId;
      void refreshView();
    } catch (error) {
      askNote = sentenceFor(error);
    } finally {
      busy = false;
    }
  }

  async function submitUserInput(answers: UserInputAnswers): Promise<boolean> {
    const requestId = userInput?.requestId;
    if (readOnly || busy || !userInputAvailable || requestId === undefined || openedId === null) return false;
    if (answeredUserInput === requestId) return false;
    askNoteKey = `user_input:${requestId}`;
    askNote = null;
    askNoteSaved = false;
    busy = true;
    try {
      const { fate } = await answerUserInput(openedId, requestId, answers);
      askNoteSaved = fate === "saved";
      askNote = fate !== "refused"
        ? null
        : "The backend did not take those answers. You can try again or stop the turn.";
      if (fate !== "refused") answeredUserInput = requestId;
      void refreshView();
      return fate !== "refused";
    } catch (error) {
      askNote = sentenceFor(error);
      return false;
    } finally {
      busy = false;
    }
  }

  /** New is the caller's to define, because what it means depends on what owns the
   *  conversation. All this does is let go of the one on screen once they have. */
  async function newConversation(): Promise<void> {
    if (readOnly || onNewConversation === undefined) return;
    try {
      await onNewConversation();
    } catch (error) {
      errorNote = sentenceFor(error);
      return;
    }
    closeStream();
    // Leave saved sends under the conversation where they were attempted.
    sentMessages = [];
    activePersistenceId = null;
    openedId = null;
    void adoptUnopenedPersistence(persistenceKey);
    view = null;
    reader = null;
    fateNote = null;
    errorNote = null;
    askNote = null;
    askNoteSaved = false;
  }

  /** Read the record again, and tell whatever is waiting on it what the record said.
   *
   * Reading and being told are one thing rather than two. A copy brought back from before
   * the page reloaded says nothing while it waits for the record, so a read that stops
   * short leaves it waiting for a read that has already happened.
   *
   * A conversation switched away from part-way through loses its say: the trouble mark and
   * the telling both belong to the reader that is still the current one.
   */
  function readTheRecordAgain(): void {
    const reconnectingStream = reader;
    const reconnectingId = openedId;
    if (reconnectingId === null) return;
    if (reconnectingStream === null) {
      // The first read never got through, so there is no reader here to reconnect. Opening
      // is that same read from the start, and it is the one path for coming back to a
      // conversation — including a tab that came back before the server did.
      if (!opening) void openConversation(reconnectingId);
      return;
    }
    const stillTheCurrentReader = (): boolean =>
      reader === reconnectingStream && openedId === reconnectingId;
    reconnectingStream.connect().then(
      async () => {
        if (!stillTheCurrentReader()) return;
        await reconcileReceipts(reconnectingStream);
        if (stillTheCurrentReader()) theRecordHasBeenRead();
      },
      () => {
        if (stillTheCurrentReader()) connectionTrouble = true;
      }
    );
  }

  // A send whose answer never came must stop looking like one that is still on its way.
  // Both the rule and its wake-up belong to the module: this only says which list is
  // waiting and what to do once the waiting is over.
  $effect(() => tellWhenAWaitRunsOut(sentMessages, (told) => void holdOnTo(told)));

  onMount(() => {
    if (conversationId === null) void adoptUnopenedPersistence(persistenceKey);
    // App recovery also repairs a transcript whose own stream stalled silently.
    // Unknown sends still need receipt recovery when their transcript is not visible.
    // Each socket that becomes ready, the first included, reads the record again. A reader is
    // already subscribing again by itself and this joins that, and a first read that failed
    // before the socket was ready opens the conversation again.
    const stopWatchingTheConnection = onConnected(() => {
      void checkSendReceipts();
      const transcriptIsVisible = documentIsVisible && conversationState !== "rest";
      if (!transcriptIsVisible && !anOutgoingMessageIsWaitingOnTheRecord(sentMessages)) return;
      readTheRecordAgain();
    });
    const onVisible = (): void => {
      if (document.visibilityState !== "visible") return;
      void checkSendReceipts();
      // Coming back to the tab is the same read as opening it: what has happened since
      // the row this reader holds?
      readTheRecordAgain();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopWatchingTheConnection();
      document.removeEventListener("visibilitychange", onVisible);
      closeStream();
    };
  });
</script>

{#each executorAnswers as record (record.answerId)}
  <p class="executor-answer-status" data-executor-answer-status role="status">{record.sentence}</p>
{/each}
<ConversationPane
  bind:this={pane}
  onPreviewRunSelection={(selection) => { composerSelection = selection; }}
  title={title ?? null}
  subtitle={subtitle ?? null}
  roleLabel={historyOwner?.kind === "manager" ? "Manager" : label === "Chief of Staff" ? "Chief" : label === "Manager" ? "Manager" : "Worker"}
  conversationId={openedId ?? ""}
  {backendKey}
  conversationExists={started}
  backends={pickerBackends}
  workspaceFolder={view?.workspace_path_policy === "executor_default"
    ? "Panels workspace (Mac)" : view?.workspace_folder ?? null}
  {reader}
  acknowledgedMessageIds={committedMessageIds}
  transcriptLoading={ownerLoading || opening || (reader?.loading === true && reader.status === null)}
  bind:viewAnchor
  draftKey={persistenceKey}
  uploadDestination={uploadOwner ? {...uploadOwner, expected_conversation_id: started ? openedId : null} : null}
  {reconcileLocalSend}
  transcriptVisible={documentIsVisible}
  {rows}
  {visibleRows}
  outgoingMessages={[...sentMessages, ...pendingMessages]}
  heldPromptRows={visibleHeldRows}
  supportsSteer={view?.supports_steer ?? false}
  ownSenderLabel={senderLabel}
  {running}
  {ask}
  {userInput}
  askNote={permissionNote}
  {userInputNote}
  {permissionAvailable}
  {userInputAvailable}
  {activityUncertain}
  {destinationName}
  {current}
  readError={pickerReadError}
  onRetryModelChoices={pickerTicketId === null ? undefined : retryScopedChoices}
  models={backendSnapshot?.available_models ?? []}
  effortOptions={backendSnapshot?.reasoning_effort_options ?? []}
  composerCatalog={composerCatalog}
  startsOnModel={startValues?.model ?? null}
  startsOnReasoningEffort={startValues?.reasoning_effort ?? null}
  bind:conversationState
  {waitingOnPage}
  fateNote={visibleFateNote}
  errorNote={errorNote ?? pickerReadError}
  {connectionTrouble}
  {readOnly}
  {historyOwner}
  {pastConversations}
  pastConversationsLabel={`${label} conversation`}
  bind:selectedPastConversationId
  {workerSetup}
  ownerReadThroughSequence={view?.owner_read_through_sequence ?? 0}
  bind:lens
  composerPlaceholder={composerPlaceholder
    ?? (started ? `Message ${label}...` : "Send the first message to start it...")}
  sendAvailable={outgoingReady}
  onSend={(content, mode, picked, context) => send(content, mode, picked, undefined, context, undefined, true)}
  onStop={() => void stop()}
  onAnswer={(optionId) => void answer(optionId)}
  onSubmitUserInput={submitUserInput}
  onCancelTurn={() => void stop()}
  onDiscardHeldPrompt={(heldPromptId, forEdit) => discard(heldPromptId, forEdit)}
  onPromoteHeldPrompt={(heldPromptId, mode) => promote(heldPromptId, mode)}
  onStopDrawingHeldPrompt={(senderMessageId) => void stopDrawing(senderMessageId)}
  onSendHeldPromptAgain={(senderMessageId) => sendTheseWordsAgain(senderMessageId)}
  onNewConversation={() => void newConversation()}
  emptyState={beforeThereIsAConversation}
  showRunPicker={started || emptyState === undefined}
/>

<!-- Named apart from the prop it renders: a snippet takes the name it is declared with,
     so calling this one emptyState too would shadow the prop and render itself. -->
{#snippet beforeThereIsAConversation()}
  {#if !started && emptyState}
    {@render emptyState()}
  {:else if !emptyState && !readOnly && nothingSaidYet}
    <!-- B8: an empty conversation says so in one system line, centred in the empty area
         over the composer in its usual place. The first message takes it away. -->
    <div class="conversation-empty" data-conversation-empty data-conversation-empty-bare>
      <SystemLine align="center">No messages yet</SystemLine>
    </div>
  {/if}
{/snippet}

<style>
  .conversation-empty { display: flex; align-items: center; justify-content: center; flex: 1 0 auto; align-self: stretch; }
</style>
