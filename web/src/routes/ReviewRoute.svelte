<script lang="ts">
  import { untrack, setContext } from "svelte";
  import { createQueries, createQuery } from "@tanstack/svelte-query";
  import type { ViewerTarget } from "../lib/filePreview";
  import { createArtifactOnThePage } from "../lib/artifactOnThePage.svelte";
  import { viewerFades } from "../lib/artifactViewer.svelte";
  import ArtifactPreview from "../components/ArtifactPreview.svelte";
  import { navigationWorkingAgentCount, reviewProposalIdentity } from "../lib/navigation/presentation";
  import { navigationApplication } from "../lib/navigation/application.svelte";
  import { workspaceAddress } from "../lib/workspaceAddress";
  import type { NavigationReviewItem as ReviewItem, ReviewAskItem, ReviewMessageItem } from "../lib/types";
  import ResourceState from "../components/ResourceState.svelte";
  import ReviewTicketCard from "../components/ReviewTicketCard.svelte";
  import ReviewProposalCard from "../components/ReviewProposalCard.svelte";
  import ReviewMessageCard from "../components/ReviewMessageCard.svelte";
  import ReviewAskCard from "../components/ReviewAskCard.svelte";
  import ReviewFinalState from "../components/ReviewFinalState.svelte";
  import ReviewProposalRead from "../components/ReviewProposalRead.svelte";
  import ReviewDeck from "../components/ReviewDeck.svelte";
  import ReviewCount from "../components/ReviewCount.svelte";
  import ReviewFinalSquare from "../components/ReviewFinalSquare.svelte";
  import { seamColourOf } from "../lib/avatars/avatars.svelte";
  import { colourStep, reviewSeams, type ReviewSeamView } from "../lib/stage/seams";
  import { Deck, DECK_CONTEXT, FINAL_VIEW, deckLayerIn, deckLayerOut, deckPartOut } from "../lib/review/deckMotion";
  import { reviewMessageHref } from "../lib/review/messages";
  import { reviewAskHref } from "../lib/review/asks";
  import { NEW_RETURN_LABEL, SKIPPED_RETURN_LABEL } from "../lib/review/return";
  import { askKey, itemKey, projectWebReviewQueue, skipShownByQueue, skipTargetShown, type WebReviewCard } from "../lib/review/queue";
  import { reviewSkips } from "../lib/review/skipStore.svelte";
  import { reviewMessages, reviewQuestion } from "../lib/review/prepare";
  import { queries } from "../lib/queryCatalogue";
  import { queryClient } from "../lib/queryClient";
  import { REVIEW_PASS_CONTEXT, REVIEW_PLACE_CONTEXT, reviewPlaceFacts, reviewPlaceOwner, type ReviewPassAction } from "../lib/review/pass";
  import { chooseShown, reconcileShown, sameShown, type ReviewShown } from "../lib/review/shown";
  import type { ReviewSummary } from "../lib/navigation/contracts";
  import { registerShortcut } from "../lib/keyboard/layer.svelte";
  import { isTextBox, shortcutCaps, type ShortcutId } from "../lib/keyboard/shortcuts";
  import { isPageBox, pageBox } from "../lib/keyboard/pageBox";

  let { selection }: { selection: number } = $props();

  /** How long the next card's note is awaited after a decision made from the note. */
  const NOTE_FOLLOW_WAIT_MS = 3000;

  // Single server-owned Review queue, kept live by the shared change signal and revision check.
  const reviewQueueQuery = createQuery(() => queries.reviewQueue());

  // Cards skipped on this visit. They stay hidden until the next pass starts.
  let skippedInVisit = $state<Record<string, boolean>>({});
  // Which pass this is, and for the skipped pass, the cards it holds. The set stays as it was when the pass began.
  let pass = $state<'new' | 'skipped'>('new');
  let passKeys = $state<ReadonlySet<string>>(new Set());

  // Local optimistic masks so handled items leave at once while the server refresh catches up.
  let decidedProposals = $state<Record<string, boolean>>({});
  let answeredAsks = $state<Record<string, boolean>>({});
  let readMessages = $state<Record<string, number>>({});
  let busyConversations = $state<Record<string, boolean>>({});
  // The newest message each message card on screen showed. Skip and the bar under a file act
  // only on what the card showed, though the queue can already hold a newer message.
  let shownThrough = $state<Record<string, number>>({});
  function messageShown(conversationId: string, through: number | null): void {
    if (through === null) {
      if (conversationId in shownThrough) shownThrough = Object.fromEntries(Object.entries(shownThrough).filter(([id]) => id !== conversationId));
    } else if (shownThrough[conversationId] !== through) shownThrough = { ...shownThrough, [conversationId]: through };
  }

  let screenElement = $state<HTMLElement | null>(null);
  let returning = $state(false);
  let returnError = $state<unknown>(null);
  let chiefMessageBusy = $state(false);

  const skipScope = $derived(reviewQueueQuery.data?.available ? reviewQueueQuery.data.installation_id : null);
  $effect(() => {
    if (skipScope !== null) untrack(() => reviewSkips.flush(skipScope));
  });
  const pendingSkips = $derived(reviewSkips.mask(skipScope));
  $effect(() => {
    const queue = reviewQueueQuery.data;
    if (skipScope !== null && queue?.available)
      untrack(() => reviewSkips.settle(skipScope, (skip) => skipShownByQueue(queue, skip)));
  });

  const projected = $derived(
    projectWebReviewQueue(reviewQueueQuery.data, {
      decidedProposals,
      readMessages,
      answeredAsks,
      pendingSkips,
    }),
  );

  const cards = $derived(projected.cards);
  const cardsByKey = $derived(new Map(cards.map((card) => [card.key, card])));
  // The working count is global and lives on the navigation stream. It shows only while that stream is current.
  const navigation = navigationApplication();
  const runningWorkerCount = $derived(navigationWorkingAgentCount(navigation?.selectors.effective));

  // Query has finished its first read (whether available, empty, or unavailable).
  const queueLoaded = $derived(!reviewQueueQuery.isPending);
  // A cached queue keeps the open card and file in place, but cannot confirm the counts after a failed read.
  const queueAvailable = $derived(projected.available);
  const finalSummary = $derived<ReviewSummary | null>(reviewQueueQuery.isError ? null : projected.summary);

  // The deck: the one thing on screen moves out and the next moves in. See lib/review/deckMotion.
  const deck = new Deck();
  setContext(DECK_CONTEXT, deck);
  let deckItemElement = $state<HTMLElement | null>(null);
  let finalPage = $state<HTMLElement | null>(null);
  let layerElement = $state<HTMLElement | null>(null);
  let coverEpoch = $state(0);
  let layerOpening = $state(0);

  /** Not part of this pass: skipped in this visit, or in the wrong pass. */
  function hidden(card: WebReviewCard): boolean {
    if (skippedInVisit[card.key]) return true;
    if (pass === 'skipped') return !passKeys.has(card.key);
    return card.skipped;
  }

  function messagesOf(item: ReviewItem): ReviewMessageItem[] {
    return item.review_item_type === 'message' ? [item] : item.review_item_type === 'ticket' ? item.messages : [];
  }

  function readAhead(item: ReviewItem): Promise<unknown> {
    const ask = item.review_item_type === 'ticket' ? item.ask : item.review_item_type === 'ask' ? item : null;
    return Promise.allSettled([
      ...(item.review_item_type === 'ticket' && item.proposal ? [queryClient.fetchQuery(queries.reviewProposal(item.proposal))] : []),
      ...messagesOf(item).map((message) => queryClient.fetchQuery(reviewMessages(message))),
      ...(ask ? [queryClient.fetchQuery(reviewQuestion(ask))] : []),
    ]);
  }

  function conversationsOf(item: ReviewItem | null): string[] {
    if (!item) return [];
    return item.review_item_type === 'ask'
      ? [item.conversation_id]
      : [...messagesOf(item).map((message) => message.conversation_id), ...(item.review_item_type === 'ticket' && item.ask ? [item.ask.conversation_id] : [])];
  }

  // Review opens on its summary. Only a pass selection starts the queue.
  let shown = $state.raw<ReviewShown>({ kind: 'end' });
  $effect(() => {
    void selection;
    shown = { kind: 'end' };
    returnError = null;
  });
  // The card a file is fading back to, while it holds still (see afterTheFile).
  let landingCard = $state.raw<ReviewItem | null>(null);
  const landing = $derived(landingCard !== null);

  const currentCard = $derived.by<WebReviewCard | null>(() => {
    if (!queueAvailable || shown.kind !== 'card') return null;
    return cardsByKey.get(shown.key) ?? null;
  });
  const currentItem = $derived<ReviewItem | null>(landingCard ?? currentCard?.item ?? null);
  const messageBusy = $derived(conversationsOf(currentItem).some((id) => busyConversations[id]));
  const showFinal = $derived(queueLoaded && (shown.kind === 'end' || !queueAvailable));

  const passActionDisabled = $derived(returning || (showFinal ? chiefMessageBusy : messageBusy));
  const reviewNew = $derived<ReviewPassAction | null>(finalSummary?.new && (showFinal || pass === 'skipped')
    ? { label: NEW_RETURN_LABEL, phoneLabel: 'New', shortcut: 'reviewNew', run: () => void startPass('new'), disabled: passActionDisabled }
    : null);
  const reviewSkipped = $derived<ReviewPassAction | null>(finalSummary?.skipped && (showFinal || pass === 'new')
    ? { label: SKIPPED_RETURN_LABEL, shortcut: 'reviewSkipped', run: () => void startPass('skipped'), disabled: passActionDisabled }
    : null);
  setContext(REVIEW_PASS_CONTEXT, {
    action: () => pass === 'skipped' ? reviewNew : reviewSkipped && finalSummary && {
      ...reviewSkipped, label: `${reviewSkipped.label} (${finalSummary.skipped})`, phoneLabel: `Skipped ${finalSummary.skipped}`,
    },
  });

  const waitingCards = $derived(cards.filter((card) => !hidden(card)));
  // The same oldest eligible card that chooseShown will select. Keep the proposal
  // observed across the handoff so its revision stays live and mount reuses the read.
  const nextItem = $derived.by(() => {
    if (!currentCard) return;
    const next = chooseShown(choiceQueue(), currentCard.key);
    return next.kind === 'card' ? cardsByKey.get(next.key)?.item : undefined;
  });
  const proposals = $derived([currentItem, nextItem].flatMap(item =>
    item?.review_item_type === 'ticket' && item.proposal ? [item.proposal] : []));
  createQueries(() => ({ queries: (nextItem ? messagesOf(nextItem) : []).map(reviewMessages) }));
  createQueries(() => {
    const ask = nextItem?.review_item_type === 'ticket' ? nextItem.ask : nextItem?.review_item_type === 'ask' ? nextItem : null;
    return { queries: (ask ? [ask] : []).map(reviewQuestion) };
  });

  // The top line's place: the shown card's owner, and "Review" on the final page.
  const placeFacts = $derived(reviewPlaceFacts(showFinal ? null : currentItem,
    navigation?.selectors.effective ? navigation.presentationFor(navigation.selectors.effective).ticketMastheadsById : undefined));
  const placeOwner = $derived(reviewPlaceOwner(showFinal ? null : currentItem,
    navigation?.selectors.effective ? navigation.presentationFor(navigation.selectors.effective).ticketMastheadsById : undefined));
  setContext(REVIEW_PLACE_CONTEXT, { facts: () => placeFacts, owner: () => placeOwner });

  function choiceQueue() {
    return {
      waiting: cards.filter((card) => !hidden(card)),
      keyOf: (card: WebReviewCard) => card.key,
      lastWindow: true,
    };
  }

  function chooseNext(leaving: string): void {
    if (shown.kind === 'card' && shown.key === leaving) shown = chooseShown(choiceQueue(), leaving);
  }

  // Reconcile shown card against the server queue. A card that left the server queue (read,
  // decided, answered, settled, backlogged, or deleted elsewhere) leaves immediately.
  $effect(() => {
    if (!queueLoaded || returning || landingCard) return;
    if (!queueAvailable) {
      if (shown.kind !== 'end') untrack(() => { shown = { kind: 'end' }; });
      return;
    }
    const now = shown;
    const next = reconcileShown(now, choiceQueue(), (key) => cardsByKey.has(key));
    if (!sameShown(now, next)) untrack(() => { shown = next; });
  });

  /** Start a pass over the new cards or over the skipped ones. */
  async function startPass(next: 'new' | 'skipped'): Promise<void> {
    if (returning) return;
    returning = true;
    returnError = null;
    const selectedAt = selection;
    try {
      const result = await reviewQueueQuery.refetch();
      if (selection !== selectedAt) return;
      if (result.error) throw result.error;
      const fresh = projectWebReviewQueue(result.data, {
        decidedProposals,
        readMessages,
        answeredAsks,
        pendingSkips,
      });
      if (!fresh.available) throw new Error('Review queue is unavailable');
      pass = next;
      passKeys = next === 'skipped' ? new Set(fresh.cards.filter((card) => card.skipped).map((card) => card.key)) : new Set();
      skippedInVisit = {};
      const waiting = fresh.cards.filter((card) => (next === 'skipped' ? passKeys.has(card.key) : !card.skipped));
      const first = chooseShown({ waiting, keyOf: (card) => card.key, lastWindow: true }, null);
      // Every later card is read while the card before it shows. The first one is read here, so
      // it too arrives with what it shows and does not grow while it fades in.
      const firstItem = first.kind === 'card' ? waiting.find((card) => card.key === first.key)?.item : undefined;
      if (firstItem) await readAhead(firstItem);
      if (selection !== selectedAt) return;
      shown = first;
    } catch (error) {
      if (selection === selectedAt) returnError = error;
    } finally {
      returning = false;
    }
  }

  // A decision, reply or Skip made under a file. The file fades back to the card first and the
  // card holds still for a moment, so the reader sees what they decided on.
  async function afterTheFile(apply: () => void, phoneExit: 'left' | 'drop'): Promise<void> {
    if (!heldFile) { apply(); return; }
    if (!viewerFades() || !currentItem) { deck.layerExit = phoneExit; void artifact.close(); apply(); return; }
    landingCard = currentItem;
    try {
      await artifact.close();
      const hold = getComputedStyle(document.documentElement).getPropertyValue('--motion-fast').trim();
      await new Promise((resolve) => setTimeout(resolve, (parseFloat(hold) || 0) * (hold.endsWith('ms') ? 1 : 1000)));
    } finally {
      landingCard = null;
      apply();
    }
  }

  function skip(item: ReviewItem): void {
    if (messageBusy || landing) return;
    const key = itemKey(item);
    const card = cardsByKey.get(key);
    // Taken at the press: closing a file mounts the card again, and it reads its messages anew.
    const target = card ? skipTargetShown(card.skipTarget, shownThrough) : null;
    void afterTheFile(() => {
      if (skipScope !== null && target) reviewSkips.skip(skipScope, target);
      skippedInVisit = { ...skippedInVisit, [key]: true };
      chooseNext(key);
    }, 'left');
  }

  function openTicket(item: ReviewItem): void {
    if (messageBusy) return;
    window.location.hash =
      item.review_item_type === 'ticket'
        ? workspaceAddress({ kind: 'ticket', id: item.ticket_id })
        : item.review_item_type === 'ask'
          ? reviewAskHref(item)
          : reviewMessageHref(item);
  }

  function messageResolved(conversationId: string, through: number): void {
    const item = currentItem;
    const leaves =
      item?.review_item_type === 'message'
        ? item.conversation_id === conversationId
        : item?.review_item_type === 'ticket' &&
          !item.proposal &&
          !item.ask &&
          item.messages.every((message) => message.conversation_id === conversationId);
    void afterTheFile(() => {
      readMessages = { ...readMessages, [conversationId]: Math.max(through, readMessages[conversationId] ?? 0) };
      if (item && leaves) chooseNext(itemKey(item));
      busyConversations = { ...busyConversations, [conversationId]: false };
      void reviewQueueQuery.refetch();
    }, leaves ? 'left' : 'drop');
  }

  // Drop local optimistic masks once the server queue no longer holds the covered item.
  $effect(() => {
    const entries = reviewQueueQuery.data?.available ? reviewQueueQuery.data.entries : null;
    if (!entries) return;
    const heldMessages = new Set<string>();
    const heldAsks = new Set<string>();
    const heldProposals = new Set<string>();
    for (const entry of entries) {
      if (entry.kind === 'ticket') {
        if (entry.proposal) heldProposals.add(entry.proposal.identity);
        for (const message of entry.messages) heldMessages.add(message.conversation_id);
        if (entry.ask) heldAsks.add(askKey(entry.ask));
      } else {
        if (entry.message) heldMessages.add(entry.message.conversation_id);
        if (entry.ask) heldAsks.add(askKey(entry.ask));
      }
    }
    untrack(() => {
      if (Object.keys(readMessages).some((id) => !heldMessages.has(id)))
        readMessages = Object.fromEntries(Object.entries(readMessages).filter(([id]) => heldMessages.has(id)));
      if (Object.keys(answeredAsks).some((id) => !heldAsks.has(id)))
        answeredAsks = Object.fromEntries(Object.entries(answeredAsks).filter(([id]) => heldAsks.has(id)));
      if (Object.keys(decidedProposals).some((id) => !heldProposals.has(id)))
        decidedProposals = Object.fromEntries(Object.entries(decidedProposals).filter(([id]) => heldProposals.has(id)));
    });
  });

  function askResolved(ask: ReviewAskItem): void {
    const item = currentItem;
    const leaves =
      item?.review_item_type === 'ask'
        ? askKey(item) === askKey(ask)
        : item?.review_item_type === 'ticket' &&
          !item.proposal &&
          item.messages.length === 0 &&
          item.ask !== null &&
          askKey(item.ask) === askKey(ask);
    void afterTheFile(() => {
      answeredAsks = { ...answeredAsks, [askKey(ask)]: true };
      if (item && leaves) chooseNext(itemKey(item));
      busyConversations = { ...busyConversations, [ask.conversation_id]: false };
      void reviewQueueQuery.refetch();
    }, leaves ? 'left' : 'drop');
  }

  function messageBusyChanged(busy: boolean, conversationId: string): void {
    if (Boolean(busyConversations[conversationId]) !== busy)
      busyConversations = { ...busyConversations, [conversationId]: busy };
  }

  function proposalResolved(identity: string): void {
    const item = currentItem;
    void afterTheFile(() => {
      decidedProposals = { ...decidedProposals, [identity]: true };
      if (
        item?.review_item_type === 'ticket' &&
        item.proposal &&
        reviewProposalIdentity(item.proposal) === identity &&
        item.messages.length === 0 &&
        !item.ask
      )
        chooseNext(itemKey(item));
      void reviewQueueQuery.refetch();
    }, item?.review_item_type === 'ticket' && item.messages.length === 0 && !item.ask ? 'left' : 'drop');
  }

  let heldFile = $state<ViewerTarget | null>(null);
  const artifact = createArtifactOnThePage({
    shown: () => heldFile,
    keep: (file) => { heldFile = file; },
    conversationState: () => "rest",
    dismissConversation: () => undefined,
    root: () => screenElement,
  });
  let artifactCardKey: string | null = null;
  $effect(() => {
    const key = !showFinal && currentItem ? itemKey(currentItem) : null;
    const file = heldFile;
    untrack(() => {
      if (file && artifactCardKey !== null && key !== artifactCardKey) artifact.close();
      artifactCardKey = key;
    });
  });

  const viewKey = $derived(showFinal ? FINAL_VIEW : currentItem ? itemKey(currentItem) : 'none');
  const partsKey = $derived(
    currentItem?.review_item_type === 'ticket'
      ? JSON.stringify([Boolean(currentItem.proposal), currentItem.messages.map((message) => message.conversation_id), currentItem.ask?.conversation_id ?? null])
      : '',
  );
  let opened = $state(false);
  $effect.pre(() => { if (viewKey !== 'none') opened = true; });

  // Character (DESIGN.md): the count of cards left, top right; the seams show what is on screen
  // (lib/stage/seams.ts decides their colour, crossfade and pulse); the final page's
  // cut-out square lands with the page after a move within Review.
  // A fast return can overlap the last square's fade. Never resume that visit.
  const squareVisits = $derived(opened && showFinal ? [Symbol()] : []);
  const countLeft = $derived(showFinal || !currentCard ? null : waitingCards.length);
  const avatars = createQuery(() => queries.avatars());
  const reviewColour = $derived(seamColourOf(null, avatars.data));
  const light = $derived(reviewColour && colourStep(reviewColour, "light"));
  let moved = $state(false);
  let seenView: string | null = null;
  $effect(() => {
    const view = viewKey;
    if (!opened || view === 'none') return;
    const card = view === FINAL_VIEW ? undefined : cardsByKey.get(view);
    const seams: ReviewSeamView = view === FINAL_VIEW
      ? { final: finalSummary?.new ? "new" : "quiet" }
      : { card: view, colour: card ? seamColourOf(card.manager_id, avatars.data) : null };
    untrack(() => {
      reviewSeams.show(seams);
      if (seenView !== null && view !== seenView) moved = true;
      seenView = view;
    });
  });
  $effect(() => () => { reviewSeams.show(null); });
  $effect.pre(() => {
    const view = viewKey;
    if (!opened) return;
    void partsKey;
    void artifact.shown;
    untrack(() => deck.beforeChange(view, deckItemElement));
  });
  let wasCovered = false;
  $effect.pre(() => {
    const isCovered = Boolean(artifact.shown);
    untrack(() => {
      if (wasCovered && !isCovered) coverEpoch += 1;
      if (!wasCovered && isCovered) layerOpening += 1;
      wasCovered = isCovered;
    });
  });

  const barMessage = $derived.by(() => {
    if (!artifact.shown || !currentItem) return null;
    if (currentItem.review_item_type === 'message') return currentItem;
    if (currentItem.review_item_type === 'ask') return null;
    const origin = artifact.origin;
    const named = origin?.startsWith('message:')
      ? currentItem.messages.find((message) => `message:${message.conversation_id}` === origin)
      : undefined;
    if (named) return named;
    return currentItem.proposal || currentItem.ask ? null : currentItem.messages[0] ?? null;
  });

  function passShortcutAvailable(action: ReviewPassAction | null): boolean {
    return opened && (showFinal || currentItem !== null) && !landing && !artifact.shown && action !== null && !action.disabled;
  }

  // Review's keys (lib/keyboard/layer.svelte.ts): ⌘↩ approves (or sends a reply), ⇧⌘↩ sends it
  // back, S skips and O opens the Ticket. The ⌘ keys work from inside the note.
  function decisionScope(): Element | null | undefined {
    return artifact.shown && artifact.revealed && layerElement
      ? layerElement
      : screenElement?.querySelector("[data-deck-item]:not([data-deck-leaving])");
  }
  /** The decision a key means. From the page, it is the card's own: Approve, or a message's
   *  Send. From a note or a reply, it is the decision of the card that box belongs to. From any
   *  other text box (a title being renamed, an ask's own words), the key is the box's. */
  function decisionButton(kind: "approve" | "sendBack", from: Element | null): HTMLButtonElement | null {
    const item = currentItem;
    if (showFinal || landing || !item) return null;
    const scope = decisionScope();
    if (!scope) return null;
    let button: HTMLButtonElement | null;
    if (isPageBox(from)) {
      const card = from!.closest("[data-review-card]");
      if (!card || !scope.contains(card)) return null;
      button = card.querySelector<HTMLButtonElement>(kind === "sendBack" ? "[data-send-back]" : "[data-accept], [data-review-send]");
    } else if (isTextBox(from)) {
      return null;
    } else {
      const proposal = item.review_item_type === "ticket" && item.proposal;
      if (kind === "sendBack" && !proposal) return null;
      const selector = kind === "sendBack" ? "[data-review-card] [data-send-back]" : proposal ? "[data-review-card] [data-accept]" : "[data-review-card] [data-review-send]";
      button = scope.querySelector<HTMLButtonElement>(selector);
    }
    // While the stage picker is open, the keys are its own.
    if (scope.querySelector('[data-accept][aria-expanded="true"]')) return null;
    // The full-width viewer hides its decisions. A key must not activate a hidden button.
    if (artifact.shown && !button?.getClientRects().length) return null;
    return button && !button.disabled ? button : null;
  }

  // After a decision, focus stays where the owner decided from. Decided from the note, the next
  // card's note takes the caret. Focus moved anywhere but the note and the stage picker, or a
  // press outside the picker, means the page.
  let noteFollows = false;
  function decideWithKey(kind: "approve" | "sendBack", from: Element | null): void {
    const button = decisionButton(kind, from);
    if (!button) return;
    noteFollows = isPageBox(from);
    button.click();
  }
  $effect(() => {
    const view = viewKey;
    if (!noteFollows || view === 'none') return;
    if (view === FINAL_VIEW) { noteFollows = false; return; }
    const until = performance.now() + NOTE_FOLLOW_WAIT_MS;
    let frame = 0;
    const look = (): void => {
      const card = screenElement?.querySelector("[data-deck-item]:not([data-deck-leaving])");
      const box = card ? pageBox(card) : null;
      if (box) { noteFollows = false; box.focus({ preventScroll: true }); return; }
      if (performance.now() < until) frame = requestAnimationFrame(look);
    };
    frame = requestAnimationFrame(look);
    return () => cancelAnimationFrame(frame);
  });

  $effect(() => {
    const forgetNote = (event: Event): void => {
      const target = event.target instanceof Element ? event.target : null;
      if (event.type === "focusin" && isPageBox(target)) return;
      if (!target?.closest("[data-ceiling-picker-panel]")) noteFollows = false;
    };
    window.addEventListener("pointerdown", forgetNote, true);
    window.addEventListener("focusin", forgetNote, true);
    const stops = [
      registerShortcut({ id: "reviewNew", available: () => passShortcutAvailable(reviewNew), run: () => reviewNew?.run() }),
      registerShortcut({ id: "reviewSkipped", available: () => passShortcutAvailable(reviewSkipped), run: () => reviewSkipped?.run() }),
      registerShortcut({
        id: "approve",
        available: (from) => decisionButton("approve", from) !== null,
        label: () => currentItem?.review_item_type === "ticket" && currentItem.proposal ? "Approve" : "Send reply",
        detail: () => currentItem?.review_item_type === "ticket" ? currentItem.title : "",
        run: (from) => decideWithKey("approve", from),
      }),
      registerShortcut({ id: "sendBack", available: (from) => decisionButton("sendBack", from) !== null, run: (from) => decideWithKey("sendBack", from) }),
      registerShortcut({
        id: "skip",
        available: () => !showFinal && !landing && currentItem !== null,
        run: () => { noteFollows = false; if (currentItem) skip(currentItem); },
      }),
      registerShortcut({
        id: "openTicket",
        available: () => !showFinal && !landing && currentItem !== null,
        run: () => { if (currentItem) openTicket(currentItem); },
      }),
    ];
    return () => {
      window.removeEventListener("pointerdown", forgetNote, true);
      window.removeEventListener("focusin", forgetNote, true);
      for (const stop of stops) stop();
    };
  });
