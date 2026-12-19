<script lang="ts">
  import { arrive, leave } from "../../lib/motion/presence";
  import type { UploadDestination, ComposerSendContext } from "../../lib/conversation/videoUploads/contracts";
  import ConversationHistoryPicker from "./ConversationHistoryPicker.svelte";
  import SkeletonRegion from "../SkeletonRegion.svelte";
  import { floatingPanel } from "../../lib/floatingPanel";
  import type { HistoryOwnerKind } from "../../lib/catalogs/history";
  /** One composer and viewport survive movement between the reserved dock and full conversation. */
  import type {ConversationViewReader,ViewReaderAnchor} from '../../lib/conversation/view/reader.svelte';
  import { tick, setContext, type Snippet } from "svelte";
  import { registerShortcut } from "../../lib/keyboard/layer.svelte";
  import { COMPACT_LAYOUT_MEDIA_QUERY } from "../../lib/compactLayout";
  import { CREDENTIAL_REQUEST_READ_ONLY, CREDENTIAL_REQUEST_DRAFTS, type CredentialRequestDrafts } from '../../lib/conversation/credentialRequest.svelte';
  import { AskEntranceTracker } from "../../lib/conversation/askEntrance";
  import ConversationComposer from "./ConversationComposer.svelte";
  import ConversationDockRow from "./ConversationDockRow.svelte";
  import ConversationLensSwitch from "./ConversationLensSwitch.svelte";
  import { stageConversation, wideLayout } from "../../lib/stage/frame.svelte";
  import { conversationMenuRows } from "../../lib/pageHeader/logic/conversationMenu";
  import type { ListboxPickerController } from "./ListboxPicker.svelte";
  import SystemLine from "./SystemLine.svelte";
  import HeldPromptStack from "./composer/HeldPromptStack.svelte";
  import { TRANSCRIPT_SEND_ACTIONS, type TranscriptSendActions } from "../../lib/conversation/sentMessages/display";
  import { belongsInQueueTray, queuePosition, type SentMessage } from "../../lib/conversation/sentMessages/fate";
  import type { SentMessageLedger } from "../../lib/conversation/sentMessages/ledger.svelte";
  import ConversationViewport from "./viewport/ConversationViewport.svelte";
  import { transcriptHidden as hiddenTranscript } from "./viewport/placement";
  import { askShape, type ConversationSendOutcome, type RunSelection, type RunValues } from "../../lib/conversation/composer";
  import type { ConversationState } from "../../lib/conversation/conversationState";
  import {
    conversationThreadItemsForLens,
    nextConversationLens,
    type ConversationLens
  } from "../../lib/conversation/lens";
  import { askWaitingFor, copyText, dockPreviewText, dockStatusFrom, interruptedFrom, latestUnreadReply, paneFailureFrom, paneHeadStatus, paneTitleFor } from "../../lib/conversation/dockPresentation";
  import type { ConversationJump } from "./viewport/viewportConfiguration";
  import { elapsedTurnTime } from "../../lib/conversation/elapsedTime.svelte";
  import { formatDuration } from "../../lib/conversation/transcript";
  import { fittedTitle } from "../../lib/conversation/titleFit";
  import { lastTurnFailedFrom } from "../../lib/conversation/whatHappened";
  import type { TranscriptRow } from "../../lib/conversation/transcript";
  import type {
    ComposerCatalogEntry,
    BackendModel,
    BackendSnapshot,
    ConversationBackendKey,
    PastConversation,
    PermissionAskOption,
    PromptDeliveryMode,
    SentMessagePiece,
    UserInputAnswers,
    UserInputQuestion
  } from "../../lib/conversation/wire";

  let {
    conversationId,
    title = null,
    subtitle = null,
    workerSetup = null,
    roleLabel = "Worker",
    backendKey = null,
    conversationExists = false,
    workspaceFolder = null,
    rows = [],
    visibleRows = null,
    outgoingMessages = [],
    withdrawnDisplayIds = new Set<string>(),
    running = false,
    ask = null,
    userInput = null,
    askNote = null,
    userInputNote = null,
    permissionAvailable = true,
    userInputAvailable = true,
    activityUncertain = false,
    destinationName,
    current = { backendKey: null, model: null, reasoningEffort: null },
    readError = null,
    onRetryModelChoices,
    onPreviewRunSelection,
    models = [],
    backends = $bindable([]),
    ownSenderLabel = null,
    effortOptions = [],
    composerCatalog = [],
    startsOnModel = null,
    startsOnReasoningEffort = null,
    sentMessages = null,
    supportsSteer = false,
    fateNote = null,
    errorNote = null,
    undeliveredReason = null,
    connectionTrouble = false,
    composerPlaceholder = "Message the agent...",
    composerDisabled = false,
    sendAvailable = true,
    showRunPicker = true,
    readOnly = false,
    historyOwner,
    pastConversations = [],
    pastConversationsLabel = "Conversation",
    selectedPastConversationId = $bindable(null),
    ownerReadThroughSequence = 0,
    lens = $bindable("focus"),
    conversationState = $bindable(null),
    waitingOnPage = null,
    emptyState,
    reader = null,
    viewAnchor = $bindable(null),
    transcriptVisible = true,
    draftKey,
    uploadDestination = null,
    transcriptLoading = false,
    onSend,
    onStop,
    onAnswer,
    onSubmitUserInput,
    onCancelTurn,
    onDiscardHeldPrompt,
    onPromoteHeldPrompt,
    onStopDrawingHeldPrompt,
    onSendHeldPromptAgain,
    onNewConversation
  }: {
    /** Which conversation is on the screen. A message's files are fetched under it, so a
     *  piece can only ever reach a file kept for the conversation it belongs to. */
    reader?: ConversationViewReader | null;
    viewAnchor?: ViewReaderAnchor | null;
    transcriptVisible?: boolean;
    draftKey: string;
    uploadDestination?: UploadDestination | null;
    transcriptLoading?: boolean;
    conversationId: string;
    /** Who this conversation is with, in the page's own words ("Vylo pricing and launch",
     *  "Coding worker"), for the opened pane's top bar. Without it the role names it. */
    title?: string | null;
    /** Who does the work, in a quieter voice after the title (a ticket's "Coding worker"). */
    subtitle?: string | null;
    /** The owning Ticket's Worker being prepared; the status line says so until a turn runs. */
    workerSetup?: import("../../lib/navigation/contracts").WorkerSetup | null;
    roleLabel?: "Worker" | "Manager" | "Chief";
    backendKey?: ConversationBackendKey | null;
    /** Whether there is a conversation yet, which is what fixes its backend. Holding an id
     *  is not one existing, so only whoever has read the record can say. */
    conversationExists?: boolean;
    workspaceFolder?: string | null;
    rows?: readonly TranscriptRow[];
    /** Rows this lens draws. The complete rows still own turn structure. */
    visibleRows?: readonly TranscriptRow[] | null;
    /** Messages this browser has sent that the record does not have yet, oldest first. */
    outgoingMessages?: readonly SentMessage[];
    withdrawnDisplayIds?: ReadonlySet<string>;
    running?: boolean;
    ask?: {
      askId: string;
      title: string;
      detail: string | null;
      options: readonly PermissionAskOption[];
    } | null;
    userInput?: {
      requestId: string;
      questions: readonly UserInputQuestion[];
    } | null;
    askNote?: string | null;
    userInputNote?: string | null;
    permissionAvailable?: boolean;
    userInputAvailable?: boolean;
    activityUncertain?: boolean;
    destinationName?: string;
    current?: RunValues;
    readError?: string | null;
    onRetryModelChoices?: () => Promise<void>;
    onPreviewRunSelection?: (selection: RunSelection | null) => void;
    models?: readonly BackendModel[];
    /** Every backend this machine reported. The composer's rail chooses from them while
     *  there is no conversation to be fixed to one. */
    backends?: readonly BackendSnapshot[];
    /** The label this pane sends under, so your own messages are not labelled as yours. */
    ownSenderLabel?: string | null;
    effortOptions?: readonly string[];
    /** The typed text shortcuts this conversation offers in the composer. */
    composerCatalog?: readonly ComposerCatalogEntry[];
    /** What a conversation started from here would run on, for the composer to show while
     *  there is none. Its owner resolved them; nothing here reads them. */
    startsOnModel?: string | null;
    startsOnReasoningEffort?: string | null;
    /** The destination's sent-message ledger, for the composer's own sends. */
    sentMessages?: SentMessageLedger | null;
    supportsSteer?: boolean;
    fateNote?: string | null;
    errorNote?: string | null;
    /** Why a send from the dock was not delivered, said under the composer. */
    undeliveredReason?: string | null;
    connectionTrouble?: boolean;
    composerPlaceholder?: string;
    composerDisabled?: boolean;
    sendAvailable?: boolean;
    showRunPicker?: boolean;
    /** A historical transcript is visible through this single boundary. No mutation
     *  control is rendered inside it. */
    readOnly?: boolean;
    /** The owner's earlier conversations, for the options menu to offer beside its own
     *  actions. Empty for an owner that keeps one, and then no picker is drawn. */
    historyOwner?: {kind:HistoryOwnerKind;id:string};
    pastConversations?: readonly PastConversation[];
    /** What the picker is called to a screen reader, in the owner's own words. */
    pastConversationsLabel?: string;
    /** Which earlier conversation the owner is reading, or null for the current one.
     *  The owner opens what this names; nothing here reads it back. */
    selectedPastConversationId?: string | null;
    /** How far through the record this person has read, from the conversation view. */
    ownerReadThroughSequence?: number;
    /** Which projection of this conversation record is visible. */
    lens?: ConversationLens;
    /** How far open the conversation is, or null for a page that is not making a layer of
     *  it. The page sets what it opens in; this writes back when the person moves it. */
    conversationState?: ConversationState | null;
    /** A decision for the person that the page shows above the dock (a proposal awaiting
     *  their approval). The dock's line then says the conversation waits on them. */
    waitingOnPage?: "approval" | null;
    emptyState?: Snippet;
    onSend: (
      content: SentMessagePiece[],
      mode: PromptDeliveryMode,
      runSelection: RunSelection | null,
      context?: ComposerSendContext
    ) => Promise<ConversationSendOutcome>;
    onStop?: () => void;
    onAnswer?: (optionId: string) => void;
    onSubmitUserInput?: (answers: UserInputAnswers) => Promise<boolean> | boolean | void;
    onCancelTurn?: () => void;
    /** Throw away one message that is still waiting for the agent, by its own id. */
    /** ``forEdit``: Edit took the message back to the composer (no "Discarded" row). */
    /** Resolves with false when the server did not discard the message. */
    onDiscardHeldPrompt?: (messageId: string, forEdit?: boolean) => Promise<boolean | void> | void;
    onStopDrawingHeldPrompt?: (senderMessageId: string) => Promise<void> | void;
    onSendHeldPromptAgain?: (senderMessageId: string) => Promise<void> | void;
    onPromoteHeldPrompt?: (
      heldPromptId: string,
      mode: "send_now" | "steer"
    ) => Promise<void> | void;
    onNewConversation?: () => void;
  } = $props();

  setContext(CREDENTIAL_REQUEST_READ_ONLY, () => readOnly);
  const credentialDrafts = $derived.by(() => { conversationId; return new Map() as CredentialRequestDrafts; });
  setContext(CREDENTIAL_REQUEST_DRAFTS, () => credentialDrafts);
  /** An ask slides in only when it arrives while the person is looking at this conversation.
   *  One that is already waiting when the page loads, the person navigates here, the tab comes
   *  back or the dock opens or closes is shown in place. */
  const askEntrance = new AskEntranceTracker();
  let animateAskEntrance = $state(false);
  $effect(() => {
    const status = reader?.status;
    const requestKey = status?.pending_user_input?.request_id
      ?? status?.pending_permission?.request_id ?? null;
    animateAskEntrance = askEntrance.update({ source: reader, ready: status?.authority === "current",
      visible: transcriptVisible, mode: conversationState, requestKey });
  });
  let placementReady = $state(false);
  let entryPresentationPending = $state(true);
  let paneElement = $state<HTMLDivElement | null>(null);
  let menuOpen = $state(false);
  let confirmArmed = $state(false);
  let menuElement = $state<HTMLDivElement | null>(null);
  let menuButton = $state<HTMLButtonElement | null>(null);


  // What the agent is doing, as the server says it. Before the live status arrives, the
  // conversation's record says only whether a turn runs. Stop and the composer follow the turn.
  let activity = $derived(reader?.status ? reader.status.activity : running ? "working" as const : "idle" as const);
  // The dock has an activity header. Full conversation has the turn head.
  let rowsForLens = $derived(visibleRows ?? rows);

  let turnStartedAt = $derived(reader?.status
    ? reader.workStartedAt
    : conversationThreadItemsForLens(rows, rowsForLens, lens).filter(item => item.kind === "turn").at(-1)?.startedAtUnixMilliseconds ?? null);

  // The opened pane's top bar says who the conversation is with and what it is doing. At rest
  // the bar is not drawn: the dock's status line says the same there.
  let headTitle = $derived(paneTitleFor(title, roleLabel));
  const headElapsed = elapsedTurnTime(() => (running || activity === "background") && !activityUncertain ? turnStartedAt : null);
  // A turn that failed, or a message that was not delivered, is said in the bar until the
  // person sends something after it: the same facts the dock's line and the error rows use.
  let headFailure = $derived(outgoingMessages.length > 0 ? null : paneFailureFrom(reader?.status
    ? { lastBoundaryFailed: reader.status.rest.last_boundary_failed, latestKind: reader.status.rest.latest_happened?.kind ?? null }
    : { lastBoundaryFailed: lastTurnFailedFrom(rows), latestKind: rows.at(-1)?.kind ?? null }));
  // The newest thing that happened is the turn being stopped: "Interrupted" until the next turn.
  let headInterrupted = $derived(outgoingMessages.length > 0 ? false : interruptedFrom(reader?.status
    ? reader.status.rest.latest_happened as { kind: string; ending?: string } | null
    : rows.findLast(row => row.kind === "turn_ended" || row.kind === "turn_stopped" || row.kind === "prompt") as { kind: string; ending?: string } | undefined));
  /** The one state of this conversation. The header, the dock's line and the turn meta read
   *  it, so they never disagree; "Working" is never shown while an ask waits. Its words never
   *  name a tool or command, so it reads the same in Focus and Full. */
  function stateFacts() {
    return {
      readOnly,
      activityUncertain,
      activity,
      waitingFor: askWaitingFor(reader?.status),
      waitingOnPage,
      workerSetup: workerSetup !== null,
      elapsed: headElapsed.seconds === null ? null : formatDuration(headElapsed.seconds),
      failure: headFailure,
      interrupted: headInterrupted
    };
  }
  let headStatus = $derived(paneHeadStatus(stateFacts()));
  /** The dock's line: setting up, working, waiting on the person, idle or machine offline. */
  let dockStatus = $derived(dockStatusFrom({
    conversation: stateFacts(),
    offline: activityUncertain,
    turnClock: headElapsed.seconds === null ? null : formatDuration(headElapsed.seconds)
  }));
  let jump = $state<ConversationJump | null>(null);
  let workspaceCopied = $state(false);
  let workspaceCopiedTimer: ReturnType<typeof setTimeout> | null = null;
  async function copyWorkspace(path: string): Promise<void> {
    if (!(await copyText(path))) return;
    workspaceCopied = true;
    if (workspaceCopiedTimer) clearTimeout(workspaceCopiedTimer);
    workspaceCopiedTimer = setTimeout(() => (workspaceCopied = false), 1500);
  }
  // A model list that could not be read because the machine is not connected is that same
  // machine state, which the dock already says. The model picker keeps the sentence and its
  // retry; the red line under the box is kept for failures nothing else explains.
  /** v11 (4): Edit on a queued message: it leaves the queue, and its words come back to the
   *  composer (after anything already written there). */
  let composerHandle = $state<ReturnType<typeof ConversationComposer> | null>(null);
  const outgoing = $derived([...outgoingMessages].sort((left, right) => left.sentAtUnixMilliseconds - right.sentAtUnixMilliseconds));
  const transcriptMessages = $derived(outgoing.filter(message => !belongsInQueueTray(message)));
  const queuedMessages = $derived(outgoing.filter(belongsInQueueTray).sort((left, right) => queuePosition(left) - queuePosition(right)));
  const hasNewOutgoing = $derived(outgoing.some(message => !message.restored));
  /** Whether the conversation is known to hold anything before the new sends. */
  const hasHistory = $derived(reader === null ? rows.length > 0 : reader.entryPhase === 'loading' || reader.pages.some(page => page.items.length > 0));
  const transcriptHidden = $derived(hiddenTranscript({ placementReady, entryPhase: reader?.entryPhase ?? null, newOutgoing: hasNewOutgoing, history: hasHistory }));
  const sendActions: TranscriptSendActions = {
    running: () => running,
    canSteer: () => supportsSteer && ask === null && userInput === null,
    discard: heldPromptId => onDiscardHeldPrompt?.(heldPromptId),
    promote: (heldPromptId, mode) => onPromoteHeldPrompt?.(heldPromptId, mode),
    editHeld: (heldPromptId, words) => editHeldPrompt(heldPromptId, words),
    canEditHeld: () => !readOnly && !!onDiscardHeldPrompt,
    editUpload: id => composerHandle?.editPendingSend(id),
    retryUpload: id => composerHandle?.retryPendingSend(id),
    removeUpload: id => sentMessages?.discard(id)
  };
  setContext<TranscriptSendActions>(TRANSCRIPT_SEND_ACTIONS, sendActions);

  export function takeBackUnsentMessage(content: readonly SentMessagePiece[]): boolean {
    return composerHandle?.takeBackUnsentMessage(content) ?? false;
  }
  async function editHeldPrompt(heldPromptId: string, words: string): Promise<void> {
    const composer = composerHandle;
    const origin = conversationId;
    if (!onDiscardHeldPrompt || composer === null) return;
    // The write's own answer says whether the message left the queue. A message that
    // already ran keeps its words in the thread, so they do not come back here.
    if (await onDiscardHeldPrompt(heldPromptId, true) === false) return;
    if (composer !== composerHandle || origin !== conversationId || readOnly) return;
    composer.takeBackQueuedWords(words);
  }
  let composerErrorNote = $derived(activityUncertain && errorNote !== null && errorNote === readError ? null : errorNote);

  /** The one control through the states, and what it means where it is standing.
   *
   * Drawn, not typed. A character is sized by the font's own idea of how much of its em to
   * fill, which left a 32px control carrying about twelve pixels of ink — the "absolutely
   * tiny" the owner reported. A stroked path fills the box it is given. */
  let stateControl = $derived(conversationState === null ? null : {
    opensIt: conversationState === "rest",
    label: conversationState === "rest" ? "Open the conversation full height" : "Close the conversation"
  });
  /** In the wide layout the Stage carries the open conversation: the top line names it, the
   *  page's ••• menu holds its options, and the dock's row holds Focus / Full and Close. A
   *  phone keeps the conversation's own head and its ••• menu. */
  let inStage = $derived(wideLayout.current && conversationState !== null);
  // An open conversation stands over the page, so the top line names the page.
  $effect(() => {
    if (!inStage || conversationState !== "opened") return;
    stageConversation.opened = true;
    return () => { stageConversation.opened = false; };
  });
  /** The earlier conversations, opened from the page's ••• menu: mounted on first use, its
   *  panel at the menu's button. */
  let stageHistoryAnchor = $state<HTMLElement | null>(null);
  let stageHistoryPicker = $state<ListboxPickerController>();
  async function openStageHistory(): Promise<void> {
    stageHistoryAnchor = document.querySelector<HTMLElement>("[data-stage-top-line] [data-page-actions]");
    await tick();
    stageHistoryPicker?.open();
  }
  let stageOptions = $derived(conversationMenuRows(
    { readOnly, stoppable: running && !!onStop, hasHistory: !!historyOwner, workspaceFolder: workspaceFolder ?? null },
    { stop: () => onStop?.(), startNew: () => onNewConversation?.(), openHistory: () => void openStageHistory(), copyWorkspace: folder => void copyText(folder) }));
  $effect(() => {
    if (!inStage || conversationState !== "opened") return;
    stageConversation.options = stageOptions;
    return () => { stageConversation.options = []; };
  });
  let unreadPreview = $derived(dockPreviewText(reader?.status
    ? reader.status.rest.latest_owner_message_sequence > ownerReadThroughSequence
      ? reader.status.rest.latest_owner_message_preview : null
    : latestUnreadReply(rows, ownerReadThroughSequence)));

  function closeMenu(): void {
    menuOpen = false;
    confirmArmed = false;
  }

  function onWindowPointerDown(event: PointerEvent): void {
    if (menuOpen && menuElement && !menuElement.contains(event.target as Node)) closeMenu();

  }

  // ⌘J opens and closes the conversation, and opening puts the caret in its composer. F
  // switches Focus and Full while it is open. Both belong to a pane on screen.
  const paneOnScreen = (): boolean => paneElement !== null && paneElement.offsetParent !== null;
  $effect(() => registerShortcut({
    id: "conversation",
    available: () => (conversationState === "rest" || conversationState === "opened") && paneOnScreen(),
    label: () => conversationState === "opened" ? "Close conversation" : "Open conversation",
    run: () => {
      if (conversationState === "rest") {
        conversationState = "opened";
        void tick().then(() => paneElement?.querySelector<HTMLElement>("[data-conversation-input]")?.focus({ preventScroll: true }));
        return;
      }
      conversationState = "rest";
      if (document.activeElement instanceof HTMLElement && paneElement?.contains(document.activeElement)) document.activeElement.blur();
    },
  }));
  $effect(() => registerShortcut({
    id: "lens",
    available: () => conversationState !== "rest" && paneOnScreen(),
    run: () => { lens = nextConversationLens(lens); },
  }));

  function onWindowKeydown(event: KeyboardEvent): void {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (menuOpen) {
      event.preventDefault();
      closeMenu();
      menuButton?.focus();
      return;
    }
    // Escape returns full conversation to the dock. A full-container pane stays open.
    if (conversationState === "opened") {
      event.preventDefault();
      conversationState = "rest";
      void tick().then(() => paneElement?.querySelector<HTMLButtonElement>("[data-conversation-state-control]")?.focus({ preventScroll: true }));
    }
  }

  /** Preview and Return share one action and restore focus to the corresponding control. */
  function moveThroughTheStates(): void {
    const restoreControlFocus = document.activeElement instanceof HTMLElement
      && paneElement?.contains(document.activeElement)
      && document.activeElement.hasAttribute("data-conversation-state-control");
    if (conversationState === "rest") conversationState = "opened";
    else if (conversationState === "opened") conversationState = "rest";
    if (restoreControlFocus) void tick().then(() => paneElement?.querySelector<HTMLButtonElement>("[data-conversation-state-control]")?.focus({ preventScroll: true }));
  }

  /** On a phone the owner types in the open conversation, which stands directly above the
   *  keyboard, never in the dock over a page the browser scrolls to show the field. The
   *  person's own focus decides, not only a tap on the field: a phone can move a near-miss
   *  tap's focus onto it. */
  function openForWritingOnAPhone(): void {
    if (conversationState === "rest" && window.matchMedia(COMPACT_LAYOUT_MEDIA_QUERY).matches) conversationState = "opened";
  }

  function stopFromTheMenu(): void {
    closeMenu();
    onStop?.();
    menuButton?.focus();
  }

  function confirmNewConversation(): void {
    onNewConversation?.();
    closeMenu();
  }

  /** The picker's value for the conversation the owner is on now, which has no id here. */
  const CURRENT_CONVERSATION = "__current__";

  function pastConversationName(entry: PastConversation): string {
    const started = new Date(entry.created_at * 1000);
    const when = Number.isNaN(started.valueOf())
      ? "Unknown date"
      : started.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
    return `${when} · ${entry.conversation_id}`;
  }

  function openConversation(event: Event): void {
    const picked = (event.currentTarget as HTMLSelectElement).value;
    selectedPastConversationId = picked === CURRENT_CONVERSATION ? null : picked;
  }
