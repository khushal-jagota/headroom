<script lang="ts">
  /** Native anchoring owns ordinary scrollback and history prepends.
   * Entry and accepted sends retain their destination until presentation is ready.
   * Layout preserves the newest line or a held target without travel. Only actual
   * arriving stream text funds line travel, so a relayout cannot replay a backlog.
   */
  import { flushSync, onMount, tick, untrack, setContext, type Snippet } from "svelte";
  import type { ConversationJump } from "./viewportConfiguration";
  import ProjectedTranscript from '../view/ProjectedTranscript.svelte';
  import type {ConversationViewReader,ViewReaderAnchor} from '../../../lib/conversation/view/reader.svelte';
  import ConversationTranscript from "../ConversationTranscript.svelte";
  import { conversationMotion, CONVERSATION_MOVE_MS } from "../../../lib/conversation/surfaceMotion";
  import { DOCK_TRANSITION_END } from "../../../lib/conversation/layout/dock";
  import type { ConversationState } from "../../../lib/conversation/conversationState";
  import type { ConversationLens } from "../../../lib/conversation/lens";
  import type { SentMessage } from "../../../lib/conversation/sentMessages/fate";
  import type { TranscriptRow } from "../../../lib/conversation/transcript";
  import type {
    BackendModel,
  } from "../../../lib/conversation/wire";
  import { ENTRY_PRESENTATION_WAIT_MS, REPLY_LINE_MOVE_MS, SENT_MESSAGE_TOP_GAP_PIXELS, TEXT_RESTORATION_WAIT_MS } from "./viewportConfiguration";
  import { demandVisibleContent } from "../../../lib/visibleContent";
  import { isMessageRow } from "../../../lib/conversation/displaySlots";
  import { restorationWait } from './restorationWait';
  import { threadGeometry, retirementGeometry, type ThreadReading } from "./threadGeometry";
  import { copyViewReaderAnchor } from '../../../lib/conversation/view/copyAnchor';
  import { conversationTextPresentations, TextPresentationRegistry } from '../../../lib/conversation/view/textPresentation';
  import { releaseTextRestoration, type TextRestorationPlacement, type LatestPlacementIntent } from './placement';
  import { homeHasTheSend, isSending } from "../../../lib/conversation/sentMessages/fate";
  import { threadPlacement, currentPlacement, presentationReady, scrollTarget, streamArrivalBudget, streamTravelFits, type ThreadPlacement } from "./placement";

  let {
    conversationId,
    ownerReadThroughSequence = 0,
    placementReady = $bindable(false),
    entryPresentationPending = $bindable(true),
    rows,
    visibleRows,
    lens,
    outgoingMessages,
    withdrawnDisplayIds = new Set<string>(),
    onStopDrawingMessage,
    onSendAgain,
    models,
    ownSenderLabel,
    activityUncertain = false,
    destinationName,
    conversationState,
    emptyState,
    reader = null,
    viewAnchor = $bindable(null),
    jump = $bindable(null)
  }: {
    reader?: ConversationViewReader | null;
    viewAnchor?: ViewReaderAnchor | null;
    conversationId: string;
    ownerReadThroughSequence?: number;
    placementReady?: boolean;
    entryPresentationPending?: boolean;
    rows: readonly TranscriptRow[];
    visibleRows: readonly TranscriptRow[];
    lens: ConversationLens;
    outgoingMessages: readonly SentMessage[];
    withdrawnDisplayIds?: ReadonlySet<string>;
    onStopDrawingMessage?: (messageId: string) => Promise<void> | void;
    onSendAgain?: (messageId: string) => Promise<void> | void;
    models: readonly BackendModel[];
    ownSenderLabel: string | null;
    activityUncertain?: boolean;
    destinationName?: string;
    conversationState: ConversationState | null;
    emptyState?: Snippet;
    /** The way back to the newest line while the reader is away from it, for the pane to
     *  draw in the composer stack's status slot (never over the transcript), or null. */
    jump?: ConversationJump | null;
  } = $props();

  let threadElement = $state<HTMLDivElement | null>(null);
  let contentElement = $state<HTMLDivElement | null>(null);
  let reservedSpaceElement = $state<HTMLDivElement | null>(null);
  // This is the entire tail, including the former external flex gap.
  let reservedSpacePixels = $state(0);
  let retainedTopInset = $state<number | null>(null);
  let tailGap = $state(0);
  let manualReader = $state(false);
  let retirementOwner: object | null = null;
  let correctingRetirement = false;
  type Navigation = 'up' | 'down' | 'either';
  let navigationPending: Navigation | null = null;
  let navigationTop = 0;
  let navigationHeight = 0;
  let navigationBase = 0;
  // Layout can put a reader at the bottom, so a return needs fresh evidence.
  // An upward gesture can still take the reader away after any number of resizes.
  function invalidateReturn(): void {
    if (navigationPending !== null) navigationPending = navigationPending === 'down' ? null : 'up';
  }
  function rememberNavigationPosition(thread: HTMLDivElement): void {
    navigationTop = thread.scrollTop;
    navigationHeight = thread.clientHeight;
    navigationBase = threadGeometry(thread, reservedSpaceElement).baseHeight();
  }

  /** The thread's shape when the follow decision was last made. A newest line that leaves
   * the view because the layout changed (a docked card or ask taking the composer's
   * place, a picture or chart finishing loading, the Latest shelf itself) has not been
   * left by the reader. Check for upward travel before this layout correction. */
  let followHeight = 0;
  let followBase = 0;
  function noteFollowShape(thread: HTMLDivElement): void {
    followHeight = thread.clientHeight;
    followBase = threadGeometry(thread, reservedSpaceElement).baseHeight();
  }
  function layoutMovedTheNewestLine(thread: HTMLDivElement): boolean {
    return thread.clientHeight !== followHeight
      || Math.abs(threadGeometry(thread, reservedSpaceElement).baseHeight() - followBase) > .01;
  }

  function actualNewestIsHeld(): boolean {
    return reader === null || reader.pages.some(page => page.scope.kind === 'timeline' && page.newer === null);
  }

  /** One synchronous geometry transaction, before the browser can paint a clamp. */
  function retireReplySpace(thread: HTMLDivElement, normalizeInset = true, latestFrame = false): void {
    if ((!manualReader && !latestFrame) || latestPending && !latestFrame || retirementOwner === null || !canMeasure() || opening()) return;
    if (reservedSpacePixels === 0 && retainedTopInset === null) return;
    const owner = retirementOwner;
    const geometry = threadGeometry(thread, reservedSpaceElement);
    const viewport = thread.getBoundingClientRect();
    const row = [...thread.querySelectorAll<HTMLElement>('[data-conversation-view-key], [data-conversation-source-key]')]
      .find(node => node.getBoundingClientRect().bottom > viewport.top && node.getBoundingClientRect().top < viewport.bottom);
    const key = row?.dataset.conversationViewKey ?? row?.dataset.conversationSourceKey;
    const text = key ? textPresentations.capture(key, viewport) : undefined;
    const before = text && key ? textPresentations.measure(key, text) : null;
    const anchorTop = before?.kind === 'ready' ? before.rect.top : row?.getBoundingClientRect().top;
    const style = getComputedStyle(thread);
    const topInset = Number.parseFloat(style.paddingTop) || 0;
    const ordinaryInset = geometry.gap();
    const plan = retirementGeometry(thread.scrollTop, thread.clientHeight, geometry.baseHeight(), reservedSpacePixels,
      normalizeInset && retainedTopInset !== null ? ordinaryInset - topInset : 0);
    if (!plan || owner !== retirementOwner || thread !== threadElement) return;
    correctingRetirement = true;
    try {
      if (plan.insetDelta !== 0) {
        retainedTopInset = null;
        thread.style.paddingTop = `${topInset + plan.insetDelta}px`;
      }
      if (reservedSpaceElement) {
        reservedSpaceElement.style.height = `${plan.tail}px`;
        reservedSpaceElement.style.marginTop = `${-geometry.gap()}px`;
      }
      reservedSpacePixels = plan.tail;
      // Force layout first: native anchoring can already pay all of this correction.
      thread.getBoundingClientRect();
      const after = text && key ? textPresentations.measure(key, text) : null;
      const afterTop = after?.kind === 'ready' ? after.rect.top : row?.getBoundingClientRect().top;
      // The line the reader was reading stays where it was. Without one, the plan's own place.
      const target: ThreadTarget = anchorTop !== undefined && afterTop !== undefined
        ? { kind: 'kept', nowAt: afterTop, wantedAt: anchorTop } : { kind: 'stood', scrollTop: plan.top };
      const wanted = resolveTarget(thread, target);
      if (owner === retirementOwner && wanted >= 0 && wanted <= thread.scrollHeight - thread.clientHeight + .01) place(thread, target);
    } finally { correctingRetirement = false; rememberNavigationPosition(thread); }
  }
  let newestLineOutOfSight = $state(false);
  // Latest points down, so a newest line above the view does not call for it.
  let newestLineBelowTheView = $state(false);
  /** Newer content is below the view, past the near-the-bottom margin: Jump to latest shows. */
  let newestLineFarBelow = $state(false);
  /** Whether the thread is scrolled to its very top, where there is nothing above to fade. */
  let atTheTop = $state(true);
  let belowCount = $state(0);
  const newerHistory = $derived(reader?.pages.some(page => page.scope.kind === "timeline" && page.newer !== null) ?? false);
  const newerThanUnplacedAnchor = $derived.by(() => {
    const anchor = viewAnchor;
    return !placementReady && anchor !== null && !anchor.following && (reader?.pages.some(page =>
      page.scope.kind === 'timeline' && page.items.some(item =>
        item.order.sequence > anchor.order.sequence || item.order.sequence === anchor.order.sequence && item.order.slot > anchor.order.slot)) ?? false);
  });
  let newestLineBottomPixels = 0;
  let settledMessageIds = new Set<string>();
  let newestPlacementMessageId: string | null = null;
  let conversationOnScreen: string | null = null;
  let stateOnScreen: ConversationState | null = null;
  let stateHasBeenDrawn = false;
  /**
   * Whether the thread has a place. An unplaced thread is hidden, and nothing reads, holds or
   * moves its position. The open places it and only then shows it.
   * - unplaced: hidden. The open places it.
   * - provisional: shown at the newest line while its tail still presents. The open places it again.
   * - recovering: hidden. A failed restoration places it at the newest line.
   * - placed: shown at its place.
   */
  let threadPlacedState: 'unplaced' | 'provisional' | 'recovering' | 'placed' = 'unplaced';
  function setThreadPlacedState(state: typeof threadPlacedState): void {
    threadPlacedState = state;
    // A thread without a place has nothing for a pin to keep.
    if (state === 'unplaced' || state === 'recovering') pin = null;
    placementReady = state === 'provisional' || state === 'placed';
  }
  /** The open has not landed yet. */
  function opening(): boolean { return threadPlacedState === 'unplaced' || threadPlacedState === 'provisional'; }
  function placed(): boolean { return threadPlacedState === 'placed'; }
  let latestPending = $state(false);
  let latestIntent: LatestPlacementIntent<ConversationViewReader> | null = null;
  let readerOnScreen: ConversationViewReader | null = null;
  let sentMessageToPlace: string | null = null;
  let answerRoomMessageId = $state<string | null>(null);
  let dirty = false;
  let queued = false;
  let disposed = false;
  let generation = 0;
  let placement: ThreadPlacement | null = null;
  const textPresentations = new TextPresentationRegistry(() => requestReconciliation());
  setContext(conversationTextPresentations, textPresentations);
  let textRestoration: TextRestorationPlacement | null = null;
  let restorationTimer: ReturnType<typeof restorationWait> | null = null;
  let timedRestoration: TextRestorationPlacement | null = null;
  function stopRestorationWait(): void {
    restorationTimer?.stop();
    restorationTimer = null;
    timedRestoration = null;
  }
  function fallBackRestoration(): void {
    const operation = textRestoration;
    if (!operation || operation.reader !== reader) return;
    // Retire the saved target before any asynchronous newest admission.
    // Clearing this operation makes each saved attempt terminal exactly once.
    void jumpToTheNewestLine(null, 'restoration-fallback', operation.attempt);
  }
  function syncRestorationWait(): void {
    const operation = textRestoration;
    if (!operation || reader?.restorationOutcome !== 'pending') {
      stopRestorationWait();
      return;
    }
    if (timedRestoration !== operation) {
      stopRestorationWait();
      timedRestoration = operation;
      restorationTimer = restorationWait(TEXT_RESTORATION_WAIT_MS, () => {
        if (textRestoration !== operation || operation.reader !== reader || operation.attempt !== reader?.restorationAttempt) return;
        reader?.failTextRestoration(operation.anchor.key);
        fallBackRestoration();
      });
    }
    restorationTimer?.active(document.visibilityState !== 'hidden' && conversationState !== 'rest');
  }
  function cancelTextRestoration(): void {
    stopRestorationWait();
    releaseTextRestoration(textRestoration);
    textRestoration = null;
    reader?.cancelRestoration();
  }
  function alignSavedText(thread: HTMLDivElement): boolean {
    const operation = textRestoration;
    if (!operation || operation.reader !== reader || operation.attempt !== (reader?.restorationAttempt ?? 0) || !operation.anchor.content) return false;
    if (reader?.restorationOutcome === 'failed' || reader?.restorationOutcome === 'unavailable') {
      fallBackRestoration();
      return false;
    }
    const location = operation.anchor.content;
    if (!operation.demand && reader?.restorationOutcome === 'pending') {
      operation.demand = textPresentations.demand(operation.anchor.key, location);
      operation.unsubscribe = operation.demand?.subscribe(requestReconciliation) ?? null;
    }
    let state = operation.demand?.read() ?? textPresentations.measure(operation.anchor.key, location);
    if (state.kind === 'pending' && !operation.demand) {
      operation.demand = textPresentations.demand(operation.anchor.key, location);
      operation.unsubscribe = operation.demand?.subscribe(requestReconciliation) ?? null;
      state = operation.demand?.read() ?? state;
    }
    if (state.kind === 'failed' || state.kind === 'unavailable') {
      reader?.failTextRestoration(operation.anchor.key, state.kind === 'unavailable');
      fallBackRestoration();
      return false;
    }
    if (state.kind !== 'ready') return false;
    const savedLine: ThreadTarget = { kind: 'kept', nowAt: state.rect.top, wantedAt: thread.getBoundingClientRect().top + location.lineOffset };
    const wantedTop = resolveTarget(thread, savedLine);
    place(thread, savedLine);
    const measured = operation.demand?.read() ?? textPresentations.measure(operation.anchor.key, location);
    const aligned = measured.kind === 'ready' && Math.abs(measured.rect.top - thread.getBoundingClientRect().top - location.lineOffset) <= 1;
    if (!aligned && measured.kind === 'ready' && restorationPresentationReady(thread)
      && (wantedTop < -1 || wantedTop > thread.scrollHeight - thread.clientHeight + 1)) {
      // A lens or padding change can put the old line outside the scroll range.
      // Ready text cannot become reachable through another presentation callback.
      reader?.failTextRestoration(operation.anchor.key);
      fallBackRestoration();
      return false;
    }
    if (aligned && reader?.restorationOutcome === 'idle') releaseTextRestoration(operation);
    return aligned;
  }
  /** A send in flight or accepted. Each owns the placement of its own message. */
  const PLACEABLE_SEND = '[data-conversation-outgoing][data-conversation-accepted="true"], [data-conversation-outgoing][data-conversation-sending="true"]';
  let pendingPresentationTarget: Element | null = null;
  /** The send held at the top. `roomed` says it has had answer room under it. A message taller
   *  than the thread never has, so an empty room does not mean that its answer filled it. */
  let heldSent = $state<{ messageId: string; displayKey: string | null; rowKey: string | null; roomed: boolean } | null>(null);
  let liveArrivalPixels = 0;
  const streamWrites = new Map<object, { following: boolean; generation: number; messageKey: string | null; streaming: boolean; top: number; motionPixels: number }>();
  const arrivingMessages = new Map<string, boolean>();
  let newestMessageSequence = 0;
  let pendingFullMessageKey: string | null = null;
  let recoveryToPlace: string | null = null;
  const recoverySeen = new Set<string>();
  function noteMessageArrivals(): void {
    const messages = reader === null
      ? rows.filter(row => row.kind === 'agent_message').map(row => ({key:row.key, sequence:row.sequence}))
      : reader.pages.flatMap(page => page.items).filter(item => item.kind === 'row' && item.row_kind === 'agent_message').map(item => ({key:item.key, sequence:item.kind === 'row' ? item.source_sequence : 0}));
    const retained = new Set(messages.map(message => message.key));
    for (const key of arrivingMessages.keys()) if (!retained.has(key)) arrivingMessages.delete(key);
    for (const message of messages) {
      // A kept conversation catching up draws what happened while it was away as it is.
      if (message.sequence > newestMessageSequence && message.sequence > (reader?.caughtUpThroughSequence ?? 0) && !opening()) {
        if (withTheNewestLineBeforeTheWrite || heldSent !== null) arrivingMessages.set(message.key, true);
      }
      newestMessageSequence = Math.max(newestMessageSequence, message.sequence);
    }
    newestMessageSequence = Math.max(newestMessageSequence, reader?.coverage ?? 0);
  }
  let previousThreadHeight = 0;
  let positionWritesPixels = 0;

  function onTextPresentation(event: Event): void {
    const { token, phase, before, after } = (event as CustomEvent<{token:object;phase:'before'|'after';before:number;after:number}>).detail;
    if (phase === 'before') {
      const target = event.target as HTMLElement;
      const messageKey = target.closest<HTMLElement>('[data-conversation-view-key]')?.dataset.conversationViewKey ?? target.closest<HTMLElement>('[data-conversation-source-key]')?.dataset.conversationSourceKey ?? null;
      const stream = target.closest<HTMLElement>('.c2-streaming');
      const streaming = stream !== null && stream.dataset.conversationStreamArrival !== 'false';
      const following = streaming
        ? !opening() && (heldSent === null ? withTheNewestLineBeforeTheWrite : threadElement !== null && withTheNewestLine(threadElement))
        : messageKey !== null && arrivingMessages.get(messageKey) === true;
      if (streaming && following && heldSent === null && liveArrivalPixels === 0 && threadElement !== null && !conversationMotion(threadElement).active(positionMotion)) {
        // A newly admitted stream row can add a flex gap before its text writes.
        // Settle that layout now. Only the text surface growth funds the later line moves.
        if (resolveTarget(threadElement, { kind: 'newest' }) > threadElement.scrollTop) place(threadElement, { kind: 'newest' });
      }
      streamWrites.set(token, {following, generation, messageKey, streaming, top:threadElement?.scrollTop ?? 0, motionPixels:positionWritesPixels});
    } else {
      const write = streamWrites.get(token);
      streamWrites.delete(token);
      if (write?.generation === generation) {
        if (write.streaming) {
          liveArrivalPixels += streamArrivalBudget(true, write.following, before, after);
          if (write.following && threadElement !== null && heldSent === null) {
            // Native anchoring can apply the text growth during the forced layout read.
            // Undo only that native shift. Preserve position writes that occurred during parsing.
            place(threadElement, { kind: 'stood', scrollTop: write.top + positionWritesPixels - write.motionPixels });
          }
        }
        else if (write.following && write.messageKey !== null) pendingFullMessageKey = write.messageKey;
      }
      requestReconciliation();
    }
  }

  function heldSentElement(thread: HTMLDivElement): Element | null {
    if (heldSent === null) return null;
    const local = threadGeometry(thread, reservedSpaceElement).sentMessage(heldSent.messageId);
    if (local) return local;
    const wrapper = [...thread.querySelectorAll<HTMLElement>('[data-conversation-view-key]')].find(node =>
      heldSent!.displayKey !== null && node.dataset.conversationDisplayKey === heldSent!.displayKey ||
      heldSent!.rowKey !== null && node.dataset.conversationViewKey === heldSent!.rowKey);
    return wrapper?.querySelector('.chat-u, .chat-system') ?? wrapper ?? null;
  }

  /**
   * The one instant writer of the thread's position, beside `move()`, the one animation.
   *
   * With a target, it puts the thread there now: an open landing, a correction that keeps a line
   * where it was. Without one, it puts a placed thread at its declared target on the layout as it
   * is now. Every layout change calls it that way: dock frames, composer resizes, content that
   * grows, a body that finishes presenting. The declared target is, in order: the saved line, the
   * sent message at the top, a send's pin while the dock opens, or the newest line. A reader who
   * scrolled away (free) is not moved. A running move reads its own target every frame, so it is
   * left alone.
   */
  function place(thread: HTMLDivElement, target?: ThreadTarget): void {
    if (target !== undefined) {
      moveTheThread(thread, resolveTarget(thread, target));
      return;
    }
    if (!canMeasure() || !placed()) return;
    const geometry = threadGeometry(thread, reservedSpaceElement);
    if (!geometry.hasShape()) return;
    if (manualReader) retireReplySpace(thread);
    takeTheReading(geometry.read(reservedSpacePixels));
    if (conversationMotion(thread).active(positionMotion)) {
      return;
    }
    const declared = scrollTarget({
      savedText: textRestoration !== null && !!textRestoration.anchor.content,
      sent: heldSent !== null,
      pinned: pinOwnsThePosition(thread),
      free: manualReader,
      newest: withTheNewestLineBeforeTheWrite && streamWrites.size === 0 && liveArrivalPixels === 0 && pendingFullMessageKey === null && arrivingMessages.size === 0,
    });
    if (declared === 'saved') alignSavedText(thread);
    else if (declared === 'sent') {
      const sent = heldSentElement(thread);
      if (sent) place(thread, { kind: 'sent', message: sent });
    } else if (declared === 'pinned') holdThePin(thread);
    else if (declared === 'newest') place(thread, { kind: 'newest' });
    noteFollowShape(thread);
  }

  /**
   * Where the thread belongs, said as what is there rather than as a pixel offset.
   * - newest: the newest line at the bottom. `clearOfTheRoom` keeps it within the content, below no answer room.
   *   While the dock opens for a send, the thread never starts below that message's start.
   * - sent: the sent message at the top, clear of the fade.
   * - kept: something now at page y `nowAt` stays at page y `wantedAt` (a pin, a saved line, the
   *   line a reader was reading when the room under them went). Resolved once, never per frame.
   * - stood: a scroll position already worked out. The stream undo and the retirement fallback
   *   put back one a browser correction (native anchoring of a stream write, a clamp) moved, and
   *   the dock's pin works out its own.
   */
  type ThreadTarget =
    | { kind: 'newest'; clearOfTheRoom?: boolean }
    | { kind: 'sent'; message: Element }
    | { kind: 'kept'; nowAt: number; wantedAt: number }
    | { kind: 'stood'; scrollTop: number };
  function resolveTarget(thread: HTMLDivElement, target: ThreadTarget): number {
    const geometry = threadGeometry(thread, reservedSpaceElement);
    if (target.kind === 'sent') return geometry.sentMessageScrollTop(target.message);
    if (target.kind === 'kept') return thread.scrollTop + target.nowAt - target.wantedAt;
    if (target.kind === 'stood') return target.scrollTop;
    const end = geometry.newestLineScrollTop(geometry.read(reservedSpacePixels).newestLineBottomPixels);
    if (target.clearOfTheRoom) return Math.max(0, Math.min(end, Math.round(geometry.baseHeight()) - thread.clientHeight));
    // A dock that has just started to open can leave the thread too short for a sent message
    // and the space under it. The thread then starts at the message, so its words show.
    const waiting = dockIsOpening(thread) ? sendWaitingForPlacement(thread) : undefined;
    return waiting === undefined ? end : Math.min(end, geometry.messageStartScrollTop(waiting));
  }

  /** Was the reader with the newest line? Read before the write, while it is still true. */
  let withTheNewestLineBeforeTheWrite = true;

  function nobodyIsLookingAtTheTab(): boolean {
    return document.visibilityState === "hidden";
  }

  /** The dock is growing the pane. A send placed now would measure a thread that is still
   *  small, so its placement waits for DOCK_TRANSITION_END, with the thread pinned meanwhile. */
  function dockIsOpening(thread: HTMLElement): boolean {
    return thread.closest('[data-conversation-dock-state]')?.hasAttribute('data-conversation-dock-transition') === true;
  }

  /** Rest and hidden tabs keep dirty work, but never measure an invisible thread. */
  function canMeasure(): boolean {
    return !disposed && reader?.entryPhase !== "loading" && reader?.entryPhase !== "error" && !reader?.restoring && !nobodyIsLookingAtTheTab() && conversationState !== "rest";
  }

  const positionMotion = {};
  let gestureGeneration = 0;
  function cancelLatestRecovery(): void {
    if (latestIntent?.cause !== 'restoration-fallback') return;
    latestIntent.controller?.abort();
    latestIntent = null;
    latestPending = false;
    if (threadElement) conversationMotion(threadElement).cancel(positionMotion);
  }
  function supersedeRestorationWithAcceptedSend(): void {
    navigationPending = null;
    if (latestIntent !== null) {
      latestIntent.controller?.abort();
      latestIntent = null;
      latestPending = false;
      if (threadElement) conversationMotion(threadElement).cancel(positionMotion);
    }
    retirementOwner = null;
    manualReader = false;
    if (textRestoration === null) return;
    // The send replaces the saved place as the target. A thread that is not placed yet stays
    // hidden, and the open places it at the newest line before the send moves it.
    cancelTextRestoration();
    viewAnchor = null;
  }

  function clearArrivalTravel(): void {
    liveArrivalPixels = 0;
    streamWrites.clear();
    arrivingMessages.clear();
    pendingFullMessageKey = null;
  }

  function holdReaderPosition(thread: HTMLDivElement): void {
    if (answerRoomMessageId !== null) retainedTopInset = Number.parseFloat(getComputedStyle(thread).paddingTop) || SENT_MESSAGE_TOP_GAP_PIXELS;
    answerRoomMessageId = null;
    heldSent = null;
    manualReader = true;
    retirementOwner = {};
    withTheNewestLineBeforeTheWrite = false;
  }

  // A native scroll can take effect before its event, even during a new reply
  // animation. Check before any position write can erase the reader's move.
  function takeUpwardScroll(thread: HTMLDivElement): boolean {
    if (manualReader || navigationPending === null || navigationPending === 'down') return false;
    // A shorter scroll range can clamp the old position without reader travel.
    const start = Math.min(navigationTop, thread.scrollHeight - thread.clientHeight);
    if (start - Math.max(0, thread.scrollTop) < .5) return false;
    gestureGeneration += 1;
    conversationMotion(thread).cancel(positionMotion);
    clearArrivalTravel();
    holdReaderPosition(thread);
    return true;
  }

  function stopAutomaticTravel(direction: Navigation): void {
    const thread = threadElement;
    if (!thread) return;
    // A gesture stops motion immediately. A wheel or End at the bottom can produce
    // no scroll at all, so keep the current target until the reader actually moves.
    // Several wheel events can precede one scroll. Keep its starting position.
    if (navigationPending !== direction) rememberNavigationPosition(thread);
    navigationPending = direction;
    const interruptedPlacement = latestPending || sentMessageToPlace !== null;
    latestIntent?.controller?.abort();
    gestureGeneration += 1;
    cancelLatestRecovery();
    cancelTextRestoration();
    clearArrivalTravel();
    recoveryToPlace = null;
    if (placement) placement.cancelled = true;
    placement = null;
    setThreadPlacedState('placed');
    resetEntryWait();
    pendingPresentationTarget = null;
    if (newestPlacementMessageId !== null) settledMessageIds.add(newestPlacementMessageId);
    sentMessageToPlace = null;
    newestPlacementMessageId = null;
    latestIntent = null;
    latestPending = false;
    conversationMotion(thread).cancel(positionMotion);
    // An unfinished jump or send must not start again on the next layout pass.
    if (interruptedPlacement) {
      holdReaderPosition(thread);
      retireReplySpace(thread);
    }
  }
  // When the previous reply line was due to finish. Each line ends on the first frame
  // at or after its due time, so a line that started then would lose that wait,
  // and any late frame, on every line. A following line starts at this time instead.
  let replyLineDue = -Infinity;
  /**
   * The one animation. It goes from where the thread is now to a destination, and reads the
   * destination again on every frame, so a layout change during the move cannot leave it short.
   * `startOffset` starts it that far from where the thread is (a pinned send starts where the pin held it).
   * `current` lets a move that lost its owner stop writing; `afterFrame` runs after each write.
   */
  async function move(thread: HTMLDivElement, destination: () => number, { followsReplyLine = false, startOffset = 0, current = () => true, afterFrame }: { followsReplyLine?: boolean; startOffset?: number; current?: () => boolean; afterFrame?: () => void } = {}): Promise<boolean> {
    const remaining = thread.scrollTop + startOffset - destination();
    if (!followsReplyLine) replyLineDue = -Infinity;
    if (Math.abs(remaining) < .5) { afterFrame?.(); return true; }
    const now = performance.now();
    const duration = followsReplyLine ? REPLY_LINE_MOVE_MS : CONVERSATION_MOVE_MS;
    // Within one line's duration of the due time, this line continues the last one.
    const start = followsReplyLine && now - replyLineDue < duration ? replyLineDue : now;
    replyLineDue = followsReplyLine ? start + duration : -Infinity;
    const completed = await conversationMotion(thread).move(positionMotion, fraction => {
        if (!current()) return;
        moveTheThread(thread, destination() + remaining * (1 - fraction));
        afterFrame?.();
      }, followsReplyLine ? REPLY_LINE_MOVE_MS : undefined, undefined, true, start);
    if (!completed) replyLineDue = -Infinity;
    return completed;
  }

  /**
   * While the dock opens, a send that waits for it keeps its place on the page. Its pin lasts
   * until its slide starts from it. The pin is read only from a placed thread, because an
   * unplaced thread has no place to keep. Without a send there is no pin: the thread stays at
   * its newest line, wherever the opening dock puts the thread's bottom edge.
   */
  let pin: { messageId: string; element: Element; top: number } | null = null;
  function sendWaitingForPlacement(thread: HTMLDivElement): HTMLElement | undefined {
    return [...thread.querySelectorAll<HTMLElement>(PLACEABLE_SEND)]
      .filter(element => !settledMessageIds.has(element.dataset.conversationOutgoing!)).at(-1);
  }
  /** Which send the pin holds now, or undefined when nothing is pinned. */
  function pinnedMessageId(thread: HTMLDivElement): string | undefined {
    const waiting = sendWaitingForPlacement(thread)?.dataset.conversationOutgoing;
    if (dockIsOpening(thread)) return waiting;
    return pin !== null && pin.messageId === waiting ? waiting : undefined;
  }
  function pinOwnsThePosition(thread: HTMLDivElement): boolean {
    const id = pinnedMessageId(thread);
    if (id === undefined) pin = null;
    return id !== undefined;
  }
  function holdThePin(thread: HTMLDivElement): void {
    const id = pinnedMessageId(thread);
    if (id === undefined) return;
    const geometry = threadGeometry(thread, reservedSpaceElement);
    const element = geometry.sentMessage(id);
    if (element === null) return;
    // A send drawn again is a new element to keep, measured where it first stands.
    if (pin?.messageId !== id || pin.element !== element) {
      pin = { messageId: id, element, top: element.getBoundingClientRect().top };
      return;
    }
    const held = resolveTarget(thread, { kind: 'kept', nowAt: element.getBoundingClientRect().top, wantedAt: pin.top });
    // The pin never holds the send lower than its own place at the end of the thread, which is
    // the message's start while the thread is too short for it. So a send goes up with an opening
    // dock until it has that room, and never goes under the composer. It never comes back down.
    const wanted = Math.max(held, geometry.messageAtTheEndScrollTop(element));
    pin.top -= wanted - held;
    if (Math.abs(wanted - thread.scrollTop) < .5) return;
    // A thread that ends too soon gets room under the message, so it can stay where it is.
    const shortBy = wanted - (thread.scrollHeight - thread.clientHeight);
    if (shortBy > 0) {
      reservedSpacePixels += Math.ceil(shortBy);
      flushSync();
    }
    place(thread, { kind: 'stood', scrollTop: wanted });
  }

  /**
   * The sent message rises to the top. Every frame sizes the answer room for the thread's
   * height now and takes the end from the message's place now, so a thread that grows
   * during the slide (the composer shrinks, an attachment strip clears) cannot pull the
   * message down and leaves no correction for the end. A send that the dock pinned starts
   * where the pin held it, so it never moves down.
   */
  async function slideTheSent(thread: HTMLDivElement, sent: Element): Promise<boolean> {
    const id = (sent as HTMLElement).dataset.conversationOutgoing ?? null;
    const startOffset = pin !== null && pin.messageId === id ? Math.max(0, sent.getBoundingClientRect().top - pin.top) : 0;
    pin = null;
    return move(thread, () => {
      const message = heldSentElement(thread) ?? sent;
      const { room, top } = threadGeometry(thread, reservedSpaceElement).sentPlacement(message);
      // The browser clamps the scroll to the space already in the DOM.
      if (reservedSpacePixels !== room) {
        reservedSpacePixels = room;
        flushSync();
      }
      return top;
    }, { startOffset });
  }

  function moveTheThread(thread: HTMLDivElement, wanted: number): void {
    if (takeUpwardScroll(thread)) {
      requestReconciliation();
      return;
    }
    const clamped = Math.max(0, Math.min(wanted, thread.scrollHeight - thread.clientHeight));
    if (Math.abs(thread.scrollTop - clamped) >= 0.5) {
      const before = thread.scrollTop;
      thread.scrollTop = clamped;
      if (!correctingRetirement && navigationPending !== null) {
        invalidateReturn();
        navigationTop = thread.scrollTop;
      }
      positionWritesPixels += thread.scrollTop - before;
      // A tab can disappear between motion frames. Remember the line actually
      // on screen without changing the motion's follow or gesture intent.
      if (canMeasure()) saveLogicalAnchor(thread);
    }
  }

  function countBelow(): void {
    const thread = threadElement;
    if (!thread) return;
    const bottom = thread.getBoundingClientRect().bottom;
    const messages = reader?.pages.flatMap(page => page.items).filter(item => item.kind === 'row' &&
      ['prompt', 'agent_message', 'prompt_refused', 'prompt_uncertain', 'prompt_discarded', 'permission_ask', 'user_input'].includes(item.row_kind) &&
      item.source_sequence > ownerReadThroughSequence) ?? [];
    const unread = new Set(messages.map(item => item.key));
    if (reader === null) {
      const messageRows = visibleRows.filter(row => ['prompt','agent_message','prompt_refused','prompt_uncertain','prompt_discarded','permission_ask','user_input'].includes(row.kind));
      const admitted = [...thread.querySelectorAll<HTMLElement>('[data-conversation-row]')].filter(node => ['prompt','agent_message','prompt_refused','prompt_uncertain','prompt_discarded','permission_ask','user_input'].includes(node.dataset.conversationRow ?? ''));
      const keys = new Set<string>();
      for (let index = 0; index < Math.min(messageRows.length, admitted.length); index++) {
        const row = messageRows[index];
        if (row.sequence > ownerReadThroughSequence && admitted[index].getBoundingClientRect().top > bottom) keys.add(row.key);
      }
      belowCount = keys.size;
      return;
    }
    belowCount = new Set([...thread.querySelectorAll<HTMLElement>('[data-conversation-view-key]')]
      .filter(node => unread.has(node.dataset.conversationViewKey!) && node.getBoundingClientRect().top > bottom)
      .map(node => node.dataset.conversationViewKey)).size;
  }
  function takeTheReading(reading: ThreadReading): void {
    countBelow();
    newestLineBottomPixels = reading.newestLineBottomPixels;
    newestLineOutOfSight = !reading.newestLineIsInSight;
    newestLineBelowTheView = reading.newestLineIsBelowTheView;
    newestLineFarBelow = reading.newestLineIsFarBelow;
  }

  /** Is the reader with the newest line right now? Measured, never remembered. */
  function withTheNewestLine(thread: HTMLDivElement): boolean {
    const geometry = threadGeometry(thread, reservedSpaceElement);
    if (!geometry.hasShape()) return withTheNewestLineBeforeTheWrite;
    return geometry.newestLineIsInSight(geometry.read(reservedSpacePixels).newestLineBottomPixels);
  }

  function saveLogicalAnchor(thread:HTMLDivElement):void{
    if(reader===null||reader.restoring||latestPending&&latestIntent?.cause==='restoration-fallback'||!placed()||textRestoration?.anchor.content)return;
    const top=thread.getBoundingClientRect().top;
    const element=[...thread.querySelectorAll<HTMLElement>('[data-conversation-view-key]')].find(node=>node.getBoundingClientRect().bottom>top);
    const key=element?.dataset.conversationViewKey;
    const item=reader.pages.flatMap(page=>page.items).find(item=>item.key===key);
    if(item&&element)viewAnchor={key:item.key,order:item.order,offset:element.getBoundingClientRect().top-top,following:!manualReader&&withTheNewestLineBeforeTheWrite&&!latestPending,content:textPresentations.capture(item.key,thread.getBoundingClientRect())};
  }

  function onThreadScroll(): void {
    const thread = threadElement;
    if (thread === null || correctingRetirement || !canMeasure() || !placed() || latestIntent?.cause === 'restoration-fallback') return;
    takeUpwardScroll(thread);
    if (conversationMotion(thread).active(positionMotion)) return;
    const geometry = threadGeometry(thread, reservedSpaceElement);
    if (!geometry.hasShape()) return;
    // Native anchoring can scroll before ResizeObserver. Only a real downward
    // move on an unchanged layout can restore follow, before answer room retires.
    if (thread.clientHeight !== navigationHeight || Math.abs(geometry.baseHeight() - navigationBase) > .01) invalidateReturn();
    const movedDown = navigationPending !== null && navigationPending !== 'up' && thread.scrollTop - navigationTop >= .5;
    if (movedDown && !manualReader) {
      clearArrivalTravel();
      holdReaderPosition(thread);
    }
    const returning = movedDown && reservedSpacePixels === 0;
    if (manualReader) retireReplySpace(thread);
    takeTheReading(geometry.read(reservedSpacePixels));
    if (returning && manualReader && actualNewestIsHeld()
      && Math.abs(thread.scrollTop - Math.max(0, geometry.newestLineScrollTop(newestLineBottomPixels))) <= 1) {
      manualReader = false;
      retirementOwner = null;
      withTheNewestLineBeforeTheWrite = true;
    } else if (!manualReader && !pinOwnsThePosition(thread)) {
      // A scroll while the pin holds a send says nothing about the reader.
      // A scroll the layout made (native anchoring, a clamp as the thread shrank) keeps a
      // reader who was with the newest line there; the next layout pass puts it back in view.
      const keptByLayout = newestLineOutOfSight && withTheNewestLineBeforeTheWrite && layoutMovedTheNewestLine(thread);
      withTheNewestLineBeforeTheWrite = !newestLineOutOfSight || keptByLayout;
      if (keptByLayout) requestReconciliation();
    }
    noteFollowShape(thread);
    rememberNavigationPosition(thread);
    saveLogicalAnchor(thread);
  }

  function isCurrentLatest(intent: typeof latestIntent): boolean {
    return intent !== null && latestIntent === intent && !disposed &&
      intent.generation === generation && intent.reader === reader &&
      !intent.controller?.signal.aborted && intent.gesture === gestureGeneration && !hasUnplacedAcceptedSend() &&
      (intent.cause !== 'restoration-fallback' || intent.attempt === (reader?.restorationAttempt ?? 0));
  }

  function hasUnplacedAcceptedSend(): boolean {
    if (outgoingMessages.some(message => (homeHasTheSend(message) || isSending(message)) && !message.restored && !settledMessageIds.has(message.messageId))) return true;
    return [...(contentElement?.querySelectorAll<HTMLElement>(PLACEABLE_SEND) ?? [])]
      .some(element => !settledMessageIds.has(element.dataset.conversationOutgoing!) &&
        !outgoingMessages.some(message => message.messageId === element.dataset.conversationOutgoing && message.restored));
  }

  async function jumpToTheNewestLine(button: HTMLButtonElement | null, cause: LatestPlacementIntent<ConversationViewReader>['cause'] = 'latest', attempt: number | null = null): Promise<void> {
    navigationPending = null;
    latestIntent?.controller?.abort();
    retirementOwner = null;
    cancelLatestRecovery();
    // Keep the last visible address until this Latest operation actually lands.
    // A reader replacement cancels an unfinished click and restores that address.
    // An unfulfilled restoration destination is explicitly abandoned by Latest.
    const abandonUnfulfilledAnchor = reader !== null && reader.restorationOutcome !== 'idle';
    cancelTextRestoration();
    if (abandonUnfulfilledAnchor) viewAnchor = null;
    resetEntryWait();
    if (cause === 'restoration-fallback') {
      // A thread still hidden stays hidden until it stands at the newest line.
      entryPresentationPending = !placementReady;
      setThreadPlacedState(placementReady ? 'placed' : 'recovering');
    } else {
      setThreadPlacedState('placed');
      entryPresentationPending = false;
    }
    heldSent = null;
    clearArrivalTravel();
    if (newestPlacementMessageId !== null) settledMessageIds.add(newestPlacementMessageId);
    if (sentMessageToPlace !== null) settledMessageIds.add(sentMessageToPlace);
    if (placement) placement.cancelled = true;
    placement = null;
    sentMessageToPlace = null;
    newestPlacementMessageId = null;
    recoveryToPlace = null;
    if (threadElement) conversationMotion(threadElement).cancel(positionMotion);
    if (cause === 'restoration-fallback') {
      viewAnchor = null;
      pendingPresentationTarget = null;
      answerRoomMessageId = null;
      reservedSpacePixels = 0;
      withTheNewestLineBeforeTheWrite = false;
    }
    const intent: LatestPlacementIntent<ConversationViewReader> = {
      reader, generation, cause, attempt, gesture: gestureGeneration,
      controller: new AbortController(),
      admitted: reader === null,
      focusButton: button
    };
    latestIntent = intent;
    latestPending = true;
    if (intent.reader !== null) {
      const admitted = cause === 'restoration-fallback' && intent.controller !== null
        ? await intent.reader.loadLatest({kind:'restoration-fallback', signal:intent.controller.signal, isCurrent:() => isCurrentLatest(intent)})
        : await intent.reader.load({kind:"timeline",key:null},null,"older",true, {kind:'restoration-fallback',signal:intent.controller!.signal,isCurrent:() => isCurrentLatest(intent)});
      if (!isCurrentLatest(intent)) return;
      if (!admitted) {
        latestIntent = null;
        latestPending = false;
        if (cause === 'restoration-fallback' && !placementReady) {
          // The newest page did not come. A hidden thread opens at the end of what it holds.
          setThreadPlacedState('unplaced');
        } else if (cause === 'restoration-fallback') {
          entryPresentationPending = false;
        }
        requestReconciliation();
        return;
      }
      intent.admitted = true;
    }
    if (!isCurrentLatest(intent)) return;
    requestReconciliation();
  }

  function onFocusIn(event: FocusEvent): void {
    const intent = latestIntent;
    if (intent !== null && event.target !== intent.focusButton && event.target !== document.body) {
      intent.focusButton = null;
    }
  }

  function restoredAnchorElement(thread: HTMLDivElement): HTMLElement | null {
    if (viewAnchor === null || viewAnchor.following) return null;
    const nodes = [...thread.querySelectorAll<HTMLElement>('[data-conversation-view-key]')];
    const exact = nodes.find(node => node.dataset.conversationViewKey === viewAnchor?.key);
    if (exact) return exact;
    if (viewAnchor.content) return null;
    const items = reader?.pages.flatMap(page => page.items) ?? [];
    const candidates = nodes.map(node => ({node,item:items.find(item => item.key === node.dataset.conversationViewKey)}))
      .filter(candidate => candidate.item !== undefined)
      .sort((a,b) => a.item!.order.sequence-b.item!.order.sequence || a.item!.order.slot-b.item!.order.slot);
    const next = candidates.find(candidate => candidate.item!.order.sequence >= viewAnchor!.order.sequence);
    return next?.node ?? candidates.at(-1)?.node ?? null;
  }

  /** Readiness belongs to a projected wrapper or a direct row-backed presentation root. */
  function presentationRoots(thread: HTMLDivElement): HTMLElement[] {
    const roots = reader !== null
      ? [...thread.querySelectorAll<HTMLElement>('[data-conversation-view-key]')]
      : [...(contentElement?.querySelector<HTMLElement>(':scope > [data-conversation-transcript]')?.children ?? [])]
        .filter((node): node is HTMLElement => node instanceof HTMLElement);
    return roots.filter(node => node.getBoundingClientRect().height > 0);
  }

  /** Released previews keep their height but do not load until they approach the reader. */
  function restorationPresentationReady(thread: HTMLDivElement): boolean {
    if (contentElement === null) return false;
    const viewport = thread.getBoundingClientRect();
    for (const released of contentElement.querySelectorAll<HTMLElement>('[data-visible-content-state="released"]')) {
      const bounds = released.getBoundingClientRect();
      if (bounds.bottom > viewport.top && bounds.top < viewport.bottom) return false;
    }
    return presentationReady(contentElement);
  }

  /** An open waits for its visible tail, but never beyond ENTRY_PRESENTATION_WAIT_MS. */
  let entryWaitDeadline: number | null = null;
  let entryWaitTimer: ReturnType<typeof setTimeout> | null = null;
  const entryDemands = new Map<HTMLElement, () => void>();
  function resetEntryWait(): void {
    if (entryWaitTimer !== null) clearTimeout(entryWaitTimer);
    entryWaitTimer = null;
    entryWaitDeadline = null;
    for (const release of entryDemands.values()) release();
    entryDemands.clear();
  }
  function entryWaitExpired(): boolean {
    const now = performance.now();
    if (entryWaitDeadline === null) {
      entryWaitDeadline = now + ENTRY_PRESENTATION_WAIT_MS;
      entryWaitTimer = setTimeout(() => { entryWaitTimer = null; requestReconciliation(); }, ENTRY_PRESENTATION_WAIT_MS);
    }
    return now >= entryWaitDeadline;
  }

  /** Every row from the top of the view to the end has finished presenting, so nothing in
   * the tail can grow once the thread is shown. A held body in view is asked for now, so it
   * parses or loads while the thread is still hidden instead of after its first frame. */
  function visibleTailReady(thread: HTMLDivElement): boolean {
    const box = thread.getBoundingClientRect();
    // While the dock opens, the thread grows on toward the height it lands at, at most the
    // screen. The tail is what it will show then, so nothing in it loads after the reveal.
    const viewport = dockIsOpening(thread) ? { top: Math.min(box.top, box.bottom - window.innerHeight), bottom: box.bottom } : box;
    const roots = reader !== null
      ? [...thread.querySelectorAll<HTMLElement>('[data-conversation-view-key]')]
      : [...(contentElement?.querySelector<HTMLElement>(':scope > [data-conversation-transcript]')?.children ?? [])]
        .filter((node): node is HTMLElement => node instanceof HTMLElement);
    // A message row always draws. Held messages with no drawn row are not rendered yet.
    if (reader !== null && roots.length === 0 && reader.pages.some(page => page.items.some(isMessageRow))) return false;
    let ready = true;
    for (const root of roots) {
      // A row of no height at the end (live output before its first text) is still in the tail.
      if (root.getBoundingClientRect().bottom < viewport.top) continue;
      if (!presentationReady(root) || [root, ...root.querySelectorAll<HTMLElement>('[data-visible-content-restoring]')]
        .some(node => node.hasAttribute('data-visible-content-restoring') && node.closest('[data-visible-content-state="released"], [data-visible-content-state="retained"]') === null)) ready = false;
    }
    for (const held of contentElement?.querySelectorAll<HTMLElement>('[data-visible-content-state="released"]') ?? []) {
      const bounds = held.getBoundingClientRect();
      if (bounds.bottom <= viewport.top || bounds.top >= viewport.bottom || entryDemands.has(held)) continue;
      entryDemands.set(held, demandVisibleContent(held, () => held));
      ready = false;
    }
    return ready;
  }

  /** The scroller reaches past the column by its scrollbar's width. Measured before every
   * placement, so the line wraps an open is placed with are the ones it is shown with. */
  function measureScrollbarGutter(thread: HTMLDivElement): void {
    const gutter = `${Math.max(0, thread.offsetWidth - thread.clientWidth)}px`;
    if (thread.style.getPropertyValue("--cv-scrollbar-gutter") !== gutter) thread.style.setProperty("--cv-scrollbar-gutter", gutter);
  }

  function landTheOpen(thread: HTMLDivElement): void {
    if(textRestoration?.anchor.content && alignSavedText(thread)) return;
    if(viewAnchor!==null&&!viewAnchor.following){
      const element=restoredAnchorElement(thread);
      if(element){place(thread,{kind:'kept',nowAt:element.getBoundingClientRect().top,wantedAt:thread.getBoundingClientRect().top+viewAnchor.offset});return;}
    }
    place(thread, { kind: 'newest' });
  }

  /** All causes retain their intent until one pass settles the latest DOM. */
  function requestReconciliation(): void {
    dirty = true;
    if (queued || !canMeasure()) return;
    queued = true;
    const startedIn = generation;
    void reconcileTheThread(startedIn);
  }

  async function reconcileTheThread(startedIn: number): Promise<void> {
    try {
      while (dirty && startedIn === generation && canMeasure()) {
        // Keep this pass associated with the click that requested it, including
        // both layout waits and the later focus handoff.
        const intent = latestIntent;
        const gesture = gestureGeneration;
        let followingMore = false;
        let provisionalNewest = false;
        // A tall send let go: its answer starts below the view, so the thread moves there once.
        let answerBelowTheView = false;
        // Svelte and managed Markdown finish their DOM writes before the reading.
        await tick();
        if (startedIn !== generation || gesture !== gestureGeneration || !canMeasure()) return;
        if (intent !== latestIntent) {
          dirty = true;
          continue;
        }
        const thread = threadElement;
        if (thread === null || !threadGeometry(thread, reservedSpaceElement).hasShape()) {
          // The first nonzero observation resumes this work without a microtask loop.
          dirty = false;
          return;
        }
        dirty = false;
        measureScrollbarGutter(thread);

        let geometry = threadGeometry(thread, reservedSpaceElement);
        tailGap = geometry.gap();
        takeTheReading(geometry.read(reservedSpacePixels));

        for (const key of arrivingMessages.keys()) {
          const message = [...thread.querySelectorAll<HTMLElement>('[data-conversation-view-key], [data-conversation-source-key]')].find(node => node.dataset.conversationViewKey === key || node.dataset.conversationSourceKey === key);
          if (message === undefined) arrivingMessages.delete(key);
          else if (presentationReady(message)) pendingFullMessageKey = key;
        }
        // A send in flight or accepted creates the send placement, so the answer room is built
        // in the frame the bubble appears. A bubble that failed or came back from a reload is recovery.
        for (const message of outgoingMessages) {
          if (message.restored) settledMessageIds.add(message.messageId);
        }
        const recovery = [...thread.querySelectorAll<HTMLElement>('[data-conversation-outgoing]:not([data-conversation-accepted="true"]):not([data-conversation-sending="true"])')]
          .filter(element => !settledMessageIds.has(element.dataset.conversationOutgoing!) && !recoverySeen.has(element.dataset.conversationOutgoing!)).at(-1);
        if (recovery && presentationReady(recovery)) {
          recoveryToPlace = recovery.dataset.conversationOutgoing!;
          recoverySeen.add(recoveryToPlace);
        }
        const accepted = [...thread.querySelectorAll<HTMLElement>(PLACEABLE_SEND)]
          .filter(element => !settledMessageIds.has(element.dataset.conversationOutgoing!)).at(-1);
        if (accepted === undefined) pin = null;
        else supersedeRestorationWithAcceptedSend();
        const waitingForTheDock = accepted !== undefined && dockIsOpening(thread);
        if (accepted !== undefined && presentationReady(accepted) && !waitingForTheDock) {
          const id = accepted.dataset.conversationOutgoing!;
          if (placement?.destination !== 'sent' || placement.messageId !== id) {
            if (placement) placement.cancelled = true;
            placement = threadPlacement(reader, 'sent', id);
          }
          sentMessageToPlace = id;
          recoveryToPlace = null;
          newestPlacementMessageId = id;
          answerRoomMessageId = id;
          retainedTopInset = SENT_MESSAGE_TOP_GAP_PIXELS;
          tailGap = geometry.gap();
          reservedSpacePixels = geometry.answerRoomPixels(accepted);
          const wrapper = accepted.closest<HTMLElement>('[data-conversation-view-key]');
          heldSent = { messageId: id, displayKey: wrapper?.dataset.conversationDisplayKey ?? null, rowKey: wrapper?.dataset.conversationViewKey ?? null, roomed: heldSent?.messageId === id && heldSent.roomed || reservedSpacePixels > 0 };
          liveArrivalPixels = 0;
        } else if (waitingForTheDock) {
          // The earlier send's room is not this send's room. Drop it now, so the thread ends at
          // this message while the pane grows. The room for this send is built at the dock's end.
          if (pin?.messageId !== accepted!.dataset.conversationOutgoing) reservedSpacePixels = 0;
          heldSent = null;
          answerRoomMessageId = null;
          retainedTopInset = null;
          liveArrivalPixels = 0;
          withTheNewestLineBeforeTheWrite = true;
        } else if (answerRoomMessageId !== null) {
          const asking = heldSentElement(thread) ?? geometry.sentMessage(answerRoomMessageId);
          if (asking !== null) {
            reservedSpacePixels = geometry.answerRoomPixels(asking);
            if (reservedSpacePixels > 0 && heldSent !== null) { heldSent.roomed = true; liveArrivalPixels = 0; pendingFullMessageKey = null; arrivingMessages.clear(); }
            // The send lets go when its answer has filled the room. A message that never had room
            // stays at the top, through its status change, until what came after it has drawn.
            const after = heldSent !== null && !heldSent.roomed ? geometry.rowAfter(asking) : null;
            if (reservedSpacePixels === 0 && heldSent !== null && sentMessageToPlace === null
              && (heldSent.roomed || after !== null && presentationReady(after))) {
              answerBelowTheView = !heldSent.roomed;
              heldSent = null;
              answerRoomMessageId = null;
              withTheNewestLineBeforeTheWrite = true;
            }
          }
        }

        if (manualReader) retireReplySpace(thread);
        // Space is part of layout. Place only after its final DOM height is present.
        await tick();
        if (startedIn !== generation || gesture !== gestureGeneration || !canMeasure() || thread !== threadElement) return;
        if (intent !== latestIntent) {
          dirty = true;
          continue;
        }
        geometry = threadGeometry(thread, reservedSpaceElement);
        if (!geometry.hasShape()) return;
        takeTheReading(geometry.read(reservedSpacePixels));

        // Recovery owns an explicit newest destination. It never uses opening's
        // old row offset, even while newest content is pending.
        if (intent?.cause === 'restoration-fallback' && isCurrentLatest(intent) && !intent.admitted) return;
        if (opening() || !manualReader && reader?.entryPhase === 'placing') {
          if (reader !== null && reader.pages.length === 0 && (reader.status === null || reader.loading)) return;
          const targetKey = viewAnchor && !viewAnchor.following ? viewAnchor.key : null;
          if (viewAnchor !== null && !viewAnchor.following) {
            const held = restoredAnchorElement(thread);
            if (held) {
              // This provisional hidden position gives lazy content near the held
              // line a chance to hydrate before the final placement is revealed.
              landTheOpen(thread);
            }
            if (textRestoration?.anchor.content) {
              if (!alignSavedText(thread)) return;
            } else if (!restorationPresentationReady(thread)) return;
          }
          if (targetKey === null) landTheOpen(thread);
          const destination = presentationRoots(thread).at(-1) ?? contentElement ?? thread;
          const target = (targetKey === null ? destination : restoredAnchorElement(thread) ?? undefined);
          if (target === undefined) return;
          const restoringAnchor = viewAnchor !== null && !viewAnchor.following;
          if (!restoringAnchor && !visibleTailReady(thread)) {
            if (targetKey !== null) return;
            // The tail is still presenting. Stay hidden until it is done. Only a body that
            // outlasts the wait is shown at the provisional newest position, which is
            // already applied, and placed again once it presents.
            if (!entryWaitExpired()) return;
            provisionalNewest = true;
            pendingPresentationTarget = target;
          } else pendingPresentationTarget = null;
          // Position while hidden, then let active lazy blocks finish their own presentation.
          await tick();
          if (startedIn !== generation || !canMeasure() || thread !== threadElement) return;
          if (!provisionalNewest && !restoringAnchor) {
            // The tail is read where the open lands. Its rows can have changed during the tick.
            landTheOpen(thread);
            if (!visibleTailReady(thread)) { entryWaitExpired(); return; }
          }
          geometry = threadGeometry(thread, reservedSpaceElement);
          takeTheReading(geometry.read(reservedSpacePixels));
        }

        if (reader?.entryPhase === 'placing') {
          // Reader input can end automatic entry before presentation settles.
          if (!manualReader) landTheOpen(thread);
          reader.finishEntry();
        } else if (opening()) {
          landTheOpen(thread);
        } else if (waitingForTheDock) {
          // The send is placed when the dock ends. Until then the pin keeps it where it showed,
          // and removing the old room must not move it.
          place(thread);
        } else if (latestPending && isCurrentLatest(intent) && intent?.admitted) {
          retirementOwner = intent;
          // The newest line, within the content: the room under an earlier send drains as the
          // thread arrives. The destination is read every frame, so the top inset that the
          // drain gives back moves it with the content.
          const latest: ThreadTarget = { kind: 'newest', clearOfTheRoom: true };
          let completed = true;
          if (intent.cause === 'restoration-fallback') {
            // A failed restoration is not a journey the reader asked for: it lands at once.
            place(thread, latest);
            retireReplySpace(thread, true, true);
          } else completed = await move(thread, () => resolveTarget(thread, latest), {
            current: () => isCurrentLatest(intent) && retirementOwner === intent,
            afterFrame: () => retireReplySpace(thread, true, true),
          });
          if (!completed || !isCurrentLatest(intent) || thread !== threadElement) return;
          // Each frame drained only range that its intended position no longer needs.
          // The arrival position fits the real bottom without an intermediate clamp.
          await tick();
          if (!isCurrentLatest(intent) || thread !== threadElement) return;
          geometry = threadGeometry(thread, reservedSpaceElement);
          takeTheReading(geometry.read(reservedSpacePixels));
          if (intent.cause === 'restoration-fallback') {
            await tick();
            if (!isCurrentLatest(intent) || thread !== threadElement || !canMeasure()) return;
            // Reveal readable newest content without reviving the saved text
            // demand. Retain recovery until the final row finishes presentation.
            // Existing layout notifications resume placement after body release.
            geometry = threadGeometry(thread, reservedSpaceElement);
            takeTheReading(geometry.read(reservedSpacePixels));
            if (!isCurrentLatest(intent)) return;
            place(thread, { kind: 'newest' });
          }
        } else if (recoveryToPlace !== null) {
          if (textRestoration !== null) { cancelTextRestoration(); viewAnchor = null; }
          recoveryToPlace = null;
          heldSent = null;
          answerRoomMessageId = null;
          reservedSpacePixels = 0;
          await tick();
          if (startedIn !== generation || gesture !== gestureGeneration) return;
          geometry = threadGeometry(thread, reservedSpaceElement);
          takeTheReading(geometry.read(reservedSpacePixels));
          await move(thread, () => resolveTarget(thread, { kind: 'newest' }));
        } else if (sentMessageToPlace !== null && currentPlacement(placement, reader)) {
          const sent = heldSentElement(thread);
          if (sent === null || !presentationReady(sent)) return;
          const completed = await slideTheSent(thread, sent);
          if (!completed || startedIn !== generation || gesture !== gestureGeneration) return;
          settledMessageIds.add(sentMessageToPlace);
          placement = null;
          place(thread);
        } else if (heldSent !== null) {
          const sent = heldSentElement(thread);
          if (sent) place(thread, { kind: 'sent', message: sent });
        } else if (answerBelowTheView && !latestPending) {
          // This move is the answer's arrival, so the arrival does not move the thread again.
          arrivingMessages.clear();
          pendingFullMessageKey = null;
          await move(thread, () => resolveTarget(thread, { kind: 'newest' }));
        } else if (pendingFullMessageKey !== null && withTheNewestLineBeforeTheWrite && !latestPending) {
          const key = pendingFullMessageKey;
          const message = [...thread.querySelectorAll<HTMLElement>('[data-conversation-view-key], [data-conversation-source-key]')].find(node => node.dataset.conversationViewKey === key || node.dataset.conversationSourceKey === key);
          if (message === undefined || !presentationReady(message)) return;
          pendingFullMessageKey = null;
          arrivingMessages.delete(key);
          await move(thread, () => resolveTarget(thread, { kind: 'newest' }));
        } else if (arrivingMessages.size > 0 && pendingFullMessageKey === null) {
          // An admitted new message still owns its presentation transaction.
          return;
        } else if (withTheNewestLineBeforeTheWrite && !latestPending) {
          const wanted = geometry.newestLineScrollTop(newestLineBottomPixels);
          const distance = wanted - thread.scrollTop;
          if (streamTravelFits(distance, liveArrivalPixels)) {
            const last = contentElement?.lastElementChild;
            const line = last ? Number.parseFloat(getComputedStyle(last).lineHeight) : 24;
            const step = Math.min(distance, Number.isFinite(line) && line > 0 ? line : 24);
            const before = thread.scrollTop;
            // One line toward the newest line, never past it.
            await move(thread, () => Math.min(resolveTarget(thread, { kind: 'newest' }), before + step), { followsReplyLine: true });
            const moved = Math.max(0, thread.scrollTop - before);
            liveArrivalPixels = moved < 0.5 ? 0 : Math.max(0, liveArrivalPixels - moved);
            const remaining = threadGeometry(thread, reservedSpaceElement).read(reservedSpacePixels).newestLineBottomPixels;
            if (streamTravelFits(geometry.newestLineScrollTop(remaining) - thread.scrollTop, liveArrivalPixels)) {
              dirty = true;
              followingMore = true;
            } else liveArrivalPixels = 0;
          } else {
            liveArrivalPixels = 0;
            place(thread, { kind: 'newest' });
          }
        }
        if (startedIn !== generation || gesture !== gestureGeneration || thread !== threadElement) return;
        if (!provisionalNewest && reader?.restorationOutcome === 'pending') {
          // Settle the attempt before its final exact-address proof. Keep the
          // transcript hidden until the original address fits final geometry.
          const entryReader = reader;
          const operation = textRestoration;
          reader.settleTextRestoration();
          await tick();
          if (startedIn !== generation || gesture !== gestureGeneration || thread !== threadElement || reader !== entryReader || operation !== textRestoration || intent !== latestIntent) return;
          let finalReady: boolean;
          if (operation?.anchor.content) finalReady = alignSavedText(thread);
          else {
            landTheOpen(thread);
            finalReady = restorationPresentationReady(thread);
          }
          if (!finalReady) {
            const anchor = entryReader.restorationAnchor;
            if (anchor && entryReader.restorationOutcome === 'idle') entryReader.failTextRestoration(anchor.key);
            releaseTextRestoration(operation);
            fallBackRestoration();
            return;
          }
          geometry = threadGeometry(thread, reservedSpaceElement);
          takeTheReading(geometry.read(reservedSpacePixels));
        }
        if (textRestoration?.anchor.content && opening() && !alignSavedText(thread)) {
          if (reader?.restorationOutcome === 'idle') reader.failTextRestoration(textRestoration.anchor.key);
          releaseTextRestoration(textRestoration);
          fallBackRestoration();
          return;
        }
        // A hidden failed restoration is shown at the newest line once its tail has presented.
        if (!placementReady && intent?.cause === 'restoration-fallback' && isCurrentLatest(intent)
          && !visibleTailReady(thread) && !entryWaitExpired()) return;
        setThreadPlacedState(provisionalNewest ? 'provisional' : 'placed');
        entryPresentationPending = provisionalNewest || pendingPresentationTarget !== null && thread.contains(pendingPresentationTarget) && !presentationReady(pendingPresentationTarget);
        if (!entryPresentationPending) pendingPresentationTarget = null;
        if (!provisionalNewest && placement?.destination === 'entry') placement = null;
        if (!provisionalNewest) {
          reader?.settleTextRestoration();
          releaseTextRestoration(textRestoration);
          stopRestorationWait();
          resetEntryWait();
        }
        if (sentMessageToPlace !== null && settledMessageIds.has(sentMessageToPlace)) sentMessageToPlace = null;
        else if (sentMessageToPlace !== null) dirty = true;
        takeTheReading(geometry.read(reservedSpacePixels));
        newestLineOutOfSight = !geometry.newestLineIsInSight(newestLineBottomPixels) && !followingMore;
        newestLineBelowTheView = geometry.newestLineIsBelowTheView(newestLineBottomPixels) && !followingMore;
        newestLineFarBelow = geometry.newestLineIsFarBelow(newestLineBottomPixels) && !followingMore;
        const finalRow = presentationRoots(thread).at(-1) ?? contentElement ?? thread;
        const latestPresented = intent?.cause !== 'restoration-fallback' || presentationReady(finalRow);
        const latestPlaced = latestPending && isCurrentLatest(intent) && intent?.admitted && actualNewestIsHeld()
          && reservedSpacePixels === 0 && Math.abs(thread.scrollTop - Math.max(0, geometry.newestLineScrollTop(newestLineBottomPixels))) <= 1
          && !newestLineOutOfSight && latestPresented;
        if (latestPlaced) { latestPending = false; manualReader = false; retirementOwner = null; }
        withTheNewestLineBeforeTheWrite = !manualReader && (followingMore || !newestLineOutOfSight) && !latestPending && heldSent === null;
        noteFollowShape(thread);
        saveLogicalAnchor(thread);
        if (latestPlaced && intent !== null) {
          // Wait for Latest to leave the DOM before returning the keyboard to the thread.
          await tick();
          if (startedIn !== generation || !isCurrentLatest(intent) || thread !== threadElement) return;
          const focusButton = intent.focusButton;
          if (focusButton !== null &&
              (document.activeElement === focusButton || document.activeElement === document.body)) {
            thread.focus({ preventScroll: true });
          }
          latestIntent = null;
        }
      }
    } finally {
      queued = false;
      if (dirty && canMeasure()) requestReconciliation();
    }
  }

  $effect.pre(() => {
    const wanted = conversationId;
    const wantedReader = reader;
    untrack(() => {
      if (conversationOnScreen === wanted && readerOnScreen === wantedReader) return;
      cancelLatestRecovery();
      generation += 1;
      stopRestorationWait();
      releaseTextRestoration(textRestoration);
      const anchor = wantedReader?.restorationAnchor ?? viewAnchor;
      textRestoration = anchor && !anchor.following ? {reader:wantedReader, anchor:copyViewReaderAnchor(anchor), attempt:wantedReader?.restorationAttempt ?? 0, demand:null, unsubscribe:null} : null;
      if (threadElement) conversationMotion(threadElement).cancel(positionMotion);
      if (placement) placement.cancelled = true;
      placement = threadPlacement(wantedReader, 'entry');
      readerOnScreen = wantedReader;
      setThreadPlacedState('unplaced');
      entryPresentationPending = true;
      pendingPresentationTarget = null;
      resetEntryWait();
      liveArrivalPixels = 0;
      streamWrites.clear();
      arrivingMessages.clear();
      pendingFullMessageKey = null;
      newestMessageSequence = 0;
      noteMessageArrivals();
      heldSent = null;
      manualReader = anchor !== null && !anchor.following;
      retirementOwner = null;
      navigationPending = null;
      retainedTopInset = null;
      reservedSpacePixels = 0;
      answerRoomMessageId = null;
      sentMessageToPlace = null;
      newestPlacementMessageId = null;
      recoveryToPlace = null;
      withTheNewestLineBeforeTheWrite = viewAnchor === null || viewAnchor.following;
      latestPending = false;
      latestIntent = null;
      if (conversationOnScreen !== wanted) {
        conversationOnScreen = wanted;
        settledMessageIds = new Set();
        recoverySeen.clear();
        newestPlacementMessageId = null;
        reservedSpacePixels = 0;
        answerRoomMessageId = null;
        sentMessageToPlace = null;
        withTheNewestLineBeforeTheWrite = true;
      }
      syncRestorationWait();
      requestReconciliation();
    });
  });

  /** Read the thread as it is now, before this update is written into it. */
  $effect.pre(() => {
    rows;
    reader?.revision;
    reader?.entryPhase;
    reader?.restoring;
    reader?.restorationOutcome;
    const attempt = reader?.restorationAttempt ?? 0;
    untrack(() => {
      if (textRestoration && textRestoration.attempt !== attempt) {
        generation += 1;
        releaseTextRestoration(textRestoration);
        const anchor = reader?.restorationAnchor ?? textRestoration.anchor;
        textRestoration = {...textRestoration, anchor:copyViewReaderAnchor(anchor), attempt, demand:null, unsubscribe:null};
        viewAnchor = copyViewReaderAnchor(anchor);
        setThreadPlacedState('unplaced');
      }
      if (reader?.restorationOutcome === 'failed' || reader?.restorationOutcome === 'unavailable') fallBackRestoration();
      syncRestorationWait();
    });
    visibleRows;
    ownerReadThroughSequence;
    lens;
    outgoingMessages;
    threadElement;
    untrack(() => {
      const thread = threadElement;
      if (hasUnplacedAcceptedSend()) supersedeRestorationWithAcceptedSend();
      if (!manualReader && thread !== null && canMeasure() && !opening() && !(latestPending && latestIntent?.cause === 'restoration-fallback') && heldSent === null && streamWrites.size === 0 && liveArrivalPixels === 0 && !conversationMotion(thread).active(positionMotion)) {
        // Measured before the write, unless only the layout has moved the newest line
        // since the reader was last seen with it.
        withTheNewestLineBeforeTheWrite = withTheNewestLine(thread) || withTheNewestLineBeforeTheWrite && layoutMovedTheNewestLine(thread);
        noteFollowShape(thread);
      }
      noteMessageArrivals();
      requestReconciliation();
    });
  });

  $effect.pre(() => {
    const wanted = conversationState;
    untrack(() => {
      const previous = stateOnScreen;
      const moved = stateHasBeenDrawn && previous !== wanted;
      stateHasBeenDrawn = true;
      stateOnScreen = wanted;
      syncRestorationWait();
      if (!moved) return;
      // Changing height is not a reason to move the thread. Only coming back from
      // rest is, because the thread was not there to be read a moment ago.
      if (previous === "rest" && wanted !== "rest") {
        // Opening from the dock is an explicit open, and every explicit open lands at the
        // newest line. A place the reader scrolled up to before docking is dropped.
        if (textRestoration !== null) cancelTextRestoration();
        if (viewAnchor !== null && !viewAnchor.following) viewAnchor = null;
        manualReader = false;
        retirementOwner = null;
        navigationPending = null;
        withTheNewestLineBeforeTheWrite = true;
        if (answerRoomMessageId === null && heldSent === null) {
          reservedSpacePixels = 0;
          retainedTopInset = null;
        }
        // The thread was not drawn at rest, so it is shown only once it is placed.
        setThreadPlacedState('unplaced');
        entryPresentationPending = true;
        resetEntryWait();
        // Reading far back can have let go of the newest page. Fetch it while still hidden.
        if (reader !== null && reader.transcript && reader.pages.length > 0 && !actualNewestIsHeld())
          void jumpToTheNewestLine(null, 'restoration-fallback', reader.restorationAttempt);
      }
      requestReconciliation();
    });
  });

  $effect(() => {
    const thread = threadElement;
    const content = contentElement;
    if (thread === null || content === null) return;
    previousThreadHeight = thread.clientHeight;
    thread.addEventListener('conversation-text-presentation', onTextPresentation);
    // The dock marks its host only after its first measure, which can come after this thread
    // mounts. The event bubbles, so the thread hears the host that holds it, whenever it was marked.
    const onDockTransitionEnd = (event: Event): void => {
      if (!(event.target instanceof Node) || !event.target.contains(thread)) return;
      requestReconciliation();
    };
    window.addEventListener(DOCK_TRANSITION_END, onDockTransitionEnd);
    const stopFollowing = conversationMotion(thread).following(keys => {
      if (!canMeasure()) return;
      const height = thread.clientHeight;
      const difference = previousThreadHeight - height;
      if (difference !== 0) invalidateReturn();
      previousThreadHeight = height;
      if (keys.includes(positionMotion)) return;
      // Size writes run first in the shared frame, so the thread is placed on this frame's layout.
      place(thread);
    });
    const observer = new ResizeObserver(() => {
      invalidateReturn();
      // The composer can resize between the slide's frame and paint.
      if (!canMeasure()) { dirty = true; return; }
      place(thread);
      requestReconciliation();
    });
    const acceptanceObserver = new MutationObserver(() => {
      if (hasUnplacedAcceptedSend()) supersedeRestorationWithAcceptedSend();
      place(thread);
      requestReconciliation();
    });
    acceptanceObserver.observe(content, {subtree:true, childList:true, attributes:true, attributeFilter:["data-conversation-accepted", "data-conversation-sending", "aria-busy", "data-markdown-rendering", "data-visible-content-state", "data-visible-content-restoring"]});
    observer.observe(thread);
    observer.observe(content);
    return () => { thread.removeEventListener('conversation-text-presentation', onTextPresentation); window.removeEventListener(DOCK_TRANSITION_END, onDockTransitionEnd); observer.disconnect(); acceptanceObserver.disconnect(); stopFollowing(); conversationMotion(thread).cancel(positionMotion); };
  });

  onMount(() => {
    const onVisible = (): void => {
      syncRestorationWait();
      if (document.visibilityState === "visible" && dirty) requestReconciliation();
    };
    document.addEventListener("visibilitychange", onVisible);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      disposed = true;
      resetEntryWait();
      cancelLatestRecovery();
      stopRestorationWait();
      releaseTextRestoration(textRestoration);
      generation += 1;
      document.removeEventListener("visibilitychange", onVisible);
      document.removeEventListener("focusin", onFocusIn);
    };
  });

  // One column. The scroller keeps a stable gutter for its scrollbar, which would pull every
  // line of the transcript in from the column's right edge by the scrollbar's width while the
  // header, the asks and the composer reach it. The scroller instead reaches past the column
  // by exactly that width, measured, so its content box is the column itself and the scrollbar
  // stands just outside it.
  $effect(() => {
    const thread = threadElement;
    if (thread === null) return;
    const measure = (): void => measureScrollbarGutter(thread);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(thread);
    return () => observer.disconnect();
  });

  // The jump is drawn by the pane, straddling the composer's top edge. It shows while the newest
  // content is below the view and the reader has moved off it. While the thread follows new
  // output the following steps trail the arriving lines, so that gap does not show it. It also
  // shows while newer history is not loaded yet, or a jump is under way.
  const jumpShown = $derived((newestLineFarBelow && manualReader) || newerHistory || newerThanUnplacedAnchor || latestPending);
  $effect(() => {
    jump = jumpShown
      ? { label: belowCount > 0 ? `${belowCount} new ${belowCount === 1 ? "message" : "messages"}` : "Jump to latest",
          go: (button) => void jumpToTheNewestLine(button) }
      : null;
  });