</script>

{#snippet keyHints(hints: [ShortcutId, string][])}
  <div class="review-keys">{#each hints as [id, words], index (id)}{#if index > 0}&nbsp;·&nbsp; {/if}{#each shortcutCaps(id) as cap (cap)}<kbd>{cap}</kbd>{/each}{words} {/each}</div>
{/snippet}

{#snippet messageKeys()}{@render keyHints([["approve", "send"], ["skip", "skip"], ["openTicket", "open"]])}{/snippet}

{#snippet askKeys()}{@render keyHints([["skip", "skip"], ["openTicket", "open"]])}{/snippet}

{#snippet proposalKeys(field: string)}
  {@render keyHints([["approve", "approve"], ...(field === "brief" ? [] : [["sendBack", "send back"] as [ShortcutId, string]]), ["skip", "skip"], ["openTicket", "open ticket"]])}
{/snippet}

{#snippet proposalCard(proposal: import("../lib/types").NavigationReviewProposalItem, composerOnly: boolean)}
  {@const identity = reviewProposalIdentity(proposal)}
  {#key identity}
    <ReviewProposalCard identity={proposal} embedded {composerOnly} ticketId={proposal.ticket_id} field={proposal.field}
      title={proposal.title} onResolved={() => proposalResolved(identity)} />
  {/key}
{/snippet}

<!-- The card's own controls, under an artifact opened from it. -->
{#snippet reviewBar()}
  {#if barMessage}
    {@const message = barMessage}
    {#key message.conversation_id}
      <ReviewMessageCard item={message} embedded replyOnly shownThrough={shownThrough[message.conversation_id]} onSkip={() => { if (currentItem) skip(currentItem); }}
        onResolved={through=>messageResolved(message.conversation_id,through)} onBusy={messageBusyChanged}/>
    {/key}
  {:else if currentItem?.review_item_type === "ticket" && currentItem.proposal}
    {@render proposalCard(currentItem.proposal, true)}
  {/if}
{/snippet}

<svelte:window onkeydown={artifact.closeOnEscape} />

{#each proposals as proposal (reviewProposalIdentity(proposal))}
  <ReviewProposalRead {proposal} />
{/each}

<div class="review-root" data-review-root>
  <div class="review-character" aria-hidden="true"
    style:--review-count-flash={light}
    style:--review-count-rest={reviewColour && colourStep(reviewColour, "deep")}>
    {#if opened}<ReviewCount left={countLeft} view={viewKey} />{/if}
    {#each squareVisits as visit (visit)}
      <ReviewFinalSquare animate={moved} avatars={avatars.data} {finalPage} />
    {/each}
  </div>
  <div class="review-scroll" data-deck-scroll data-page-scroll>
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <section class="review-screen" class:review-screen--final={showFinal} data-screen="review" inert={Boolean(artifact.shown && artifact.revealed) || landing} bind:this={screenElement} onclick={artifact.claimPress}>
      <ResourceState shape="block" layout={showFinal ? "fill" : "flow"} loading={!opened} hasData={opened} loadingText="Loading review...">
        {#if opened}
        <ReviewDeck {deck} view={viewKey} final={showFinal} bind:element={deckItemElement}>
          {#key coverEpoch}
          {#if showFinal}
            <ReviewFinalState bind:element={finalPage} summary={finalSummary} pending={reviewQueueQuery.isPending} {runningWorkerCount} {returnError} {reviewNew} {reviewSkipped} bind:messageBusy={chiefMessageBusy} />
          {:else if currentItem}
            {#if currentItem.review_item_type === "message"}
              {@const message = currentItem}
              {#key itemKey(message)}
                <ReviewMessageCard item={message} onSkip={()=>skip(message)} onResolved={through=>messageResolved(message.conversation_id,through)}
                  onShown={through=>messageShown(message.conversation_id,through)}
                  onBusy={messageBusyChanged} footer={messageKeys}/>
              {/key}
            {:else if currentItem.review_item_type === "ask"}
              {@const ask = currentItem}
              {#key itemKey(ask)}
                <ReviewAskCard item={ask} onSkip={()=>skip(ask)} onResolved={()=>askResolved(ask)}
                  onBusy={messageBusyChanged} footer={askKeys}/>
              {/key}
            {:else}
              {@const ticket = currentItem}
              {#key ticket.ticket_id}
                <ReviewTicketCard item={ticket} onSkip={()=>skip(ticket)} busy={messageBusy}>
                  {#if ticket.ask}
                    {@const ask = ticket.ask}
                    <div data-deck-part out:deckPartOut={{ deck }}>
                      {#key askKey(ask)}
                        <ReviewAskCard item={ask} embedded onSkip={()=>skip(ticket)} onResolved={()=>askResolved(ask)} onBusy={messageBusyChanged}/>
                      {/key}
                    </div>
                  {/if}
                  {#if ticket.proposal}
                    {@const proposal = ticket.proposal}
                    <div data-deck-part out:deckPartOut={{ deck }}>{@render proposalCard(proposal, false)}</div>
                  {/if}
                  <!-- A part that was read stays when a newer message waits: it reads again and shows it. -->
                  {#each ticket.messages as message (`${message.conversation_id}:${readMessages[message.conversation_id] ?? ""}`)}
                    <div data-deck-part out:deckPartOut={{ deck }}>
                      <ReviewMessageCard item={message} embedded onSkip={()=>skip(ticket)} onShown={through=>messageShown(message.conversation_id,through)}
                        onResolved={through=>messageResolved(message.conversation_id,through)} onBusy={messageBusyChanged}/>
                    </div>
                  {/each}
                  {#if ticket.proposal}{@render proposalKeys(ticket.proposal.field)}{:else if ticket.messages.length}{@render messageKeys()}{:else}{@render askKeys()}{/if}
                </ReviewTicketCard>
              {/key}
            {/if}
          {/if}
          {/key}
        </ReviewDeck>
        {/if}
      </ResourceState>
    </section>
  </div>
  {#key layerOpening}
  {#if artifact.shown && currentItem && !showFinal}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div class="review-layer" data-review-artifact data-deck-layer bind:this={layerElement}
      in:deckLayerIn={{ deck }} out:deckLayerOut={{ deck }} onoutroend={() => { deck.covering = false; }} onclick={artifact.claimPress}>
      <ArtifactPreview target={artifact.shown} reloadSignal={artifact.reloadSignal} bind:element={artifact.element}
        history={artifact.history} onRefresh={artifact.refresh} onClose={() => void artifact.close()} bar={reviewBar}
        revealed={artifact.revealed} onReveal={artifact.reveal} />
    </div>
  {/if}
  {/key}
</div>

<style>
  .review-root { position:relative; flex:1; min-height:0; display:flex; flex-direction:column; }
  .review-scroll { flex:1; min-height:0; display:flex; flex-direction:column; overflow-y:auto; }
  /* Behind the page (just over the panel's own fill), and cut by the panel's edges. A phone has
     no room for it. */
  .review-character { position:absolute; inset:0; z-index:-1; overflow:clip; pointer-events:none; }
  @media (max-width:720px) { .review-character { display:none; } }
  .review-scroll:has(:global([data-review-empty])) { container-type:size; }
  .review-screen--final { width:100%; min-height:0; padding:var(--page-top) 0 0; }
  .review-layer { position:absolute; inset:0; z-index:1; }
  .review-layer:has(> :global([data-artifact-waiting])) { pointer-events:none; }
</style>