</script>

<svelte:window
  onpointerdown={onWindowPointerDown}
  onkeydown={onWindowKeydown}
/>

{#snippet notices()}
  {#if connectionTrouble}
    <span class="cv-state" data-conversation-connection role="img" aria-label="Connection trouble" title="Connection trouble">
      <svg class="cv-glyph cv-glyph--danger" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 6.2a8 8 0 0 1 11 0" /><path d="M4.6 8.6a5 5 0 0 1 6.8 0" /><path d="M8 11.6v.1" /><path d="m3 3 10 10" /></svg>
    </span>
  {/if}
{/snippet}
<!-- The conversation's options, in its own head on a phone. The wide layout hands them to the
     page's ••• menu (stageOptions). -->
{#snippet optionsMenu()}
  {#if !readOnly || historyOwner || pastConversations.length > 0 || workspaceFolder}
    <div class="chat-overflow" bind:this={menuElement}>
      <button
        type="button"
        class="cv-icon-button"
        bind:this={menuButton}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-label="Conversation options"
        title="Conversation options"
        onclick={() => (menuOpen ? closeMenu() : (menuOpen = true))}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true" class="cv-dots">
          <circle cx="3.5" cy="8" r="1.25" />
          <circle cx="8" cy="8" r="1.25" />
          <circle cx="12.5" cy="8" r="1.25" />
        </svg>
      </button>
      {#if menuOpen}
        <div class="chat-overflow-menu" data-conversation-options-menu popover="manual" {@attach floatingPanel(menuButton, "bottom-end")} in:arrive={{ from: { opacity: 0, y: -4 }, spring: "state" }} out:leave={{ to: { opacity: 0, y: -4 } }}>
          {#if !readOnly}
            <div class="chat-overflow-actions" role="menu" aria-label="Conversation">
              {#if running && onStop}
                <!-- v14 (2): while a turn is open (working, or waiting on an ask) the menu
                     leads with Stop; an ask has no Stop button of its own. -->
                <button
                  type="button"
                  class="chat-overflow-item"
                  role="menuitem"
                  data-conversation-stop={true}
                  data-conversation-menu-stop
                  onclick={stopFromTheMenu}
                >Stop the agent</button>
              {/if}
              {#if confirmArmed}
                <button
                  type="button"
                  class="chat-overflow-item chat-overflow-item--confirm"
                  role="menuitem"
                  data-conversation-new-confirm
                  onclick={confirmNewConversation}
                >Confirm — this ends the current one</button>
              {:else}
                <button
                  type="button"
                  class="chat-overflow-item"
                  role="menuitem"
                  data-conversation-new-arm
                  onclick={() => (confirmArmed = true)}
                >New conversation</button>
              {/if}
            </div>
          {/if}
          <!-- The earlier conversations sit under the actions rather than in a row
               above the card: the card is already named by the screen it is on. A
               read-only pane keeps this section and loses the one above it, so the
               way back to the current conversation is where it was left. -->
          {#if historyOwner}
            <div class="chat-overflow-section">
              <span class="chat-overflow-label" aria-hidden="true">Earlier conversations</span>
              <ConversationHistoryPicker owner={historyOwner} bind:selected={selectedPastConversationId} label={pastConversationsLabel} {conversationExists} />
            </div>
          {:else if pastConversations.length > 0}
            <label class="chat-overflow-section chat-overflow-history" data-conversation-history>
              <span class="chat-overflow-label">Earlier conversations</span>
              <select
                aria-label={pastConversationsLabel}
                value={selectedPastConversationId ?? CURRENT_CONVERSATION}
                onchange={openConversation}
              >
                <option value={CURRENT_CONVERSATION}>
                  {selectedPastConversationId === null && !conversationExists
                    ? "Current · new conversation"
                    : "Current conversation"}
                </option>
                {#each pastConversations as entry (entry.conversation_id)}
                  <option value={entry.conversation_id}>{pastConversationName(entry)}</option>
                {/each}
              </select>
            </label>
          {/if}
          {#if workspaceFolder}
            <!-- A fact, not an action: where the agent works. The path wraps, because
                 either truncated end can be the part that identifies it. -->
            <div class="chat-overflow-section chat-overflow-fact" data-conversation-workspace>
              <span class="chat-overflow-label">Workspace</span>
              <div class="chat-overflow-fact-row">
                <span class="chat-overflow-path">{workspaceFolder}</span>
                <button type="button" class="cv-icon-button cv-icon-button--small" data-conversation-workspace-copy
                  aria-label={workspaceCopied ? "Workspace path copied" : "Copy the workspace path"}
                  title={workspaceCopied ? "Copied" : "Copy"}
                  onclick={() => void copyWorkspace(workspaceFolder)}>
                  <svg viewBox="0 0 16 16" aria-hidden="true">
                    {#if workspaceCopied}<path d="m3.5 8.5 3 3 6-7" />
                    {:else}<rect x="5.5" y="5.5" width="8" height="8" rx="1.75" /><path d="M10.5 3.5v-.25A1.75 1.75 0 0 0 8.75 1.5h-5.5A1.75 1.75 0 0 0 1.5 3.25v5.5A1.75 1.75 0 0 0 3.25 10.5h.25" />{/if}
                  </svg>
                </button>
              </div>
            </div>
          {/if}
        </div>
      {/if}
    </div>
  {/if}
{/snippet}

<div
  class="chat-panel"
  data-conversation-pane
  data-conversation-id={conversationId}
  data-conversation-read-only={readOnly ? "true" : undefined}
  data-conversation-read-only-boundary={readOnly ? "true" : undefined}
  data-conversation-state={conversationState}
  data-conversation-lens={lens}
  bind:this={paneElement}
>
  {#if !inStage}
  <div class="chat-head">
    <div class="chat-head-identity" data-conversation-head-identity>
      <span class="chat-head-name">
        <span class="chat-head-title" data-conversation-title title={headTitle} use:fittedTitle={headTitle}>{headTitle}</span>
      </span>
      {#if headStatus}
        <!-- One derived state (conversationState), the same the dock's line reads. -->
        <!-- The shared system line, its mark inline beside the title: "Setting up"
             with a spinner, "Machine offline" with a still dot, the dock's words (A4). -->
        <span class="cv-state" data-conversation-head-status={headStatus.state}
          role="status" title={headStatus.text}>
          <SystemLine mark={headStatus.mark === "spinner" ? "spinner" : headStatus.mark === null ? null : "dot"}>{headStatus.text}</SystemLine>
        </span>
      {/if}
      {@render notices()}
    </div>
    <ConversationLensSwitch bind:lens />
    <div class="chat-head-right">
      {#if stateControl !== null && conversationState !== "rest"}
        <!-- "Close" returns to the dock: a quiet text button, the label alone. -->
        <button
          type="button"
          class="chat-head-collapse"
          data-conversation-state-control
          data-conversation-expand={stateControl.opensIt ? true : undefined}
          data-conversation-collapse={stateControl.opensIt ? undefined : true}
          aria-label={stateControl.label}
          title={stateControl.label}
          onclick={moveThroughTheStates}
        >
          <span class="chat-head-collapse-label">{stateControl.opensIt ? "Open" : "Close"}</span>
        </button>
      {/if}
      {@render optionsMenu()}
    </div>
  </div>
  {/if}

  <div class="conversation-reader" hidden={conversationState === "rest" || !transcriptVisible}>
  <!-- The conversation is never taken off the screen to say that it is loading. A
       region that removes its children while it waits removes the transcript the
       reader is in, and with it everything the viewport knows about where they were. -->
  {#if reader?.entryPhase === 'error'}
    <div class="chat-receipt" role="status" data-conversation-entry-status="error">The conversation did not load.
      <button type="button" class="chat-qrow-act" onclick={() => { void reader?.connect().catch(() => undefined); }}>Retry conversation</button>
    </div>
  {/if}
  <!-- A transcript that is still being read or placed is hidden, never removed. The shape
       of a conversation stands in its place, so the pane is never empty while it waits. -->
  {#if transcriptHidden && reader?.entryPhase !== 'error'}
    <div class="conversation-transcript-placeholder" data-conversation-placeholder>
      <SkeletonRegion shape="conversation" layout="fill" loadingText="Loading conversation…" />
    </div>
  {/if}
  <div class="conversation-transcript-region" data-conversation-entry={reader?.entryPhase ?? 'idle'}
    data-conversation-ask-open={!readOnly && (ask !== null || userInput !== null) ? true : undefined}
    style:visibility={transcriptHidden ? 'hidden' : undefined}
    aria-busy={reader?.entryPhase !== 'error' && (!placementReady || entryPresentationPending || transcriptLoading || reader?.entryPhase === 'loading' || reader?.entryPhase === 'placing')}>
  <ConversationViewport
    bind:placementReady
    bind:entryPresentationPending
    {ownerReadThroughSequence}
    bind:viewAnchor
    {reader}
    onStopDrawingMessage={onStopDrawingHeldPrompt}
    onSendAgain={onSendHeldPromptAgain}
    {conversationId}
    {rows}
    visibleRows={rowsForLens}
    {lens}
    outgoingMessages={transcriptMessages}
    {withdrawnDisplayIds}
    {models}
    {ownSenderLabel}
    {activityUncertain}
    {destinationName}
    {conversationState}
    {emptyState}
    bind:jump
  />
  </div>

  </div>

  <!-- Activity and the latest unread preview belong to the dock surface above the input. -->
  {#if conversationState === "rest" || (inStage && conversationState === "opened")}
    <ConversationDockRow opened={conversationState === "opened"} preview={unreadPreview} status={dockStatus} bind:lens {notices}
      askBelow={ask !== null || userInput !== null} onToggle={moveThroughTheStates} />
  {/if}
  {#if inStage && historyOwner && stageHistoryAnchor}
    <ConversationHistoryPicker owner={historyOwner} bind:selected={selectedPastConversationId} label={pastConversationsLabel} {conversationExists}
      hideTrigger anchor={stageHistoryAnchor} bind:controller={stageHistoryPicker} />
  {/if}

  <!-- The way back to the newest line is a 32px round icon button centred on the column,
       8px above the composer. The slot takes no room in the flow. -->
  {#if jump && conversationState !== "rest"}
  <div class="cv-status-slot" data-conversation-status-slot>
      <button
        type="button"
        class="cv-jump"
        data-conversation-jump
        aria-label={jump.label === "Jump to latest" ? "Jump to latest message" : `Jump to latest message (${jump.label})`}
        title={jump.label}
        onclick={(event) => jump?.go(event.currentTarget)}
      ><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.5v9M4.5 9 8 12.5 11.5 9" /></svg></button>
  </div>
  {/if}

  {#snippet queue()}
    <HeldPromptStack messages={queuedMessages} actions={sendActions} ownSenderLabel={ownSenderLabel ?? "owner"}/>
  {/snippet}
  {#if readOnly}
    <div class="conversation-read-only" data-conversation-read-only-notice>
      Past conversation · read only
    </div>
  {:else}
    <ConversationComposer
      bind:this={composerHandle}
      {draftKey}
      {uploadDestination}
      conversationId={conversationExists ? conversationId : null}
      {backendKey}
      {conversationExists}
      {running}
      {ask}
      {animateAskEntrance}
      {askNote}
    {userInputNote}
    {permissionAvailable}
    {userInputAvailable}
      {current}
      {readError}
      {onRetryModelChoices}
      {onPreviewRunSelection}
      {models}
      bind:backends
      {effortOptions}
      {composerCatalog}
      {startsOnModel}
      {startsOnReasoningEffort}
      {sentMessages}
      {supportsSteer}
      {fateNote}
      errorNote={composerErrorNote}
      {undeliveredReason}
      placeholder={composerPlaceholder}
      disabled={composerDisabled}
      {sendAvailable}
      {showRunPicker}
      {queue}
      {onSend}
      onMessageComposed={() => { if (conversationState === "rest") conversationState = "opened"; }}
      {onStop}
      {onAnswer}
      {userInput}
      {onSubmitUserInput}
      {onCancelTurn}
      {onDiscardHeldPrompt}
      {onPromoteHeldPrompt}
      {onStopDrawingHeldPrompt}
      {onSendHeldPromptAgain}
      onFieldChosen={openForWritingOnAPhone}
    />
  {/if}
</div>

<style>
  .conversation-reader { display:flex; flex-direction:column; flex:1; min-height:0; position:relative; }
  .conversation-transcript-placeholder { position:absolute; inset:0; display:flex; pointer-events:none; }
  /* An empty conversation is the composer in its normal bottom place, as in every other
     state, and an empty canvas above it. */
  .conversation-reader[hidden] { display:none; }
  .conversation-transcript-region { display:flex; flex:1; min-height:0; min-width:0; }
  /* While an ask is open (a question, a permission or a key request), a transcript shorter than
     the room above the card sits at the foot of that room, its last item a bottom pad over the card; the empty
     space goes above the first message. A taller transcript fills the room and scrolls as
     before. In the dock the reader is hidden. */
  .conversation-transcript-region[data-conversation-ask-open] :global(.chat-thread-content) { margin-block-start: auto; }
  /* The component measures itself, not the window. The same pane is narrow in a side
     panel on a wide screen, and a host that names no container of its own — the Chief
     conversation is one — still gets the adaptation. */
  :global([data-conversation-pane]) {
    container-type: inline-size;
    container-name: conversation-pane;
  }
  /* The stack under the transcript (status slot, composer) has no gap of its own. */
  :global(.conversation-layer [data-conversation-pane]) { gap: 0; }
  /* Rest keeps the same child viewport mounted, but gives its head and thread no display. */
  :global([data-conversation-pane][data-conversation-state="rest"] .chat-head),
  :global([data-conversation-pane][data-conversation-state="rest"] .chat-thread-shell) {
    display: none;
  }

  /* --- Header: title, state, lens, collapse, options. 56 tall; space, not a rule, sets it
     off from the transcript. The title keeps at least 24px from the lens control. */
  .chat-head-identity {
    display: flex;
    flex: 1 1 auto;
    margin-inline-end: var(--cv-s3);
    align-items: center;
    gap: var(--cv-s3);
    min-width: 0;
    overflow: hidden;
  }
  /* The ticket's title alone, one line, ellipsized, 17/24: answer headings are smaller. */
  .chat-head-name { display: flex; align-items: baseline; min-width: 0; flex: 0 1 auto; }
  .chat-head-title {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    color: var(--cv-ink);
    font: var(--cv-weight-title) 17px/24px var(--cv-font);
  }
  .cv-state {
    display: inline-flex;
    flex: 0 1 auto;
    align-items: center;
    gap: 6px;
    min-width: 0;
    color: var(--cv-t3);
    font: var(--cv-weight-body) var(--cv-type-meta)/var(--cv-leading-meta) var(--cv-font);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .cv-state[data-conversation-head-status="working"] { flex-shrink: 0; }
  @container conversation-pane (max-width: 540px) {
    /* Not at rest: this rule outranked the rest rule's display:none and drew the head over the dock. */
    .chat-panel:not([data-conversation-state="rest"]) .chat-head:has([data-conversation-head-status="working"]) {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto auto;
      grid-template-rows: 32px 24px;
      row-gap: 0;
    }
    .chat-head-identity:has([data-conversation-head-status="working"]) { display: contents; }
    .cv-state[data-conversation-head-status="working"] { grid-area: 2 / 1 / 3 / -1; }
  }
  .cv-state :global(.cv-system-line-words) { overflow: hidden; text-overflow: ellipsis; }

  /* "Close" is the dock's "Open" without the arrow: a quiet text control, 32 high, no fill and
     no edge at rest, a fill on hover. */
  .chat-head-collapse {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 14px;
    border: 0;
    border-radius: var(--cv-r-pill);
    background: transparent;
    color: var(--cv-system-action-ink);
    font: var(--cv-weight-label) var(--cv-type-control)/var(--cv-leading-control) var(--cv-font);
    cursor: pointer;
    transition: color var(--cv-dur-fast) var(--cv-ease-out), background-color var(--cv-dur-fast) var(--cv-ease-out);
  }
  .chat-head-collapse:hover, .chat-head-collapse:focus-visible { color: var(--cv-ink); background-color: var(--cv-control); }
  .chat-head-collapse:focus-visible { outline: var(--cv-focus-width) solid var(--cv-accent); outline-offset: var(--cv-focus-offset); }

  .conversation-read-only {
    flex: none;
    padding: var(--cv-s3) 0 var(--cv-s5);
    color: var(--cv-t3);
    font: var(--cv-weight-body) var(--cv-type-meta)/var(--cv-leading-meta) var(--cv-font);
    text-align: center;
  }
</style>
