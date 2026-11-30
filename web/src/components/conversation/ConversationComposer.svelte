<script lang="ts">
  import { messageNotDelivered } from "../../lib/conversation/transcript";
  /** The one place text goes in, and the one place a change to the run rides out on.
   *
   * What is typed here is this component's own and nothing arriving from the server ever
   * touches it. A model or effort picked here changes nothing until the next message
   * carries it; closing the picker without sending leaves the conversation exactly as it
   * was. When an ask is waiting the whole box gives way to it, because until it is
   * answered there is nothing else this composer could usefully do.
   *
   * Pressing Enter puts the current draft into the conversation and leaves the box open
   * for the next message. Uploads can keep running after the draft leaves the box.
   * Edit can take back the outgoing text and attachments when the next draft is empty.
   *
   * Writing a catalog token starts the message with slash, dollar, or at. While the cursor
   * is still inside that first word the eligible catalog entries are offered under it.
   * Choosing one inserts its exact text. The message still goes as ordinary text.
   */
  import { onMount, tick, type Snippet } from "svelte";
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "../../lib/queryCatalogue";
  import { videoUploadAdapter } from "../../lib/conversation/videoUploads/adapter";
  import { mintOutgoingMessage, reserveOutgoingMessageImages, reserveOutgoingMessageFiles, releaseOutgoingMessageImages, releaseOutgoingMessageFiles } from "../../lib/conversation/outgoing";
  import { AttachmentTransfers, pendingUploadsAsPieces, releaseLocalPreview, restoredPendingUploads } from "../../lib/conversation/videoUploads/uploads";
  import { rememberSentAttachments } from "../../lib/conversation/localSentMedia";
  import type { PendingVideo, UploadDestination, ComposerSendContext } from "../../lib/conversation/videoUploads/contracts";
  import { LocalComposerSends, resumeLocalSendsAfterUpdate, releaseRemovedLocalSends, recallLocalSends, rememberLocalSends, recallDraftVideo, rememberDraftVideo, type PendingComposerSend } from "../../lib/conversation/videoUploads/localSends";

  import { catalogEntriesForTrigger, catalogEntriesMatching } from "./composer/catalog";
  import Composer from "./Composer.svelte";
  import ComposerCatalogMenu from "./ComposerCatalogMenu.svelte";
  import SystemLine from "./SystemLine.svelte";
  import {
    orderedComposerAttachments, attachmentByteLabel,
    type ComposerAttachmentReference
  } from "./composer/attachments";
  import ComposerRunControls from "./composer/ComposerRunControls.svelte";
  import PermissionAskCard from "./PermissionAskCard.svelte";
  import UserInputQuestionPanel from "./UserInputQuestionPanel.svelte";
  import {
    beginComposerSend,
    restoreRefusedComposerSend,
    type ComposerDraft,
    type ComposerSendAttempt
  } from "./composer/draftTransaction";
  import { untrack } from "svelte";
  import { readComposerDraft, writeComposerDraft } from "../../lib/conversation/composerDraft";
  import {
    applyComposerRunSelectionIntent,
    composerPlaceholderFor,
    resolveComposerRunControls
  } from "../../lib/conversation/runControls/logic/runSelection";
  import type {
    ComposerRunControlIntents,
    ComposerRunControlsInput,
    ComposerRunSelection,
    ComposerRunSelectionIntent
  } from "../../lib/conversation/runControls/contracts";
  import type { ConversationSendOutcome, RunValues } from "../../lib/conversation/composer";
  import { askShape } from "../../lib/conversation/composer";
  import { pendingAnswerAttachments, userInputUploadDraftKey } from "../../lib/conversation/userInput";
  import { catalogTokenAtMessageStart } from "../../lib/conversation/composerCatalog";
  import type { HeldPromptRow } from "../../lib/conversation/heldPrompts";
  import {
    createVoiceCapture,
    voiceCaptureAvailable,
    voiceCaptureSupported,
    type VoiceCapture,
    type VoiceCaptureState
  } from "../../lib/conversation/voiceCapture";
  import {
    releasePendingImages,
    restoredPendingImages,
    type PendingConversationImage
  } from "../../lib/conversation/pendingImages";
  import {
    restoredPendingFiles,
    type PendingConversationFile
  } from "../../lib/conversation/pendingFiles";
  import type {
    ComposerCatalogEntry,
    BackendModel,
    BackendSnapshot,
    ConversationBackendKey,
    PermissionAskOption,
    PromptDeliveryMode,
    SentMessagePiece,
    UserInputAnswers,
    UserInputAttachment,
    UserInputQuestion
  } from "../../lib/conversation/wire";

  let {
    conversationId = null,
    draftKey,
    uploadDestination = null,
    reconcileLocalSend = async () => false,
    onPendingSends,
    onMessageComposed,
    backendKey = null,
    conversationExists = false,
    running = false,
    animateAskEntrance = false,
    ask = null,
    userInput = null,
    askNote = null,
    userInputNote = null,
    permissionAvailable = true,
    userInputAvailable = true,
    current = { model: null, reasoningEffort: null },
    readError = null,
    onRetryModelChoices,
    onPreviewRunSelection,
    models = [],
    backends = $bindable([]),
    effortOptions = [],
    composerCatalog = [],
    startsOnModel = null,
    startsOnReasoningEffort = null,
    heldPromptRows = [],
    supportsSteer = false,
    fateNote = null,
    errorNote = null,
    undeliveredReason = null,
    placeholder = "Message the agent...",
    disabled = false,
    sendAvailable = true,
    showRunPicker = true,
    queue,
    onSend,
    onStop,
    onAnswer,
    onSubmitUserInput,
    onCancelTurn,
    onDiscardHeldPrompt,
    onPromoteHeldPrompt,
    onStopDrawingHeldPrompt,
    onSendHeldPromptAgain,
    onFieldChosen
  }: {
    /** The current conversation, or none before the first message creates it. */
    conversationId?: string | null;
    draftKey: string;
    uploadDestination?: UploadDestination | null;
    reconcileLocalSend?: (messageId: string) => Promise<boolean>;
    /** The transcript draws the browser-owned send until transport takes over. */
    onPendingSends?: (entries: readonly PendingComposerSend[]) => void;
    /** A valid message left the draft. Opens a closed conversation before any upload settles. */
    onMessageComposed?: () => void;
    /** The backend this conversation runs on — or, before there is one, the backend a
     *  message sent from here would create it on. */
    backendKey?: ConversationBackendKey | null;
    /** Whether there is a conversation yet. It is what fixes the backend: one that exists
     *  has a live process behind it and cannot be moved to another. */
    conversationExists?: boolean;
    running?: boolean;
    /** Only an ask that arrives live in the visible pane earns an entrance. */
    animateAskEntrance?: boolean;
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
    current?: RunValues;
    /** What this conversation's own backend offers. */
    readError?: string | null;
    onRetryModelChoices?: () => Promise<void>;
    onPreviewRunSelection?: (selection: ComposerRunSelection, backend?: ConversationBackendKey) => void;
    models?: readonly BackendModel[];
    /** Every backend this machine reported, each with its own catalog. What the rail
     *  chooses from before a conversation exists; empty is a caller that has not read
     *  them, and then there is nothing to switch to. */
    backends?: readonly BackendSnapshot[];
    effortOptions?: readonly string[];
    /** The typed text shortcuts this conversation offers in the composer. */
    composerCatalog?: readonly ComposerCatalogEntry[];
    /** What a conversation started from here would run on, before there is one: the
     *  owner's own values, resolved by the same code that will create it. They are what
     *  the selectors show with nothing picked, and neither is ever offered as an option.
     *  The model rides out with the message that creates the conversation, because a
     *  conversation is created on a model somebody can name; the effort does not, because
     *  a model that takes none is a real answer and an untouched control has not given one. */
    startsOnModel?: string | null;
    startsOnReasoningEffort?: string | null;
    heldPromptRows?: readonly HeldPromptRow[];
    supportsSteer?: boolean;
    fateNote?: string | null;
    errorNote?: string | null;
    /** Why the words in the field were not delivered: one system line under the box. */
    undeliveredReason?: string | null;
    placeholder?: string;
    disabled?: boolean;
    sendAvailable?: boolean;
    /** False when an empty-state form owns the same start values on this screen. */
    showRunPicker?: boolean;
    /** The messages waiting for the agent, drawn as a tray on the box's top edge. */
    queue?: Snippet;
    onSend: (
      content: SentMessagePiece[],
      mode: PromptDeliveryMode,
      picked: RunValues,
      context?: ComposerSendContext
    ) => Promise<ConversationSendOutcome>;
    onStop?: () => void;
    onAnswer?: (optionId: string) => void;
    onSubmitUserInput?: (answers: UserInputAnswers) => Promise<boolean> | boolean | void;
    onCancelTurn?: () => void;
    onDiscardHeldPrompt?: (heldPromptId: string) => Promise<unknown> | void;
    onPromoteHeldPrompt?: (
      heldPromptId: string,
      mode: "send_now" | "steer"
    ) => Promise<void> | void;
    onStopDrawingHeldPrompt?: (senderMessageId: string) => Promise<void> | void;
    onSendHeldPromptAgain?: (senderMessageId: string) => Promise<void> | void;
    /** The person put the cursor in the field: focused it, or pressed it or the box around
     *  it. Focus the composer hands back after one of its own controls is not this. */
    onFieldChosen?: () => void;
  } = $props();

  // Restored before the first paint, so a rebuilt composer comes back with the words
  // in it rather than empty.
  let text = $state(untrack(() => readComposerDraft(draftKey)));
  let draftKeyOnScreen = untrack(() => draftKey);
  $effect(() => {
    const key = draftKey;
    if (key === untrack(() => draftKeyOnScreen)) return;
    draftKeyOnScreen = key;
    text = readComposerDraft(key);
    // A send still on its way, and the mark of one that ended, belong to the conversation
    // they were written in.
    sentText = null;
    clearTimeout(sendResultTimer);
    sendResult = undefined;
  });
  $effect(() => { writeComposerDraft(draftKey, text); });
  let deliveryMode = $state<PromptDeliveryMode>("steer");
  let runSelection = $state<ComposerRunSelection>({
    pickedBackend: null,
    pickedModel: null,
    pickedReasoningEffort: null
  });
  let providerSelections: Partial<Record<ConversationBackendKey, ComposerRunSelection>> = {};
  let runSelectionDraftKey = untrack(() => draftKey);
  $effect(() => {
    const key = draftKey;
    if (key === untrack(() => runSelectionDraftKey)) return;
    runSelectionDraftKey = key;
    providerSelections = {};
    runSelection = {pickedBackend: null, pickedModel: null, pickedReasoningEffort: null};
  });
  let inputElement = $state<HTMLTextAreaElement | null>(null);
  // Counted rather than flagged: a message waiting for its video leaves the box free (its
  // own line in the queue tray shows it), so a second message can be on its way.
  let sendsInFlight = $state(0);
  /** The words on their way, shown greyed in a box that cannot be typed into until the send
   *  answers. A key pressed then can neither change nor hold the send. Null when no send holds the box. */
  let sentText = $state<string | null>(null);
  let sentAttachmentNames = $state<string[]>([]);
  /** How the last send that held the box ended, on the send round for a moment: a tick when
   *  home accepted it, a cross when it was refused, a question mark when it may not have
   *  arrived. It goes after SEND_RESULT_SHOWN_MS, or as soon as the words change. */
  const SEND_RESULT_SHOWN_MS = 2000;
  let sendResult = $state<"sent" | "failed" | "unsure">();
  let sendResultTimer: ReturnType<typeof setTimeout> | undefined;
  function showSendResult(outcome: ConversationSendOutcome): void {
    clearTimeout(sendResultTimer);
    sendResult = outcome === "accepted" ? "sent" : outcome === "refused" ? "failed" : "unsure";
    sendResultTimer = setTimeout(() => { sendResult = undefined; }, SEND_RESULT_SHOWN_MS);
  }
  /** Where the cursor is in the box, read back from it after anything that can have moved
   *  it. Which command is being written is a question about where the cursor is, and the
   *  text alone cannot answer it. */
  let cursorAt = $state(0);
  /** Whether the box has the cursor at all. Where it is is only a question while it is in
   *  here, so a person who has gone to read the thread is not writing a command and the
   *  menu is not floating over what they went to read. */
  let theCursorIsInTheBox = $state(false);
  /** Escape, on a catalog token still being written. Forgotten after the cursor leaves. */
  let menuWasDismissed = $state(false);
  let activeCatalogEntryIndex = $state(0);
  let pendingImages = $state<PendingConversationImage[]>([]);
  let pendingFiles = $state<PendingConversationFile[]>([]);
  let pendingVideos = $state.raw<PendingVideo[]>(untrack(() => recallDraftVideo(draftKey)));
  let localSends: PendingComposerSend[] = [];
  let restoredSendContext: ComposerSendContext | null = null;
  let nextVideoId = untrack(() => Math.max(1, ...pendingVideos.map((attachment) => attachment.id + 1)));
  let localStorageKey = untrack(() => draftKey);
  const transfers = new AttachmentTransfers(videoUploadAdapter, videoChanged);
  const makeSendQueue = () => new LocalComposerSends(async (entry, content) => {
    if (destroyed) return false;
    // A refusal stays in the queue as failed, with its own way back to the box.
    return await onSend(content, entry.mode, entry.attempt.carriedRunValues, {
      ...entry.context,
      sentAtUnixMilliseconds: entry.sentAtUnixMilliseconds ?? entry.context.sentAtUnixMilliseconds,
      attachmentNames: (entry.attempt.draftBeforeSend.pendingVideos ?? []).map(video => video.fileName)
    }) !== "refused";
  }, videoChanged);
  let sendQueue = makeSendQueue();
  function rememberCurrentUploadDraft(): void {
    const key = userInput && activeQuestionId ? userInputUploadDraftKey(localStorageKey, conversationId ?? uploadDestination?.expected_conversation_id ?? "", userInput.requestId, activeQuestionId) : localStorageKey;
    rememberDraftVideo(key, pendingVideos);
  }
  function videoChanged(): void {
    if (destroyed) return;
    const previousEntries = localSends;
    resumeLocalSendsAfterUpdate(sendQueue.entries);
    pendingVideos = [...pendingVideos];
    localSends = [...sendQueue.entries];
    rememberCurrentUploadDraft();
    rememberLocalSends(localStorageKey, localSends);
    releaseRemovedLocalSends(previousEntries, localSends);
    onPendingSends?.(localSends);
    void sendQueue.pump();
  }
  async function restoreLocalState(): Promise<void> {
    const restoringKey = localStorageKey;
    const restoringQueue = sendQueue;
    if (userInput === null) pendingVideos = recallDraftVideo(localStorageKey);
    nextVideoId = Math.max(1, ...pendingVideos.map(video => video.id + 1));
    attachmentOrder = [...attachmentOrder.filter(item => item.kind !== "video"), ...pendingVideos.map(video => ({kind: "video" as const, id: video.id}))];
    sendQueue.entries = recallLocalSends(localStorageKey);
    for (const entry of sendQueue.entries) reserveLocalSend(entry);
    transfers.restore([...pendingVideos, ...sendQueue.entries.flatMap(entry => entry.attempt.draftBeforeSend.pendingVideos ?? [])]);
    videoChanged();
    for (const entry of [...sendQueue.entries]) {
      if (entry.phase !== "dispatching") continue;
      try {
        const alreadyDispatched = await reconcileLocalSend(entry.context.messageId);
        if (destroyed || restoringKey !== localStorageKey || restoringQueue !== sendQueue) return;
        if (alreadyDispatched) {
          sendQueue.entries = sendQueue.entries.filter(candidate => candidate !== entry);
        } else { entry.phase = "interrupted"; entry.needsReconciliation = false; }
      } catch {
        entry.phase = "interrupted"; entry.needsReconciliation = true;
        entry.error = "The earlier send could not be checked. Check the conversation before sending it again.";
      }
    }
    if (destroyed || restoringKey !== localStorageKey || restoringQueue !== sendQueue) return;
    for (const video of [...pendingVideos, ...sendQueue.entries.flatMap(entry => entry.attempt.draftBeforeSend.pendingVideos ?? [])])
      if (video.uploadId && video.phase === "validating") void transfers.validate(video);
    videoChanged();
  }

  let attachmentOrder = $state<ComposerAttachmentReference[]>([]);
  let attachments = $derived(orderedComposerAttachments(attachmentOrder, pendingImages, pendingFiles, pendingVideos));
  $effect(() => {
    const key = draftKey;
    if (key === untrack(() => localStorageKey)) return;
    untrack(() => {
      rememberLocalSends(localStorageKey, sendQueue.entries);
      rememberDraftVideo(localStorageKey, pendingVideos);
      transfers.dispose(); sendQueue.dispose();
      releasePendingImages(pendingImages);
      pendingImages = []; pendingFiles = []; pendingVideos = []; attachmentOrder = [];
      restoredSendContext = null;
      localStorageKey = key; sendQueue = makeSendQueue();
      void restoreLocalState();
    });
  });
  let nextImageId = 1;
  let nextFileId = 1;
  let intakeError = $state<string | null>(null);
  let intakeTail: Promise<void> = Promise.resolve();
  let attachmentIntakesInFlight = $state(0);
  /** Changes only when the person composes something new. A refusal may restore its
   *  snapshot only while this is still the revision that was sent. */
  let compositionRevision = 0;
  let destroyed = false;

  // --- speaking instead of typing ----------------------------------------------------------
  let voiceSupported = $state(false);
  let voiceState = $state<VoiceCaptureState>({ phase: "idle" });
  let voice: VoiceCapture | null = null;

  let takenOver = $derived(ask !== null || userInput !== null);
  /** The asks that bring their own actions, so the box draws none of its own under them. */
  // Every ask draws its own answers in its shell's footer, so the box's own foot gives way to it.
  let panelTakesTheBox = $derived(userInput !== null || ask !== null);
  // v6: no waiting line above an ask: the ask card's own label is the one waiting label.
  /** The question on screen, when it takes an own answer: the composer is then the one place
   *  to write it, right under the question, and its send answers. */
  let questionPanel = $state<{ answerWith: (words: string, attached?: UserInputAttachment[]) => boolean; commit: () => void } | null>(null);
  /** v10 (4): asks have no confirm pill: each option row is the action. The free-text well
   *  keeps its own round send. Only a question that takes several answers waits for that
   *  send to go on once something is chosen (questionCommitReady). */
  let questionCommitReady = $state(false);
  let questionTakesOwnAnswer = $state(false);
  let activeQuestionId = $state<string | null>(null);
  $effect(() => { userInput?.requestId; activeQuestionId; pendingVideos; untrack(() => { if (userInput && activeQuestionId) rememberCurrentUploadDraft(); }); });
  let questionAttachments = $derived(pendingAnswerAttachments(pendingImages, pendingFiles, pendingVideos));
  let questionUploadBusy = $derived(userInput !== null && pendingVideos.some((attachment) => attachment.phase !== "ready"));
  let questionForbidsAttachments = $derived(userInput !== null && !questionTakesOwnAnswer);

  function clearQuestionDraft(requestId: string, questionIds: string[]): void {
    if (userInput !== null && userInput.requestId !== requestId) return;
    releasePendingImages(pendingImages);
    for (const attachment of pendingVideos) releaseLocalPreview(attachment);
    pendingImages = []; pendingFiles = []; pendingVideos = []; attachmentOrder = [];
    rememberDraftVideo(localStorageKey, []);
    for (const questionId of questionIds) rememberDraftVideo(userInputUploadDraftKey(localStorageKey, conversationId ?? uploadDestination?.expected_conversation_id ?? "", requestId, questionId), []);
    text = ""; cursorAt = 0;
    recordDraftChange();
  }

  function restoreQuestionDraft(questionId: string, words: string, attached: UserInputAttachment[], preservePendingUploads = false): void {
    activeQuestionId = questionId;
    releasePendingImages(pendingImages);
    const images = restoredPendingImages(attached, nextImageId);
    const files = restoredPendingFiles(attached, nextFileId);
    nextImageId = images.nextId; nextFileId = files.nextId;
    pendingImages = images.images; pendingFiles = files.files;
    if (!preservePendingUploads) for (const attachment of pendingVideos) releaseLocalPreview(attachment);
    const destination = uploadDestination ?? { kind: "conversation" as const, id: conversationId ?? "", expected_conversation_id: conversationId };
    const interrupted = preservePendingUploads && userInput ? recallDraftVideo(userInputUploadDraftKey(localStorageKey, conversationId ?? uploadDestination?.expected_conversation_id ?? "", userInput.requestId, questionId)).filter((attachment) => attachment.destination.kind === destination.kind && attachment.destination.id === destination.id && attachment.destination.expected_conversation_id === destination.expected_conversation_id) : [];
    pendingVideos = restoredPendingUploads(attached, destination, interrupted);
    nextVideoId = Math.max(1, ...pendingVideos.map((attachment) => attachment.id + 1));
    attachmentOrder = [...pendingImages.map((image) => ({ kind: "image" as const, id: image.id })), ...pendingFiles.map((file) => ({ kind: "file" as const, id: file.id })), ...pendingVideos.map((attachment) => ({ kind: "video" as const, id: attachment.id }))];
    for (const attachment of pendingVideos) if (attachment.phase === "validating") void transfers.validate(attachment);
    videoChanged();
    text = words; cursorAt = words.length;
    recordDraftChange();
  }
  /** A free-text question uses this draft, including files, as its answer. Other asks keep
   *  their own actions. */
  let askWaiting = $derived<"answers" | "holds" | null>(
    !panelTakesTheBox
      ? null
      : userInput !== null && questionTakesOwnAnswer
        ? "answers"
        : "holds"
  );
  // The composer stays usable under a waiting ask (owner): the ask is answered in its own
  // shell, and a message still goes as the delivery chip says.
  let inputDisabled = $derived(disabled || attachmentIntakesInFlight > 0 || sentText !== null);
  /** Browser recording capability controls availability. The question panel and
   *  permission ask always outrank voice. */
  let voiceAvailable = $derived(voiceCaptureAvailable(voiceSupported, true));
  const drivers = createQuery(() => queries.drivers());
  let runControlsInput = $derived<ComposerRunControlsInput>({
    selection: runSelection,
    readError,
    backendKey,
    conversationExists,
    running,
    current,
    models,
    backends,
    drivers: drivers.data?.drivers,
    effortOptions,
    startsOnModel,
    startsOnReasoningEffort,
    inputDisabled: inputDisabled || questionUploadBusy,
    hasSendableContent: sendAvailable && (text.trim() !== "" || pendingImages.length > 0 || pendingFiles.length > 0 || pendingVideos.length > 0),
    sendsInFlight,
    deliveryMode,
    supportsSteer,
    askWaiting
  });
  let runControlsView = $derived(resolveComposerRunControls(runControlsInput));
  let shownPlaceholder = $derived(composerPlaceholderFor({ askWaiting, mode: runControlsView.deliveryMode, running, base: placeholder }));
  $effect(() => {
    const selection = runSelection;
    if (onPreviewRunSelection) untrack(() => onPreviewRunSelection?.(selection));
  });
  // --- the catalog token being written ----------------------------------------------------
  let catalogTokenUnderway = $derived(catalogTokenAtMessageStart(text, cursorAt));
  let typedCatalogText = $derived(catalogTokenUnderway?.typedSoFar ?? null);
  let catalogMenuIsOpen = $derived(
    !inputDisabled
    && theCursorIsInTheBox
    && typedCatalogText !== null
    && !menuWasDismissed
  );
  let eligibleCatalogEntries = $derived(
    catalogEntriesForTrigger(composerCatalog, catalogTokenUnderway?.trigger ?? null)
  );
  let matchingCatalogEntries = $derived(
    catalogEntriesMatching(
      eligibleCatalogEntries,
      typedCatalogText ?? "",
      catalogTokenUnderway?.trigger ?? null
    )
  );

  // A dismissal belongs to the active token. Leaving the token clears it.
  $effect(() => {
    if (typedCatalogText === null) menuWasDismissed = false;
  });

  /* The menu mounts and reflows under a pointer that nobody moved, and the browser
   * reports the pointer's resting place each time. That is geometry, not a person
   * choosing a row. The composer stays mounted while the menu comes and goes, so the
   * pointer's last place is remembered here and survives every opening. */
  let pointerSpot: { x: number; y: number } | null = null;
  let pointerReallyMoved = false;

  $effect(() => {
    function trackPointer(event: MouseEvent): void {
      pointerReallyMoved =
        pointerSpot !== null && (event.clientX !== pointerSpot.x || event.clientY !== pointerSpot.y);
      pointerSpot = { x: event.clientX, y: event.clientY };
    }
    document.addEventListener("mousemove", trackPointer, { capture: true, passive: true });
    return () => document.removeEventListener("mousemove", trackPointer, true);
  });

  // A different list is a different highlight, and it starts at the top.
  $effect(() => {
    matchingCatalogEntries;
    activeCatalogEntryIndex = 0;
  });



  // Catalog changes may make a pending pick meaningless. That is reconciliation, not
  // something the person composed, so applying it never advances the draft revision.
  $effect(() => {
    const normalized = runControlsView.normalizedSelection;
    if (sameRunSelection(runSelection, normalized)) return;
    runSelection = normalized;
  });

  function sameRunSelection(
    one: ComposerRunSelection,
    other: ComposerRunSelection
  ): boolean {
    return (
      one.pickedBackend === other.pickedBackend
      && one.pickedModel === other.pickedModel
      && one.pickedReasoningEffort === other.pickedReasoningEffort
      && one.effortIsSet === other.effortIsSet
    );
  }

  /** Record one change the person made to the draft.
   *
   * Every composable value comes through here exactly once. Applying a send or a refusal
   * does not: both sides of that transaction preserve the revision they were given.
   */
  function recordDraftChange(): void {
    compositionRevision += 1;
  }

  function currentComposerDraft(): ComposerDraft {
    return {
      text,
      pendingImages,
      pendingFiles,
      pendingVideos,
      attachmentOrder,
      pickedModel: runSelection.pickedModel,
      pickedReasoningEffort: runSelection.pickedReasoningEffort,
      pickedBackend: runSelection.pickedBackend,
      effortIsSet: runSelection.effortIsSet,
      compositionRevision
    };
  }

  function applyComposerDraft(draft: ComposerDraft): void {
    text = draft.text;
    attachmentOrder = [...(draft.attachmentOrder ?? [])];
    pendingImages = [...draft.pendingImages];
    pendingFiles = [...draft.pendingFiles];
    pendingVideos = [...(draft.pendingVideos ?? [])];
    rememberDraftVideo(localStorageKey, pendingVideos);
    runSelection = {
      ...runSelection,
      pickedModel: draft.pickedModel,
      pickedBackend: draft.pickedBackend ?? null,
      pickedReasoningEffort: draft.pickedReasoningEffort,
      effortIsSet: draft.effortIsSet
    };
    compositionRevision = draft.compositionRevision;
  }

  function applyRunSelectionIntent(intent: ComposerRunSelectionIntent): void {
    let next = applyComposerRunSelectionIntent(runControlsInput, intent);
    if (intent.intent === "choose_backend" && !conversationExists) {
      const previousBackend = runSelection.pickedBackend ?? backendKey;
      if (previousBackend) providerSelections[previousBackend] = { ...runSelection };
      next = providerSelections[intent.backendKey] ?? next;
      next = {...next, pickedBackend: intent.backendKey};
    }
    const changed = !sameRunSelection(runSelection, next);
    if (changed) {
      runSelection = next;
      recordDraftChange();
    }
    if (
      intent.intent === "choose_model"
      || intent.intent === "choose_reasoning_effort"
    ) {
      returnFocusToTheField();
    }
  }

  async function send(): Promise<void> {
    await intakeTail;
    if (questionUploadBusy) return;
    if (userInput !== null && questionPanel !== null) {
      if (questionTakesOwnAnswer && (text.trim() || questionAttachments.length)) {
        questionPanel.answerWith(text, questionAttachments);
        return;
      }
      if (questionCommitReady) { questionPanel.commit(); return; }
      // A pending question keeps this send on the answer path.
      return;
    }
    if (!sendAvailable) return;
    const trimmed = text.trim();
    if ((!trimmed && pendingImages.length === 0 && pendingFiles.length === 0 && pendingVideos.length === 0) || inputDisabled) return;
    const capturedRetryContext = restoredSendContext;
    const capturedMode = runControlsView.deliveryMode;
    const attempt = beginComposerSend(currentComposerDraft(), runControlsView.carriedRunValues);
    let pending: PendingComposerSend | null = null;
    if ((attempt.draftBeforeSend.pendingVideos?.length ?? 0) > 0 || sendQueue.entries.length > 0) {
      const sentAtUnixMilliseconds = Date.now();
      const messageId = capturedRetryContext?.messageId ?? mintOutgoingMessage({
        content: [...attempt.content], mode: capturedMode, senderLabel: "owner", sentAtUnixMilliseconds
      }).messageId;
      pending = {
        context: capturedRetryContext ?? {
          messageId,
          queueWhilePending: capturedMode === "queue" && running,
          expectedConversationId: conversationId,
          destination: uploadDestination ? {...uploadDestination} : undefined
        },
        attempt,
        mode: capturedMode,
        phase: "waiting",
        sentAtUnixMilliseconds
      };
      if (!reserveLocalSend(pending)) return;
      rememberSentAttachments(pending.context.messageId, attempt.draftBeforeSend.pendingVideos ?? []);
    }
    const wordsOnTheWay = text;
    const attachmentNamesOnTheWay = [...pendingImages, ...pendingFiles].map(file => file.fileName);
    restoredSendContext = null;
    applyComposerDraft(attempt.draftAfterSend);
    cursorAt = 0;
    releasePendingImages(attempt.draftBeforeSend.pendingImages);
    intakeError = null;
    onMessageComposed?.();
    void tick().then(() => {
      if (!destroyed && !inputDisabled) returnFocusToTheField();
    });
    if (pending) {
      sendQueue.enqueue(pending);
      return;
    }
    sentText = wordsOnTheWay;
    sendResult = undefined;
    sentAttachmentNames = attachmentNamesOnTheWay;
    // The field is about to be swapped for the greyed copy, which takes no focus.
    theCursorIsInTheBox = false;
    const sentFromKey = draftKey;
    sendsInFlight += 1;
    let outcome: ConversationSendOutcome = "refused";
    try {
      outcome = await onSend(
        [...attempt.content],
        capturedMode,
        attempt.carriedRunValues,
        capturedRetryContext ?? undefined
      );
    } finally {
      sendsInFlight -= 1;
      await unlockAfterSend(attempt, outcome, sentFromKey);
    }
  }

  /** The send answered: the box opens again. Accepted, it stays empty for the next message.
   *  Refused or uncertain, the words that went come back to it as they were, or to the
   *  stored draft of the conversation they were written in, if the box has moved on. */
  async function unlockAfterSend(attempt: ComposerSendAttempt, outcome: ConversationSendOutcome, sentFromKey: string): Promise<void> {
    sentText = null;
    if (!destroyed && draftKey === sentFromKey) showSendResult(outcome);
    const words = attempt.draftBeforeSend.text;
    if (outcome !== "accepted" && (destroyed || draftKey !== sentFromKey)) {
      const stored = readComposerDraft(sentFromKey);
      writeComposerDraft(sentFromKey, stored.trim() === "" ? words : `${words}\n\n${stored}`);
      return;
    }
    if (destroyed) return;
    if (outcome !== "accepted") {
      // Words that came in behind the greyed box (a queued message taken back) stay after them.
      if (!await restoreRefusedAttempt(attempt) && words.trim() !== "") {
        text = text.trim() === "" ? words : `${words}\n\n${text}`;
        recordDraftChange();
      }
      return;
    }
    await tick();
    const active = document.activeElement;
    if (!destroyed && !inputDisabled && (active === null || active === document.body)) returnFocusToTheField();
  }

  const runControlIntents: ComposerRunControlIntents = {
    chooseBackend: (backendKey) => {
      applyRunSelectionIntent({ intent: "choose_backend", backendKey });
    },
    chooseModel: (model, reasoningEffort) =>
      applyRunSelectionIntent({ intent: "choose_model", model, reasoningEffort }),
    chooseReasoningEffort: (reasoningEffort) => applyRunSelectionIntent({
      intent: "choose_reasoning_effort",
      reasoningEffort
    }),
    chooseDeliveryMode: (mode) => { deliveryMode = mode; },
    send: () => void send(),
    stop: () => onStop?.()
  };

  /** The message got nowhere, so the person is put back where they were.
   *
   * Everything that was about to go comes back together — the content and the change it
   * was carrying — because that is the state they were in when they pressed Enter.
   */
  async function restoreRefusedAttempt(attempt: ComposerSendAttempt): Promise<boolean> {
    const restoration = restoreRefusedComposerSend(
      currentComposerDraft(),
      attempt,
      nextImageId,
      nextFileId,
      attachmentIntakesInFlight
    );
    if (!restoration.restored) return false;
    applyComposerDraft(restoration.draft);
    nextImageId = restoration.nextImageId;
    nextFileId = restoration.nextFileId;
    const restoredText = restoration.draft.text;
    const restoredRevision = restoration.draft.compositionRevision;
    await tick();
    const input = inputElement;
    if (
      input === null
      || text !== restoredText
      || compositionRevision !== restoredRevision
    ) return true;
    returnFocusToTheField();
    input.setSelectionRange(input.value.length, input.value.length);
    cursorAt = input.value.length;
    return true;
  }

  function intakeFiles(
    files: Iterable<File> | ArrayLike<File> | null | undefined
  ): Promise<void> {
    if (disabled) return Promise.resolve();
    intakeError = null;
    const destination = uploadDestination ?? (conversationId ? { kind: "conversation" as const, id: conversationId, expected_conversation_id: conversationId } : null);
    if (!destination) { intakeError = "File upload is unavailable until this conversation has a destination."; return Promise.resolve(); }
    for (const file of Array.from(files ?? [])) {
      try {
        for (const previous of pendingVideos.filter((entry) => entry.fileName === file.name && (entry.phase === "interrupted" || (entry.phase === "failed" && !entry.file)))) removeVideo(previous);
        const attachment = transfers.create(file, nextVideoId++, destination);
        pendingVideos = [...pendingVideos, attachment];
        attachmentOrder = [...attachmentOrder, { kind: "video", id: attachment.id }];
        recordDraftChange();
        void transfers.start(attachment);
        void transfers.measure(attachment);
      } catch (error) { intakeError = error instanceof Error ? error.message : "The file could not be attached."; }
    }
    return Promise.resolve();
  }

  function removeVideo(video: PendingVideo): void {
    transfers.remove(video);
    pendingVideos = pendingVideos.filter(item => item !== video);
    attachmentOrder = attachmentOrder.filter(item => item.kind !== "video" || item.id !== video.id);
    recordDraftChange(); videoChanged();
  }
  function reserveLocalSend(entry: PendingComposerSend): boolean {
    const message = {...mintOutgoingMessage({content: [...entry.attempt.content], senderLabel: "owner", mode: entry.mode}), messageId: entry.context.messageId};
    if (!reserveOutgoingMessageImages(message)) { intakeError = "Wait for an outstanding image message to reach the conversation."; return false; }
    if (!reserveOutgoingMessageFiles(message)) { releaseOutgoingMessageImages(message.messageId); intakeError = "Wait for an outstanding file message to reach the conversation."; return false; }
    return true;
  }
  async function pendingSendForAction(messageId: string): Promise<PendingComposerSend | null> {
    const queue = sendQueue;
    const entry = queue.entries.find(candidate => candidate.context.messageId === messageId);
    if (!entry || entry.phase === "dispatching") return null;
    if (!entry.needsReconciliation) return entry;
    try {
      const alreadyDispatched = await reconcileLocalSend(messageId);
      if (destroyed || sendQueue !== queue || !queue.entries.includes(entry)) return null;
      if (alreadyDispatched) { queue.remove(messageId); return null; }
      entry.needsReconciliation = false;
      return entry;
    } catch {
      if (!destroyed && sendQueue === queue) {
        entry.error = "Panels could not check the earlier send. Try again when the connection returns.";
        videoChanged();
      }
      return null;
    }
  }

  export async function retryPendingSend(messageId: string): Promise<boolean> {
    const queue = sendQueue;
    const entry = await pendingSendForAction(messageId);
    if (!entry || destroyed || sendQueue !== queue || !queue.entries.includes(entry) || entry.phase === "dispatching") return false;
    const videos = entry.attempt.draftBeforeSend.pendingVideos ?? [];
    if (entry.needsReattachment || videos.some(video => (video.phase === "failed" || video.phase === "interrupted") && !video.file))
      return restorePendingSend(entry);

    const restoringTokens = entry.phase === "interrupted";
    entry.phase = "waiting";
    entry.error = undefined;
    for (const video of videos) {
      if ((video.phase === "failed" || video.phase === "interrupted") && video.file) void transfers.start(video);
      else if (restoringTokens && video.uploadId && video.phase === "ready") {
        video.phase = "validating";
        void transfers.validate(video);
      }
    }
    videoChanged();
    return true;
  }

  export async function editPendingSend(messageId: string): Promise<boolean> {
    const queue = sendQueue;
    const entry = await pendingSendForAction(messageId);
    if (!entry || destroyed || sendQueue !== queue || !queue.entries.includes(entry) || entry.phase === "dispatching") return false;
    return restorePendingSend(entry);
  }

  function restorePendingSend(entry: PendingComposerSend): boolean {
    const empty = text === "" && !attachments.length && voiceState.phase === "idle";
    if (!empty || inputDisabled || takenOver) {
      entry.error = "Your newer draft is kept. Finish it before editing this message.";
      videoChanged();
      return false;
    }
    const restored = restoreRefusedComposerSend(entry.attempt.draftAfterSend, entry.attempt, nextImageId, nextFileId, attachmentIntakesInFlight);
    if (!restored.restored) return false;
    entry.phase = "interrupted";
    for (const video of restored.draft.pendingVideos ?? []) {
      if (video.uploadId && video.phase === "ready") {
        video.phase = "validating";
        void transfers.validate(video);
      }
    }
    // Edit starts a new send and keeps the original destination for the retained upload tokens.
    const { messageId } = mintOutgoingMessage({
      content: [...entry.attempt.content], senderLabel: "owner", mode: entry.mode
    });
    const { expectedConversationId, destination } = entry.context;
    restoredSendContext = {messageId, expectedConversationId, destination};
    deliveryMode = entry.mode;
    applyComposerDraft(restored.draft);
    nextImageId = restored.nextImageId;
    nextFileId = restored.nextFileId;
    nextVideoId = Math.max(nextVideoId, ...(restored.draft.pendingVideos ?? []).map(video => video.id + 1));
    if (entry.needsReattachment || restored.draft.pendingVideos?.some(video => !video.file && (video.phase === "interrupted" || video.phase === "failed")))
      intakeError = "Select the missing attachments again before sending.";
    sendQueue.remove(entry.context.messageId);
    void tick().then(() => returnFocusToTheField());
    return true;
  }
  function videoProgress(video: PendingVideo): string {
    return video.phase === "uploading" ? `Uploading ${Math.floor(video.receivedBytes / Math.max(1, video.byteCount) * 100)}%`
      : video.phase === "validating" ? "Checking file…" : video.phase === "ready" ? attachmentByteLabel(video.byteCount)
      : video.error || "Select the file again.";
  }

  function removeImage(image: PendingConversationImage): void {
    recordDraftChange();
    pendingImages = pendingImages.filter((candidate) => candidate.id !== image.id);
    attachmentOrder = attachmentOrder.filter((reference) => reference.kind !== "image" || reference.id !== image.id);
    releasePendingImages([image]);
  }

  function removeFile(file: PendingConversationFile): void {
    recordDraftChange();
    pendingFiles = pendingFiles.filter((candidate) => candidate.id !== file.id);
    attachmentOrder = attachmentOrder.filter((reference) => reference.kind !== "file" || reference.id !== file.id);
  }

  function onKeydown(event: KeyboardEvent): void {
    if (catalogMenuIsOpen) {
      if (event.key === "Escape") {
        event.preventDefault();
        menuWasDismissed = true;
        return;
      }
      // Only when there is something to move between or take. A menu that is open saying
      // there is nothing to offer is a sentence, not a list, and the keys stay the box's.
      if (matchingCatalogEntries.length > 0) {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          const step = event.key === "ArrowDown" ? 1 : matchingCatalogEntries.length - 1;
          activeCatalogEntryIndex =
            (activeCatalogEntryIndex + step) % matchingCatalogEntries.length;
          return;
        }
        const highlighted = matchingCatalogEntries[activeCatalogEntryIndex];
        if ((event.key === "Enter" || event.key === "Tab") && highlighted !== undefined) {
          event.preventDefault();
          void takeTheCatalogEntry(highlighted);
          return;
        }
      }
    }
  }

  /** Where the cursor is now, after the person typed or clicked.
   *
   * Read from the box rather than worked out, because every key that moves a cursor moves
   * it in its own way.
   */
  function readWhereTheCursorIs(): void {
    const input = inputElement;
    if (input === null) return;
    theCursorIsInTheBox = true;
    cursorAt = input.selectionStart ?? 0;
  }

  function textChanged(): void {
    recordDraftChange();
    sendResult = undefined;
    readWhereTheCursorIs();
  }

  /** Replace the active token with the entry's exact insertion text. */
  async function takeTheCatalogEntry(entry: ComposerCatalogEntry): Promise<void> {
    const underway = catalogTokenUnderway;
    if (underway === null) return;
    const written = entry.insertion_text;
    recordDraftChange();
    const rest = text.slice(underway.end);
    const preservedRest = written.endsWith(" ") && rest.startsWith(" ") ? rest.slice(1) : rest;
    text = text.slice(0, underway.start) + written + preservedRest;
    menuWasDismissed = true;
    const cursorGoes = underway.start + written.length;
    await tick();
    const input = inputElement;
    if (input === null) return;
    returnFocusToTheField();
    input.setSelectionRange(cursorGoes, cursorGoes);
    theCursorIsInTheBox = true;
    cursorAt = cursorGoes;
  }

  /** Start writing a command at the front of this message.
   *
   * A command is written by starting the message with a slash, so this puts one there and
   * hands the box straight back with the cursor just after it — which is where the name
   * goes, and is exactly where a person who typed the slash themselves would be. So the
   * menu opens by the one rule that opens it, and what command, and everything after it,
   * is still theirs to type.
   */
  async function startWritingACommand(): Promise<void> {
    recordDraftChange();
    if (!text.startsWith("/")) text = `/${text}`;
    menuWasDismissed = false;
    await tick();
    const input = inputElement;
    if (input === null) return;
    returnFocusToTheField();
    input.setSelectionRange(1, 1);
    theCursorIsInTheBox = true;
    cursorAt = 1;
  }

  /** A transcription landed. The words join the draft the way typing them would have, and
   *  the composer settles with the cursor at the end. An empty transcript is a no-op. */
  async function landTranscript(transcript: string): Promise<void> {
    if (transcript === "") return;
    recordDraftChange();
    const settled = text.trim();
    text = settled === "" ? transcript : `${settled}\n\n${transcript}`;
    await tick();
    const input = inputElement;
    if (input === null) return;
    returnFocusToTheField();
    input.setSelectionRange(input.value.length, input.value.length);
    cursorAt = input.value.length;
  }

  /** Whether focus now arriving in the field is the composer handing it back. */
  let returningFocus = false;
  function returnFocusToTheField(): void {
    returningFocus = true;
    try { inputElement?.focus(); } finally { returningFocus = false; }
  }
  // Answering an ask or a question removes the buttons that held focus, and the page keeps
  // none. Give it to the box, but never take it from something the person chose.
  let wasTakenOver = false;
  $effect(() => {
    const answered = wasTakenOver && !takenOver;
    wasTakenOver = takenOver;
    if (!answered) return;
    void tick().then(() => {
      const active = document.activeElement;
      if (!destroyed && !inputDisabled && (active === null || active === document.body)) returnFocusToTheField();
    });
  });
  export function takeBackUnsentMessage(content: readonly SentMessagePiece[]): boolean {
    if (sentText !== null || text !== "" || attachmentIntakesInFlight > 0 || attachments.length > 0 || voiceState.phase !== "idle") return false;
    if (content.some(piece => piece.piece === "video_upload" || piece.piece === "attachment_upload")) return false;
    const images = restoredPendingImages(content, nextImageId);
    const files = restoredPendingFiles(content, nextFileId);
    let imageIndex = 0;
    let fileIndex = 0;
    const order: ComposerAttachmentReference[] = [];
    for (const piece of content) {
      if (piece.piece === "image") order.push({kind: "image", id: images.images[imageIndex++]!.id});
      if (piece.piece === "file") order.push({kind: "file", id: files.files[fileIndex++]!.id});
    }
    pendingImages = images.images;
    pendingFiles = files.files;
    nextImageId = images.nextId;
    nextFileId = files.nextId;
    attachmentOrder = order;
    takeBackQueuedWords(content.flatMap(piece => piece.piece === "text" ? [piece.text] : []).join("\n\n"));
    return true;
  }

  /** v11 (4): a queued message taken back to edit: its words come into the field, after
   *  anything already written there, and the cursor waits at their end. They were queued,
   *  so the composer sends them with Queue again unless the person picks another mode. */
  export function takeBackQueuedWords(words: string): void {
    deliveryMode = "queue";
    const settled = text.trimEnd();
    text = settled === "" ? words : `${settled}\n\n${words}`;
    recordDraftChange();
    void tick().then(() => {
      const input = inputElement;
      if (destroyed || input === null) return;
      returnFocusToTheField();
      input.setSelectionRange(input.value.length, input.value.length);
      cursorAt = input.value.length;
    });
  }
  function fieldFocused(): void {
    readWhereTheCursorIs();
    if (!returningFocus) onFieldChosen?.();
  }
  function fieldPressed(): void {
    readWhereTheCursorIs();
    onFieldChosen?.();
  }

  onMount(() => {
    const recoveredWrite = (): void => { void sendQueue.reconcileRestored(reconcileLocalSend); };
    window.addEventListener("panels:update-write-recovered", recoveredWrite);
    void restoreLocalState();
    voiceSupported = voiceCaptureSupported();
    voice = createVoiceCapture({
      onState: (state) => (voiceState = state),
      onTranscript: (transcript) => void landTranscript(transcript)
    });
    return () => {
      destroyed = true;
      window.removeEventListener("panels:update-write-recovered", recoveredWrite);
      transfers.dispose();
      sendQueue.dispose();
      onPendingSends?.([]);
      releasePendingImages(pendingImages);
      voice?.dispose();
      voice = null;
      clearTimeout(sendResultTimer);
    };
  });