</script>

<div class="chat-thread-shell">
  <!-- A reachable reading region, so the keyboard can scroll it. -->
  <!-- The keyboard region keeps native scrolling and only cancels automatic travel. -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
  <div
    class="chat-thread"
    style:padding-top={retainedTopInset !== null ? `${retainedTopInset}px` : undefined}
    data-conversation-thread
    data-conversation-placement-ready={placementReady}
    data-conversation-position-owner={latestPending ? "latest" : manualReader ? "manual" : heldSent !== null ? "sent" : "following"}
    role="region"
    aria-label="Conversation"
    tabindex="0"
    bind:this={threadElement}
    onloadcapture={() => { invalidateReturn(); requestReconciliation(); }}
    onscroll={(event) => { atTheTop = event.currentTarget.scrollTop <= 0.5; onThreadScroll(); }}
    onscrollend={() => { navigationPending = null; }}
    onwheel={(event) => stopAutomaticTravel(event.deltaY < 0 ? 'up' : 'down')}
    ontouchmove={() => stopAutomaticTravel('either')}
    onpointerdown={(event) => { if (event.target === event.currentTarget) stopAutomaticTravel('either'); }}
    onkeydown={(event) => {
      if (["ArrowUp", "PageUp", "Home"].includes(event.key)) stopAutomaticTravel('up');
      else if (["ArrowDown", "PageDown", "End"].includes(event.key)) stopAutomaticTravel('down');
      else if (event.key === " ") stopAutomaticTravel(event.shiftKey ? 'up' : 'down');
    }}
    data-at-top={atTheTop ? "true" : "false"}
    data-more-below={newestLineBelowTheView || newerHistory ? "true" : "false"}
  >
    <div class="chat-thread-content" data-conversation-content bind:this={contentElement}>
    {#if emptyState && rows.length === 0 && outgoingMessages.length === 0}
      {@render emptyState()}
    {/if}
    {#if reader!==null}
      <ProjectedTranscript {activityUncertain} {destinationName} {reader} {models} {ownSenderLabel} {outgoingMessages} {withdrawnDisplayIds} {onStopDrawingMessage} {onSendAgain}/>
    {:else}
    <ConversationTranscript
      {rows}
      {visibleRows}
      {lens}
      {models}
      {ownSenderLabel}
      {activityUncertain}
      {destinationName}
      {conversationId}
      {outgoingMessages}
      {onStopDrawingMessage}
      {onSendAgain}
    />
    {/if}
    </div>
    {#if reservedSpacePixels > 0}
      <div
        class="c2-reserved"
        data-conversation-reserved-space
        bind:this={reservedSpaceElement}
        style:height={`${reservedSpacePixels}px`}
        style:margin-top={`${-tailGap}px`}
        aria-hidden="true"
      ></div>
    {/if}
  </div>
</div>

<style>
  /* The thread's edges. The header above is a solid canvas: while anything is scrolled up under
     it, the thread fades in over 40px from the header's bottom edge, so a line or a card edge
     passing under it is drawn out softly, never sliced and never ruled off. At the top there is
     nothing beyond the edge and it stands sharp. At the bottom, only while newer content is
     below the view, the last 16px above the composer dissolve. The thread reaches over its
     scrollbar's gutter so the column's text stays put (the gutter is measured into
     --cv-scrollbar-gutter). It also reaches 8px past each side of the column and pads the same
     back, because a row's hover fill stands that far outside the column and the thread cuts
     what is outside itself. */
  .chat-thread {
    margin-inline: calc(-1 * var(--cv-s2)) calc(-1 * (var(--cv-s2) + var(--cv-scrollbar-gutter, 0px)));
    padding-inline: var(--cv-s2);
  }
  /* Fade just the edges over the canvas. A full-thread mask recomposites the
     whole transcript on every frame of a 12px spinner. */
  .chat-thread-shell::before, .chat-thread-shell::after {
    position: absolute;
    inset-inline: calc(-1 * var(--cv-s2));
    z-index: 1;
    pointer-events: none;
  }
  .chat-thread-shell:has(> .chat-thread[data-at-top="false"])::before {
    content: "";
    top: 0;
    /* An opening dock has no fade at 60px and the whole fade at 160px. */
    height: clamp(0px, 40% - 24px, 40px);
    background: linear-gradient(to bottom, var(--cv-canvas), color-mix(in srgb, var(--cv-canvas) 65%, transparent) 40%, transparent);
  }
  .chat-thread-shell:has(> .chat-thread[data-more-below="true"])::after {
    content: "";
    bottom: 0;
    height: 16px;
    background: linear-gradient(to top, var(--cv-canvas), transparent);
  }
  /* An empty conversation takes the whole view, so its one line stands in the middle. */
  .chat-thread-content:has(> :global([data-conversation-empty])) { flex: 1 0 auto; justify-content: center; }
  /* Answer room is not content and never shrinks to make room for content. The browser keeps
     the reader's place when history arrives above them; nothing here competes with it. */
  .c2-reserved { flex: none; overflow-anchor: none; }
</style>
