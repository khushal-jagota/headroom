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
  import { mintSentMessageId } from "../../lib/conversation/outgoing";
  import type { SentMessageLedger } from "../../lib/conversation/sentMessages/ledger.svelte";
  import type { SentMessage } from "../../lib/conversation/sentMessages/fate";
  import { SELECT_THE_FILE_AGAIN_NOTE } from "../../lib/conversation/sentMessages/ledger.svelte";
  import { AttachmentTransfers, pendingUploadsAsPieces, releaseLocalPreview, restoredPendingUploads } from "../../lib/conversation/videoUploads/uploads";
  import { rememberSentAttachments } from "../../lib/conversation/localSentMedia";
  import type { PendingVideo, UploadDestination, ComposerSendContext } from "../../lib/conversation/videoUploads/contracts";
  import { recallDraftVideo, rememberDraftVideo } from "../../lib/conversation/videoUploads/localSends";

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
  import type { ConversationSendOutcome, RunSelection, RunValues } from "../../lib/conversation/composer";
  import { askShape } from "../../lib/conversation/composer";
  import { answeredUploadIds, pendingAnswerAttachments, typedFirstAnswer, userInputUploadDraftKey } from "../../lib/conversation/userInput";
  import { catalogTokenAtMessageStart } from "../../lib/conversation/composerCatalog";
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
    sentMessages = null,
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
    current = { backendKey: null, model: null, reasoningEffort: null },
    readError = null,
    onRetryModelChoices,
    onPreviewRunSelection,
    models = [],
    backends = $bindable([]),
    effortOptions = [],
    composerCatalog = [],
    startsOnModel = null,
    startsOnReasoningEffort = null,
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
    /** The destination's sent-message ledger. A send with files, or one behind a send still
     *  in this tab, waits there and goes in order. */
    sentMessages?: SentMessageLedger | null;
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
    onPreviewRunSelection?: (selection: RunSelection | null) => void;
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
      runSelection: RunSelection | null,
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
    // A send still on its way belongs to the conversation it was written in.
    sentText = null;
  });
  $effect(() => { writeComposerDraft(draftKey, text); });
  let deliveryMode = $state<PromptDeliveryMode>("steer");
  let runSelection = $state<ComposerRunSelection>(null);
  let runSelectionDraftKey = untrack(() => draftKey);
  $effect(() => {
    const key = draftKey;
    if (key === untrack(() => runSelectionDraftKey)) return;
    runSelectionDraftKey = key;
    runSelection = null;
  });
  let inputElement = $state<HTMLTextAreaElement | null>(null);
  // Counted rather than flagged: a message waiting for its video leaves the box free (its
  // own line in the queue tray shows it), so a second message can be on its way.
  let sendsInFlight = $state(0);
  /** The words on their way, shown greyed in a box that cannot be typed into until the send
   *  answers. A key pressed then can neither change nor hold the send. Null when no send holds the box. */
  let sentText = $state<string | null>(null);
  let sentAttachmentNames = $state<string[]>([]);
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
  let restoredSendContext: ComposerSendContext | null = null;
  let nextVideoId = untrack(() => Math.max(1, ...pendingVideos.map((attachment) => attachment.id + 1)));
  let localStorageKey = untrack(() => draftKey);
  const transfers = new AttachmentTransfers(videoUploadAdapter, videoChanged);
  function rememberCurrentUploadDraft(): void {
    const asking = userInput !== null && activeQuestionId !== null && answeredRequestId !== userInput.requestId;
    // Under a question with listed answers only, the box's files are the held follow-up's.
    if (asking && followUp?.requestId === userInput!.requestId && listedAnswersOnly(userInput!.questions, activeQuestionId)) {
      followUp.uploads = pendingVideos;
      saveFollowUp(followUp);
    }
    const key = asking ? userInputUploadDraftKey(localStorageKey, conversationId ?? uploadDestination?.expected_conversation_id ?? "", userInput!.requestId, activeQuestionId!) : localStorageKey;
    rememberDraftVideo(key, pendingVideos);
  }
  function videoChanged(): void {
    if (destroyed) return;
    pendingVideos = [...pendingVideos];
    rememberCurrentUploadDraft();
    sentMessages?.touch();
  }
  async function restoreLocalState(): Promise<void> {
    const restoringKey = localStorageKey;
    if (userInput === null) pendingVideos = recallDraftVideo(localStorageKey);
    nextVideoId = Math.max(1, ...pendingVideos.map(video => video.id + 1));
    attachmentOrder = [...attachmentOrder.filter(item => item.kind !== "video"), ...pendingVideos.map(video => ({kind: "video" as const, id: video.id}))];
    await sentMessages?.importLegacy({ composerKey: restoringKey });
    if (destroyed || restoringKey !== localStorageKey) return;
    // A sent message's files belong to the ledger, which keeps them going. Only the draft's are here.
    transfers.restore(pendingVideos);
    for (const video of pendingVideos)
      if (video.uploadId && video.phase === "validating") void transfers.validate(video);
    videoChanged();
  }

  let attachmentOrder = $state<ComposerAttachmentReference[]>([]);
  let attachments = $derived(orderedComposerAttachments(attachmentOrder, pendingImages, pendingFiles, pendingVideos));
  $effect(() => {
    const key = draftKey;
    if (key === untrack(() => localStorageKey)) return;
    untrack(() => {
      rememberDraftVideo(localStorageKey, pendingVideos);
      transfers.dispose();
      releasePendingImages(pendingImages);
      pendingImages = []; pendingFiles = []; pendingVideos = []; attachmentOrder = [];
      restoredSendContext = null;
      localStorageKey = key;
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
  // Only an answer waits for its files. A follow-up's file still on its way holds no listed answer.
  let questionUploadBusy = $derived(userInput !== null && questionTakesOwnAnswer && pendingVideos.some((attachment) => attachment.phase !== "ready"));
  let questionForbidsAttachments = $derived(userInput !== null && !questionTakesOwnAnswer);

  /** The unsent follow-up, its words and its files, that the composer held when the waiting
   *  question arrived. The composer is a question's answer field only on a question that
   *  takes typed answers. A question with listed answers only shows this follow-up, and the
   *  answer gives back whatever of it did not go out. It is saved per question, because the
   *  box's own saved draft holds answer words while a question waits. Plain, not reactive:
   *  nothing draws it, and its uploads must stay the objects their transfers update. */
  type HeldFollowUp = { requestId: string; text: string; uploads: PendingVideo[] };
  let followUp: HeldFollowUp | null = null;
  /** The question whose answer went through: the box is no longer its answer field. */
  let answeredRequestId: string | null = null;
  const followUpKey = (requestId: string) => `${localStorageKey}:follow-up:${requestId}`;
  function saveFollowUp(held: HeldFollowUp): void {
    writeComposerDraft(followUpKey(held.requestId), JSON.stringify({ text: held.text }));
    rememberDraftVideo(followUpKey(held.requestId), held.uploads);
  }
  function forgetFollowUp(requestId: string): void {
    writeComposerDraft(followUpKey(requestId), "");
    rememberDraftVideo(followUpKey(requestId), []);
  }
  /** Files recalled from storage are checked again before they can go. */
  function checkRecalled(uploads: PendingVideo[]): PendingVideo[] {
    nextVideoId = Math.max(nextVideoId, ...uploads.map((attachment) => attachment.id + 1));
    for (const attachment of uploads) if (attachment.uploadId && attachment.phase === "validating") void transfers.validate(attachment);
    return uploads;
  }
  function followUpFor(requestId: string): HeldFollowUp | null {
    if (followUp?.requestId === requestId) return followUp;
    const saved = readComposerDraft(followUpKey(requestId));
    if (saved) {
      let words = "";
      try { words = String(JSON.parse(saved).text ?? ""); } catch { /* a damaged copy keeps no words */ }
      followUp = { requestId, text: words, uploads: checkRecalled(recallDraftVideo(followUpKey(requestId))) };
      return followUp;
    }
    if (userInput?.requestId !== requestId || answeredRequestId === requestId) return null;
    // The box's own saved files, when this box has not drawn them yet (it opened under the question).
    const unseen = recallDraftVideo(localStorageKey).filter((stored) => !pendingVideos.some((live) => live.id === stored.id || (live.uploadId !== undefined && live.uploadId === stored.uploadId)));
    followUp = { requestId, text, uploads: [...pendingVideos, ...checkRecalled(unseen)] };
    saveFollowUp(followUp);
    return followUp;
  }
  function heldFollowUp(): HeldFollowUp | null {
    return userInput === null ? null : followUpFor(userInput.requestId);
  }
  $effect(() => { userInput?.requestId; untrack(heldFollowUp); });
  function listedAnswersOnly(questions: readonly UserInputQuestion[], questionId: string | null): boolean {
    return questions.find((each) => each.question_id === questionId)?.allow_other === false;
  }
  /** Under a question with listed answers only, the box is the follow-up: keep what it holds. */
  function keepFollowUpOnScreen(held: HeldFollowUp | null, questions: readonly UserInputQuestion[]): void {
    if (!held || !listedAnswersOnly(questions, activeQuestionId)) return;
    held.text = text; held.uploads = pendingVideos;
    saveFollowUp(held);
  }
  function videoOrder(videos: readonly PendingVideo[]): ComposerAttachmentReference[] {
    return videos.map((attachment) => ({ kind: "video" as const, id: attachment.id }));
  }

  function clearQuestionDraft(requestId: string, questions: readonly UserInputQuestion[], answers: UserInputAnswers): void {
    if (userInput !== null && userInput.requestId !== requestId) return;
    const ours = followUpFor(requestId);
    keepFollowUpOnScreen(ours, questions);
    answeredRequestId = requestId;
    forgetFollowUp(requestId);
    followUp = null;
    const sentUploads = answeredUploadIds(answers);
    const backText = ours && !typedFirstAnswer(questions, answers) ? ours.text : "";
    const backUploads = ours ? ours.uploads.filter((attachment) => !(attachment.uploadId && sentUploads.has(attachment.uploadId))) : [];
    releasePendingImages(pendingImages);
    for (const attachment of pendingVideos) if (!backUploads.includes(attachment)) releaseLocalPreview(attachment);
    pendingImages = []; pendingFiles = []; pendingVideos = backUploads; attachmentOrder = videoOrder(backUploads);
    rememberDraftVideo(localStorageKey, backUploads);
    for (const question of questions) rememberDraftVideo(userInputUploadDraftKey(localStorageKey, conversationId ?? uploadDestination?.expected_conversation_id ?? "", requestId, question.question_id), []);
    text = backText; cursorAt = backText.length;
    recordDraftChange();
  }

  function restoreQuestionDraft(questionId: string, words: string, attached: UserInputAttachment[], preservePendingUploads = false): void {
    const held = heldFollowUp();
    keepFollowUpOnScreen(held, userInput?.questions ?? []);
    activeQuestionId = questionId;
    const heldUploads = held?.uploads ?? [];
    releasePendingImages(pendingImages);
    if (!preservePendingUploads) for (const attachment of pendingVideos) if (!heldUploads.includes(attachment)) releaseLocalPreview(attachment);
    if (held && listedAnswersOnly(userInput?.questions ?? [], questionId)) {
      pendingImages = []; pendingFiles = [];
      text = held.text; cursorAt = held.text.length;
      pendingVideos = held.uploads; attachmentOrder = videoOrder(held.uploads);
      videoChanged();
      recordDraftChange();
      return;
    }
    const images = restoredPendingImages(attached, nextImageId);
    const files = restoredPendingFiles(attached, nextFileId);
    nextImageId = images.nextId; nextFileId = files.nextId;
    pendingImages = images.images; pendingFiles = files.files;
    const destination = uploadDestination ?? { kind: "conversation" as const, id: conversationId ?? "", expected_conversation_id: conversationId };
    const interrupted = preservePendingUploads && userInput ? recallDraftVideo(userInputUploadDraftKey(localStorageKey, conversationId ?? uploadDestination?.expected_conversation_id ?? "", userInput.requestId, questionId)).filter((attachment) => attachment.destination.kind === destination.kind && attachment.destination.id === destination.id && attachment.destination.expected_conversation_id === destination.expected_conversation_id) : [];
    pendingVideos = restoredPendingUploads(attached, destination, interrupted);
    // The held follow-up's files keep their ids, so a new one never takes them.
    nextVideoId = Math.max(1, ...[...pendingVideos, ...heldUploads].map((attachment) => attachment.id + 1));
    attachmentOrder = [...pendingImages.map((image) => ({ kind: "image" as const, id: image.id })), ...pendingFiles.map((file) => ({ kind: "file" as const, id: file.id })), ...videoOrder(pendingVideos)];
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
    const selection = runControlsView.carriedRunSelection;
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
    if (one === null || other === null) return one === other;
    return (
      one.backendKey === other.backendKey
      && one.model === other.model
      && one.reasoningEffort === other.reasoningEffort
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
      runSelection,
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
    // A send stored in this tab before picks were whole has no run selection.
    runSelection = draft.runSelection ?? null;
    compositionRevision = draft.compositionRevision;
  }

  function applyRunSelectionIntent(intent: ComposerRunSelectionIntent): void {
    const next = applyComposerRunSelectionIntent(runControlsInput, intent);
    const changed = !sameRunSelection(runSelection, next);
    if (changed) {
      runSelection = next;
      recordDraftChange();
    }
    if (intent.intent === "choose_model") returnFocusToTheField();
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
    const attempt = beginComposerSend(currentComposerDraft(), runControlsView.carriedRunSelection);
    // A send with files waits for them, and one behind a send still in the line waits its turn.
    // Both go to the ledger now and are sent in order; the box is free at once.
    const waits = (attempt.draftBeforeSend.pendingVideos?.length ?? 0) > 0 || (sentMessages?.lineIsBusy ?? false);
    let waiting: { context: ComposerSendContext; uploads: PendingVideo[] } | null = null;
    if (waits) {
      const sentAtUnixMilliseconds = Date.now();
      const context: ComposerSendContext = capturedRetryContext ?? {
        messageId: mintSentMessageId(sentAtUnixMilliseconds),
        queueWhilePending: capturedMode === "queue" && running,
        expectedConversationId: conversationId,
        destination: uploadDestination ? {...uploadDestination} : undefined
      };
      const uploads = [...(attempt.draftBeforeSend.pendingVideos ?? [])];
      waiting = { context: { ...context, sentAtUnixMilliseconds, attachmentNames: uploads.map(video => video.fileName) }, uploads };
      rememberSentAttachments(context.messageId, uploads);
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
    if (waiting) {
      const outcome = await onSend([...attempt.content], capturedMode, attempt.carriedRunSelection,
        { ...waiting.context, wait: true, uploads: waiting.uploads, attempt });
      if (outcome === "refused" && !destroyed) await restoreRefusedAttempt(attempt);
      return;
    }
    sentText = wordsOnTheWay;
    sentAttachmentNames = attachmentNamesOnTheWay;
    // The field is disabled until the send answers, so its cursor is inactive.
    theCursorIsInTheBox = false;
    const sentFromKey = draftKey;
    sendsInFlight += 1;
    let outcome: ConversationSendOutcome = "refused";
    try {
      outcome = await onSend(
        [...attempt.content],
        capturedMode,
        attempt.carriedRunSelection,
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
    // A file taken out of the box is taken out of the held follow-up too.
    if (followUp) {
      const held = followUp;
      held.uploads = held.uploads.filter((each) => each !== video && !(video.uploadId !== undefined && each.uploadId === video.uploadId));
      saveFollowUp(held);
    }
    pendingVideos = pendingVideos.filter(item => item !== video);
    attachmentOrder = attachmentOrder.filter(item => item.kind !== "video" || item.id !== video.id);
    recordDraftChange(); videoChanged();
  }
  /** A send still in the tab and not on its way, from this composer or Review, which the person can act on. */
  function queuedSend(messageId: string): SentMessage | null {
    const message = sentMessages?.find(messageId);
    return message && !message.fromServer
      && (message.fate.kind === "waiting" || (message.fate.kind === "refused" && message.fate.local)) ? message : null;
  }

  /** Try Again: the ledger starts its files again and puts it back in the line. A file whose
   *  bytes are gone cannot go again by itself. This composer's own message comes back to the box
   *  to attach it; any other message says plainly what to do. */
  export async function retryPendingSend(messageId: string): Promise<boolean> {
    const message = queuedSend(messageId);
    if (!message || destroyed || !sentMessages) return false;
    if (await sentMessages.retry(messageId)) return true;
    if (message.composerAttempt) return restorePendingSend(message);
    void sentMessages.apply({ kind: "update", messageId, changes: {},
      fate: { kind: "refused", reason: SELECT_THE_FILE_AGAIN_NOTE, local: true } });
    return false;
  }

  export async function editPendingSend(messageId: string): Promise<boolean> {
    const message = queuedSend(messageId);
    if (!message || destroyed) return false;
    return restorePendingSend(message);
  }

  function restorePendingSend(message: SentMessage): boolean {
    const attempt = message.composerAttempt;
    if (!sentMessages) return false;
    const empty = text === "" && !attachments.length && voiceState.phase === "idle";
    if (!empty || inputDisabled || takenOver) {
      void sentMessages.apply({ kind: "update", messageId: message.messageId, changes: {},
        fate: { kind: "waiting", paused: "Your newer draft is kept. Finish it before editing this message." } });
      return false;
    }
    if (!attempt) return takeBackSentPieces(message);
    const restored = restoreRefusedComposerSend(attempt.draftAfterSend, attempt, nextImageId, nextFileId, attachmentIntakesInFlight);
    if (!restored.restored) return false;
    // The files come back to this box: a ready one is checked, one still on its way starts
    // again here, so this box hears its progress.
    for (const video of restored.draft.pendingVideos ?? []) {
      if (video.uploadId && video.phase === "ready") {
        video.phase = "validating";
        void transfers.validate(video);
      } else if (video.phase !== "ready" && video.file) void transfers.start(video);
    }
    // Edit starts a new send and keeps the original destination for the retained upload tokens.
    const messageId = mintSentMessageId();
    const expectedConversationId = message.request?.conversation_id ?? message.conversationId;
    const original = message.uploads?.[0]?.destination ?? uploadDestination;
    restoredSendContext = {messageId, expectedConversationId, destination: original ? {...original} : undefined};
    deliveryMode = message.mode;
    applyComposerDraft(restored.draft);
    nextImageId = restored.nextImageId;
    nextFileId = restored.nextFileId;
    nextVideoId = Math.max(nextVideoId, ...(restored.draft.pendingVideos ?? []).map(video => video.id + 1));
    if (restored.draft.pendingVideos?.some(video => !video.file && (video.phase === "interrupted" || video.phase === "failed")))
      intakeError = "Select the missing attachments again before sending.";
    void sentMessages.apply({ kind: "remove", messageId: message.messageId });
    void tick().then(() => returnFocusToTheField());
    return true;
  }
  /** A message from another box, such as a Review reply, comes back here as its words and files.
   *  A file whose bytes are gone stays behind, and the box says which to select again. */
  function takeBackSentPieces(message: SentMessage): boolean {
    if (!sentMessages || !takeBackUnsentMessage(message.content as SentMessagePiece[])) return false;
    const uploads = message.uploads ?? [];
    const kept = uploads.filter(video => (video.phase === "ready" && video.uploadId) || video.file);
    const missing = uploads.filter(video => !kept.includes(video));
    // It leaves the ledger first, so this box hears its files from now on.
    void sentMessages.apply({ kind: "remove", messageId: message.messageId });
    for (const video of kept) {
      video.id = nextVideoId++;
      pendingVideos = [...pendingVideos, video];
      attachmentOrder = [...attachmentOrder, { kind: "video", id: video.id }];
      if (video.phase === "ready") { video.phase = "validating"; void transfers.validate(video); }
      else void transfers.start(video);
    }
    if (missing.length) intakeError = `Select ${missing.map(video => video.fileName).join(", ")} again before sending.`;
    recordDraftChange(); videoChanged();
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
    // A write the app update replaced came back: ask home about every send still unknown.
    const recoveredWrite = (): void => { void sentMessages?.check(); };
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
      releasePendingImages(pendingImages);
      voice?.dispose();
      voice = null;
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