</script>

<section
  class="c2-composer"
  data-conversation-composer
>
  <div class="chat-box-stack">
    {@render queue?.()}
    <Composer
      bind:text
      bind:input={inputElement}
      placeholder={shownPlaceholder}
      inputAttributes={{ "data-conversation-input": "" }}
      boxAttributes={{ "data-conversation-box": "", "aria-label": "Conversation composer" }}
      disabled={inputDisabled}
      {sentText}
      {sentAttachmentNames}
      {attachments}
      attachmentProgress={videoProgress}
      attachmentsDisabled={questionForbidsAttachments}
      addHidden={questionForbidsAttachments}
      onFiles={(chosen) => void intakeFiles(chosen)}
      onRemoveAttachment={(attachment) => attachment.kind === "image" ? removeImage(attachment.value) : attachment.kind === "video" ? removeVideo(attachment.value) : removeFile(attachment.value)}
      onRetryAttachment={(video) => void transfers.start(video)}
      voice={{
        state: voiceState,
        available: voiceAvailable,
        start: () => void voice?.startRecording(),
        cancel: () => voice?.cancel(),
        stop: () => voice?.stopRecording(),
        retry: () => voice?.retry()
      }}
      onCommand={() => void startWritingACommand()}
      onsubmit={() => void send()}
      onkeydown={onKeydown}
      onFieldInput={textChanged}
      onFieldKeyup={readWhereTheCursorIs}
      onFieldClick={fieldPressed}
      onFieldFocus={fieldFocused}
      onFieldBlur={() => { theCursorIsInTheBox = false; }}
      {onFieldChosen}
      asking={panelTakesTheBox}
      askKey={userInput?.requestId ?? ask?.askId ?? null}
      animateAsk={animateAskEntrance}
    >
      <!-- A waiting ask is the composer while it waits: the same frame takes the ask's title,
           body and answers. Questions and permission asks keep a reply line. -->
      {#snippet askPanel()}
        {#if userInput}
          <UserInputQuestionPanel
            bind:this={questionPanel}
            bind:acceptsOwnAnswer={questionTakesOwnAnswer}
            bind:activeQuestionId
            bind:commitReady={questionCommitReady}
            framed={false}
            ownAnswer={text}
            ownAttachments={questionAttachments}
            onQuestionDraftChange={restoreQuestionDraft}
            onOwnAnswerUsed={clearQuestionDraft}
            onWriteOwnAnswer={() => inputElement?.focus()}
            request={userInput}
            onStop={undefined}
            busy={inputDisabled || questionUploadBusy}
            uploadDestination={uploadDestination ?? { kind: "conversation", id: conversationId ?? "", expected_conversation_id: conversationId }}
            answerAvailable={userInputAvailable}
            note={userInputNote}
            onSubmit={(answers) => onSubmitUserInput?.(answers)}
          />
        {:else if takenOver && ask}
          <PermissionAskCard
            docked
            ask={ask}
            framed={false}
            answerAvailable={permissionAvailable}
            busy={disabled}
            note={askNote}
            onStop={undefined}
            onAnswer={(optionId) => onAnswer?.(optionId)}
          />
        {/if}
      {/snippet}
      {#snippet catalog()}
        {#if catalogMenuIsOpen}
          <ComposerCatalogMenu
            entries={matchingCatalogEntries}
            activeIndex={activeCatalogEntryIndex}
            anyEntriesAtAll={eligibleCatalogEntries.length > 0}
            onChoose={(entry) => void takeTheCatalogEntry(entry)}
            onHighlight={(index) => (activeCatalogEntryIndex = index)}
            pointerReallyMoved={() => pointerReallyMoved}
          />
        {/if}
      {/snippet}
      {#snippet submit(microphone: Snippet)}
        {#if showRunPicker}
          <ComposerRunControls
            view={runControlsView}
            onRetry={onRetryModelChoices}
            intents={runControlIntents}
            bind:snapshots={backends}
            beforeSubmit={microphone}
            asking={panelTakesTheBox}
            askCommitReady={userInput !== null && questionCommitReady && text.trim() === "" && attachments.length === 0}
            result={sendResult}
          />
        {:else}
          <span class="chat-submit">{@render microphone()}</span>
        {/if}
      {/snippet}
    </Composer>
  </div>

  {#if intakeError || errorNote}
    <div class="chat-receipt" role="alert" data-conversation-error>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8v5M12 16.5h.01M10.3 4.2 2.8 17.5A2 2 0 0 0 4.5 20.5h15a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0z" /></svg>
      <span>{intakeError ?? errorNote}</span>
    </div>
  {:else if undeliveredReason}
    <SystemLine mark="failure" role="alert" data-conversation-undelivered-note="">{messageNotDelivered(undeliveredReason)}</SystemLine>
  {:else if fateNote}
    <div class="c2-fate" data-conversation-fate>{fateNote}</div>
  {/if}
</section>

<style>
  /* --- the stack ----------------------------------------------------------------------------- */
  .c2-composer { display: grid; gap: var(--cv-s2); }

  .c2-fate {
    padding-inline: var(--cv-s2);
    color: var(--cv-t3);
    font-family: var(--cv-font);
    font-size: var(--cv-type-caption);
    line-height: var(--cv-leading-caption);
  }
</style>
