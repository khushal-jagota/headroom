<script lang="ts">
  import Button from "../components/Button.svelte";
  import { tick, onDestroy, untrack, setContext } from "svelte";
  import type { ManagedFileTarget } from "../lib/filePreview";
  import { createArtifactOnThePage } from "../lib/artifactOnThePage.svelte";
  import { viewerFades } from "../lib/artifactViewer.svelte";
  import ArtifactPreview from "../components/ArtifactPreview.svelte";
  import { navigationApplication } from "../lib/navigation/application.svelte";
  import { navigationWindow, reviewProposalIdentity } from "../lib/navigation/presentation";

  import { workspaceAddress } from "../lib/workspaceAddress";
  import type { NavigationReviewItem as ReviewItem, NavigationReviewTicketItem, ReviewAskItem, ReviewMessageItem } from "../lib/types";
  import { viewWindow } from "../lib/navigation/views/owner";
  import ResourceState from "../components/ResourceState.svelte";
  import ReviewTicketCard from "../components/ReviewTicketCard.svelte";
  import ReviewProposalCard from "../components/ReviewProposalCard.svelte";
  import ReviewMessageCard from "../components/ReviewMessageCard.svelte";
  import ReviewAskCard from "../components/ReviewAskCard.svelte";
  import ReviewFinalState from "../components/ReviewFinalState.svelte";
  import ReviewDeck from "../components/ReviewDeck.svelte";
  import { Deck, DECK_CONTEXT, FINAL_VIEW, deckLayerIn, deckLayerOut, deckPartOut } from "../lib/review/deckMotion";
  import { reviewMessageHref } from "../lib/review/messages";
  import { reviewAskHref } from "../lib/review/asks";
  import {reviewHistoryKey,currentReviewSummary,remainingReviewSummary,sameReviewHistory,NEW_RETURN_LABEL,SKIPPED_RETURN_LABEL,type ReviewSummaryState} from "../lib/review/return";
  import {applyingSkips,isSkipped,skipHistoryKeys,skipKey,unloadedSkipKeys} from "../lib/review/skips";
  import {reviewSkips} from "../lib/review/skipStore.svelte";
  import {createQuery} from "@tanstack/svelte-query";
  import {queries} from "../lib/queryCatalogue";
  import {REVIEW_PASS_CONTEXT,type ReviewPassAction} from "../lib/review/pass";
  import {createEntryCheck} from "../lib/review/entryCheck";
  import {chooseShown,reconcileShown,sameShown,type ReviewShown} from "../lib/review/shown";
  import type {ReviewHistoryKey,ReviewSummary} from "../lib/navigation/contracts";

  const navigation = (() => { const value = navigationApplication(); if (!value) throw new Error("Review requires the application navigation owner"); return value; })();
  let displayed = $state.raw<import("../lib/navigation/knowledge").EffectiveNavigationView | null>(null);
  $effect(() => { const view = navigation.selectors.effective; if (view) displayed = view; });
  let review = $derived(displayed ? navigation.presentationFor(displayed).review : null);

  let reviewAnchor=$state<string|null>(null);
  let queueWindow=$derived(navigationWindow(displayed?navigation.presentationFor(displayed):undefined,'review'));
  let reviewRequest=$state.raw(navigation.owner.getRequest());
  function updateReviewDemand():void {
    navigation.owner.setDemand('review',{
      review_skipped_keys:skippedHistory,review_priority_keys:returnCohort,
      review_conversation_ids:heldCard ? heldCard.review_item_type==='message' ? [heldCard.conversation_id] : heldCard.messages.map(message=>message.conversation_id) : [],
      windows:[viewWindow('review',null,tailLimit===null ? {anchor:reviewAnchor,limit:30} : {anchor:null,direction:'before',limit:tailLimit})]});
    reviewRequest=navigation.owner.getRequest();
  }
  $effect(()=>{try {updateReviewDemand();} catch(error) {
    // A refused continuation cannot reach another card or the terminal window.
    // Keep the complete history and expose the existing final-screen refusal.
    returnError=error;
    shown={kind:'end'};
  }});
  onDestroy(()=>navigation.owner.setDemand('review',undefined));
  // Cards skipped on this visit. They stay hidden until the visit ends, even if the card changes.
  let skipped = $state<Record<string, boolean>>({});
  // Cards the owner skipped on any device, kept by the server and the skip store. Review shows the
  // cards that are not skipped, and "Review skipped" shows these. A skip ends when its card changes.
  const skipScope=$derived(displayed?.publication.authority.permit.installation_id ?? null);
  const serverSkips=createQuery(()=>queries.reviewSkips());
  $effect(()=>{
    const scope=skipScope, entries=serverSkips.data?.entries, failed=serverSkips.isError;
    if(scope===null)return;
    untrack(()=>{ if(entries)reviewSkips.received(scope,entries); else if(failed)reviewSkips.unreadable(scope); });
  });
  const skips=$derived(reviewSkips.list(skipScope));
  // What the server counts as skipped: the skips that still apply to the cards the page has loaded.
  const loadedCards=$derived(reviewSkips.known(skipScope));
  let skippedHistory=$derived(skipHistoryKeys(applyingSkips(skips,[...loadedCards.values(),...(review?.items ?? [])])));
  // The skipped cards go last in the queue. Set when a pass starts and kept, so the order does not move while you review.
  let returnCohort=$state<ReviewHistoryKey[]>([]);
  // Skipped cards sit at the tail of the queue. A queue of many windows is read once from the tail, before the first
  // card shows, so that every skip is checked against its card. The skipped cohort is then fixed, and the order does not
  // move during the pass. A pass that starts later reads the tail again (see `startPass`).
  const TAIL_ROWS=60;
  let tailLimit=$state<number|null>(null);
  let settled=$state(false);
  const entryCheck=createEntryCheck({waitMs:3_000,knownCohort:()=>untrack(()=>skippedHistory),
    settle:cohort=>{returnCohort=cohort;tailLimit=null;settled=true;}});
  onDestroy(()=>entryCheck.dispose());
  $effect(()=>{
    // The skips are checked once the server's list is here, or could not be read.
    if(settled || skipScope===null || !review || !queueWindow || !reviewSkips.ready(skipScope))return;
    const stored=untrack(()=>skips);
    if(!Object.keys(stored).length){entryCheck.finish([]);return;}
    // Waiting for a queue read of this session is not worth a blank page for long: the check gives up after a while.
    entryCheck.started();
    if(!displayed?.runtimeCurrent || displayed.publication.view?.scopeGeneration!==navigation.owner.getRequest().scope_generation)return;
    untrack(()=>{
      if(tailLimit===null){
        reviewSkips.know(skipScope,review!.items);
        const unloaded=unloadedSkipKeys(stored,new Set(reviewSkips.known(skipScope).keys()));
        if(unloaded.length && queueWindow!.next){
          // Only the skipped cards that are not loaded go last, so the tail holds exactly those.
          returnCohort=unloaded;
          tailLimit=Math.min(unloaded.length,TAIL_ROWS);
          return;
        }
      } else if(queueWindow!.request.direction!=='before') return;
      else reviewSkips.know(skipScope,review!.items);
      // Every skip that can be checked has been. The cohort holds the skips that still apply.
      entryCheck.finish(skippedHistory);
    });
  });
  // Which pass this is, and for the skipped pass, the cards it holds. The set stays as it was when the pass began.
  let pass=$state<'new'|'skipped'>('new');
  let passKeys=$state<ReadonlySet<string>>(new Set());
  // The queue loads one window at a time. Each window is handed to the store, so the count knows every card the
  // page has loaded. The server removes the skips of cards that left the queue.
  $effect(()=>{
    const items=review?.items;
    if(!items || !displayed?.runtimeCurrent || skipScope===null || !queueWindow || !settled || queueWindow.request.direction==='before')return;
    untrack(()=>reviewSkips.know(skipScope,items));
  });
  // The note and edited text of the proposal on screen. The card and the bar under its
  // artifact are one decision, so they read and write the same draft.
  let proposalDraft=$state<{identity:string;text:string}|null>(null);
  // Proposals decided on this screen. The decided card leaves at once: the queue's own
  // refresh confirms it later, and nothing waits on that read.
  let decidedProposals=$state<Record<string,boolean>>({});
  // Asks answered on this screen: their conversation is hidden until the queue no longer holds it.
  let answeredAsks=$state<Record<string,boolean>>({});
  // Conversations answered or marked read on this screen, with the newest message the answer
  // covered. Like a decided proposal, the message leaves at once. A newer message in the same
  // conversation is not covered: it waits in the queue as new work.
  let readMessages=$state<Record<string,number>>({});
  // The route's own element. The approve shortcut's lookup is scoped to it, so a
  // card mounted by another screen at the same time can never be the one a Review
  // keystroke reaches.
  let screenElement = $state<HTMLElement | null>(null);
  // The other pass, offered in each card's top band. The count is the last known one, so it does not blink while a skip reaches the server.
  let lastSummary = $state.raw<ReviewSummary | null>(null);
  $effect(() => { if (finalSummaryState.kind==='known') lastSummary = finalSummaryState.summary; });
  const passAction = $derived.by((): ReviewPassAction | null => {
    const summary = lastSummary;
    if (!summary) return null;
    if (pass==='new') return summary.skipped>0 ? {label:`${SKIPPED_RETURN_LABEL} (${summary.skipped})`,run:()=>void startPass('skipped'),disabled:returning||messageBusy} : null;
    return summary.new>0 ? {label:NEW_RETURN_LABEL,run:()=>void startPass('new'),disabled:returning||messageBusy} : null;
  });
  setContext(REVIEW_PASS_CONTEXT, { action: () => passAction });
  // The deck: the one thing on screen moves out and the next moves in. See lib/review/deckMotion.
  const deck = new Deck();
  setContext(DECK_CONTEXT, deck);
  let rootElement = $state<HTMLElement | null>(null);
  let deckItemElement = $state<HTMLElement | null>(null);
  let layerElement = $state<HTMLElement | null>(null);
  // Closing an artifact draws its card again, so a note typed under the artifact is in it.
  let coverEpoch = $state(0);
  // Each opening of an artifact is its own layer, even when it comes while the last one is dropping.
  let layerOpening = $state(0);

  function itemKey(item: ReviewItem): string {
    return item.review_item_type === 'ticket' ? `ticket:${item.ticket_id}` : item.review_item_type === 'ask' ? `ask:${askKey(item)}` : `message:${item.conversation_id}`;
  }
  /** The card as the queue holds it. A skip remembers this, not a card shown with part of it already answered. */
  function queueItem(item: ReviewItem): ReviewItem {
    return (review?.items ?? []).find(candidate=>itemKey(candidate)===itemKey(item)) ?? item;
  }
  /** Not part of this pass: skipped on this visit, or, in the new pass, skipped before; in the skipped pass, not skipped when the pass began. */
  function hidden(item: ReviewItem): boolean {
    if(skipped[itemKey(item)])return true;
    if(pass==='skipped')return !passKeys.has(skipKey(reviewHistoryKey(item)));
    // Hidden cards are never chosen. The card on screen stays even when another tab skipped it:
    // whether it stays depends only on whether the queue still holds it (see lib/review/shown).
    return isSkipped(skips,queueItem(item));
  }
  /** One ask, not its conversation: a second ask in the same turn is a new card, not the answered one. */
  function askKey(ask: ReviewAskItem): string { return `${ask.conversation_id}:${ask.waiting_since}`; }
  /** The messages a card holds. A Manager's or the Chief's ask is a card of its own, with none. */
  function messagesOf(item: ReviewItem): ReviewMessageItem[] {
    return item.review_item_type === 'message' ? [item] : item.review_item_type === 'ticket' ? item.messages : [];
  }
  /** The conversations a card is waiting on, for its busy state. */
  function conversationsOf(item: ReviewItem | null): string[] {
    if (!item) return [];
    return item.review_item_type === 'ask' ? [item.conversation_id]
      : [...messagesOf(item).map(message=>message.conversation_id),...(item.review_item_type==='ticket' && item.ask ? [item.ask.conversation_id] : [])];
  }
  /** The item as this screen knows it: a proposal decided here is gone from its card, and a
   *  card with nothing left is gone from the queue. */
  function answered(message: ReviewMessageItem): boolean {
    const through=readMessages[message.conversation_id];
    return through!==undefined && (message.latest_sequence ?? through)<=through;
  }
  function undecided(item: ReviewItem): ReviewItem | null {
    if (item.review_item_type === 'message') return answered(item) ? null : item;
    if (item.review_item_type === 'ask') return answeredAsks[askKey(item)] ? null : item;
    const messages=item.messages.filter(message=>!answered(message));
    const proposal=item.proposal && !decidedProposals[reviewProposalIdentity(item.proposal)] ? item.proposal : null;
    const ask=item.ask && !answeredAsks[askKey(item.ask)] ? item.ask : null;
    if(!proposal && !messages.length && !ask)return null;
    return messages.length===item.messages.length && proposal===item.proposal && ask===item.ask ? item : {...item,proposal,messages,ask};
  }

  let items = $derived((queueWindow ? queueWindow.members.flatMap(key=>(review?.items ?? []).filter(item=>key.kind===(item.review_item_type === 'ticket' ? 'ticket' : 'address') && key.id===(item.review_item_type === 'ticket' ? item.ticket_id : item.address_id))) : review?.items ?? [])
    .map(undecided).filter((item): item is ReviewItem => item !== null));
  let runningWorkerCount = $derived(displayed?.runtimeCurrent ? review?.runningConversationCount ?? null : null);
  // The queue's count still holds what was answered on this screen until its refresh arrives.
  // The final screen must not say that something waits for it.
  let finalSummaryState = $derived.by((): ReviewSummaryState => {
    void reviewRequest;
    const answered=(review?.items ?? []).filter(item=>undecided(item)===null);
    const state=currentReviewSummary(displayed,navigation.owner.getRequest(),skippedHistory,answered.length,navigation.state.health!==null);
    if(state.kind!=='known')return state;
    const history=new Set(skippedHistory.map(key=>JSON.stringify(key)));
    const answeredSkipped=answered.filter(item=>history.has(JSON.stringify(reviewHistoryKey(item)))).length;
    return {kind:'known',summary:remainingReviewSummary(state.summary,answered.length-answeredSkipped,answeredSkipped)!};
  });
  // A summary from before the skip is wrong, so only a summary this page showed can stand in for a pending one.
  let shownSummary = $state.raw<ReviewSummary | null>(null);
  let returning = $state(false);
  let returnError = $state<unknown>(null);
  let finalSummary = $derived(finalSummaryState.kind==='known' ? finalSummaryState.summary : (finalSummaryState.kind==='pending' || returnError) ? shownSummary : null);
  let busyConversations = $state<Record<string,boolean>>({});
  // Keep a painted conversation through delivery uncertainty and its exit. Owner
  // state and canonical address still govern admission, even for a retained draft.
  let heldCard = $state<NavigationReviewTicketItem|ReviewMessageItem|null>(null);
  // What Review shows: a card, or the end screen. Only the owner's actions choose it, through
  // `chooseNext`. A queue change never does, except for a card that is gone (see lib/review/shown).
  let shown=$state.raw<ReviewShown>({kind:'choosing'});
  // The card a file is fading back to, while it holds still (see afterTheFile).
  let landingCard = $state.raw<ReviewItem | null>(null);
  let landing = $derived(landingCard !== null);
  function messageEligible(message:import('../lib/types').ReviewMessageItem):boolean {
    if(!displayed)return false;
    const presentation=navigation.presentationFor(displayed);
    const context=displayed.publication.view?.reviewContext?.find(row=>row.conversation_id===message.conversation_id);
    // New demand hands over atomically. Until its context arrives, the admitted
    // canonical address from the complete Review card remains authoritative.
    const canonicalId=context ? context.canonical_address_id
      : [...(presentation.addressesByConversation.get(message.conversation_id) ?? [])]
        .sort((a,b)=>Number(b.value.current)-Number(a.value.current) || (a.id<b.id ? -1 : a.id>b.id ? 1 : 0))[0]?.id;
    if((context || canonicalId!==undefined) && canonicalId!==message.address_id)return false;
    if(message.owner_kind==='ticket') {
      const owner=presentation.rawTicketsById.get(message.owner_id)?.value;
      return owner ? owner.stage!=='done' && !owner.is_backlogged : context===undefined;
    }
    if(message.owner_kind==='manager') {
      const owner=displayed.publication.records.find(record=>record.kind==='manager' && record.id===message.owner_id);
      return owner?.kind==='manager' ? !owner.value.settled : context===undefined;
    }
    return true;
  }
  // Not while the tail of the queue is on screen: it is read to check the skips, and no card of it is shown.
  let reviewReady = $derived(Boolean(review) && settled && queueWindow?.request.direction!=='before');
  let currentItem = $derived.by<ReviewItem | null>(() => {
    // The card a file is fading back to holds still, even when the queue's refresh after the
    // decision arrives first.
    if (landingCard) return landingCard;
    if (!reviewReady || shown.kind!=='card') return null;
    const key=shown.key;
    const current=items.find(item=>itemKey(item)===key) ?? null;
    if(heldCard && itemKey(heldCard)===key && !skipped[key]) {
      if(heldCard.review_item_type==='message') {
        if(messageEligible(heldCard))return current ?? heldCard;
      } else {
        const held=heldCard.messages.filter(messageEligible);
        if(held.length) {
          const fresh=current?.review_item_type==='ticket' ? current : null;
          return {...(fresh ?? heldCard),proposal:fresh?.proposal ?? null,ask:fresh?.ask ?? null,
            messages:[...(fresh?.messages ?? []),...held.filter(message=>!fresh?.messages.some(row=>row.conversation_id===message.conversation_id))]};
        }
      }
    }
    return current;
  });
  let messageBusy = $derived(conversationsOf(currentItem).some(id=>busyConversations[id]));
  // Only a completed last window can say that nothing waits. An exhausted intermediate window
  // keeps the existing pagination path, and loading never admits the final screen.
  let lastWindow = $derived(Boolean(reviewReady && displayed?.runtimeCurrent && queueWindow
    && queueWindow.request.anchor === reviewAnchor && !queueWindow.next));
  function choiceQueue() {
    return {waiting:items.filter(item=>!hidden(item)),keyOf:itemKey,lastWindow};
  }
  /** An action finished the card on screen, or started a pass: choose what shows next. */
  function chooseNext(leaving:string|null):void {
    shown=chooseShown(choiceQueue(),leaving);
  }
  let showFinal = $derived(shown.kind==='end');
  // A queue change: it makes a pending choice, and replaces a card that is gone. It never moves
  // the end screen or a card that is still in the queue. Only a current read of the window the
  // page asked for can say that a card is gone.
  $effect(() => {
    // While a pass starts, only the pass start chooses.
    if (!reviewReady || returning || landingCard) return;
    const current=Boolean(displayed?.runtimeCurrent && queueWindow?.request.anchor===reviewAnchor);
    const now=shown;
    if (now.kind==='card' && !current) return;
    const next=reconcileShown(now,choiceQueue(),()=>currentItem!==null);
    if (!sameShown(now,next)) untrack(()=>{ shown=next; });
  });
  $effect(() => {
    if (!showFinal) shownSummary = null;
    else if (finalSummaryState.kind==='known') shownSummary = finalSummaryState.summary;
  });
  $effect(()=>{
    if (!reviewReady || shown.kind!=='card') return;
    if(heldCard && itemKey(heldCard)!==shown.key)heldCard=null;
    if(!heldCard && currentItem && currentItem.review_item_type!=='ask' && (currentItem.review_item_type==='message' ? messageEligible(currentItem) : currentItem.messages.some(messageEligible)))heldCard=currentItem;
    else if(heldCard?.review_item_type==='ticket' && currentItem?.review_item_type==='ticket' && heldCard.ticket_id===currentItem.ticket_id
      && currentItem.messages.some(message=>!heldCard || heldCard.review_item_type!=='ticket' || !heldCard.messages.some(held=>held.conversation_id===message.conversation_id && held.address_id===message.address_id)))heldCard=currentItem;
    if(heldCard && !(heldCard.review_item_type==='message' ? messageEligible(heldCard) : heldCard.messages.some(messageEligible)))heldCard=null;
  });

  $effect(()=>{
    // While Review is choosing, a window that holds only hidden cards is passed over.
    const leaving=shown.kind==='choosing' ? shown.leaving ?? null : null;
    if(reviewReady && shown.kind==='choosing' && queueWindow?.next && items.length && items.every(item=>hidden(item) || itemKey(item)===leaving)) {
      reviewAnchor=queueWindow.next;
    }
  });

  /**
   * Checks every skipped card against the queue as it is now, as the page does at entry. A card may have changed
   * since. The final page stays on screen meanwhile. A queue of one window needs no tail read: its next read holds every card.
   */
  async function readTail(): Promise<void> {
    const count=Object.keys(skips).length;
    if(skipScope===null || !count || (displayed?.publication.view?.counts.review ?? 0)<=30)return;
    returnCohort=skipHistoryKeys(skips);
    tailLimit=Math.min(count,TAIL_ROWS);
    reviewAnchor=null;
    try {
      await tick();
      updateReviewDemand();
      await navigation.owner.recover();
      await tick();
      const request=navigation.owner.getRequest();
      if(displayed?.runtimeCurrent && displayed.publication.view?.scopeGeneration===request.scope_generation && queueWindow?.request.direction==='before' && review)
        reviewSkips.know(skipScope,review.items);
    } finally {
      tailLimit=null;
    }
  }

  /** Start a pass over the new cards or over the skipped ones. The skipped cards go last in the queue either way. */
  async function startPass(next: 'new' | 'skipped'): Promise<void> {
    if (returning) return;
    returning = true;
    returnError = null;
    const previous={pass,passKeys,returnCohort,reviewAnchor,skipped,heldCard};
    try {
      await readTail();
      pass = next;
      passKeys = new Set(skippedHistory.map(skipKey));
      returnCohort = [...skippedHistory];
      reviewAnchor = null;
      skipped = {};
      heldCard = null;
      // A pass started from a card leaves that card at once. A pass started from the end screen
      // keeps the end screen until the fresh read succeeds, even for an empty result.
      if (shown.kind !== 'end') {
        const first=chooseShown(choiceQueue());
        shown=first.kind==='end' ? {kind:'choosing'} : first;
      }
      // Let the reset window demand reach the owner before requesting a fresh view.
      await tick();
      updateReviewDemand();
      await navigation.owner.recover();
      await tick();
      const request=navigation.owner.getRequest();
      if (displayed?.runtimeCurrent && displayed.publication.view?.scopeGeneration===request.scope_generation
        && sameReviewHistory(request.review_priority_keys,returnCohort) && sameReviewHistory(request.review_skipped_keys,skippedHistory)
        && queueWindow?.request.anchor === null && shown.kind !== 'card') chooseNext(null);
    } catch (error) {
      pass=previous.pass;passKeys=previous.passKeys;returnCohort=previous.returnCohort;
      reviewAnchor=previous.reviewAnchor;skipped=previous.skipped;heldCard=previous.heldCard;
      returnError = error;
    } finally {
      returning = false;
    }
  }

  // A decision, reply or Skip made under a file. The file fades back to the card first and the
  // card holds still for a moment, so the reader sees what they decided on. Only then does the
  // card move, exactly as it does with no file. A phone keeps its own motion: the file leaves
  // with the card, left when the item is finished, dropping onto what remains otherwise.
  async function afterTheFile(apply: () => void, phoneExit: 'left' | 'drop'): Promise<void> {
    if (!heldFile) { apply(); return; }
    if (!viewerFades() || !currentItem) { deck.layerExit=phoneExit; void artifact.close(); apply(); return; }
    landingCard = currentItem;
    try {
      await artifact.close();
      const hold = getComputedStyle(document.documentElement).getPropertyValue('--motion-fast').trim();
      await new Promise(resolve => setTimeout(resolve, (parseFloat(hold) || 0) * (hold.endsWith('ms') ? 1 : 1000)));
    } finally {
      landingCard = null;
      apply();
    }
  }

  function skip(item: ReviewItem): void {
    if(messageBusy || landing)return;
    // A skip made under the artifact finishes the item: the artifact goes first.
    void afterTheFile(() => {
      if(skipScope!==null)reviewSkips.skip(skipScope,queueItem(item));
      skipped = { ...skipped, [itemKey(item)]: true };
      heldCard=null;
      chooseNext(itemKey(item));
    }, 'left');
  }

  function openTicket(item: ReviewItem): void {
    if(messageBusy)return;
    window.location.hash = item.review_item_type === "ticket" ? workspaceAddress({ kind: "ticket", id: item.ticket_id })
      : item.review_item_type === "ask" ? reviewAskHref(item) : reviewMessageHref(item);
  }

  // The card says its message is answered or read, through `through`. Re-read the queue.
  // A newer message in the conversation is not covered, and waits in the queue as new work.
  function messageResolved(conversationId:string,through:number):void {
    const item=currentItem;
    const leaves=item?.review_item_type==='message' ? item.conversation_id===conversationId
      : item?.review_item_type==='ticket' && !item.proposal && !item.ask && item.messages.every(message=>message.conversation_id===conversationId);
    // While an artifact is open only its bar can resolve a message. The artifact goes first.
    void afterTheFile(() => {
      readMessages={...readMessages,[conversationId]:Math.max(through,readMessages[conversationId] ?? 0)};
      if(item && leaves)chooseNext(itemKey(item));
      if(heldCard?.review_item_type==='message' && heldCard.conversation_id===conversationId)heldCard=null;
      else if(heldCard?.review_item_type==='ticket') {
        const messages=heldCard.messages.filter(message=>message.conversation_id!==conversationId);
        heldCard=messages.length ? {...heldCard,messages} : null;
      }
      busyConversations={...busyConversations,[conversationId]:false};
      void navigation.owner.recover().catch(()=>undefined);
    }, leaves ? 'left' : 'drop');
  }
  // The record of an answer is dropped once the queue no longer holds its conversation.
  $effect(()=>{
    const held=new Set((review?.items ?? []).flatMap(item=>messagesOf(item).map(message=>message.conversation_id)));
    untrack(()=>{
      const gone=Object.keys(readMessages).filter(id=>!held.has(id));
      if(gone.length)readMessages=Object.fromEntries(Object.entries(readMessages).filter(([id])=>held.has(id)));
    });
  });
  // An answered ask is hidden until the queue no longer holds its conversation.
  $effect(()=>{
    const held=new Set((review?.items ?? []).flatMap(item=>item.review_item_type==='ask' ? [askKey(item)] : item.review_item_type==='ticket' && item.ask ? [askKey(item.ask)] : []));
    untrack(()=>{
      const gone=Object.keys(answeredAsks).filter(id=>!held.has(id));
      if(gone.length)answeredAsks=Object.fromEntries(Object.entries(answeredAsks).filter(([id])=>held.has(id)));
    });
  });
  /** Nothing waits in the conversation any more. The ask leaves its card, and the card leaves with it if it was all there was. */
  function askResolved(ask:ReviewAskItem):void {
    const item=currentItem;
    const leaves=item?.review_item_type==='ask' ? askKey(item)===askKey(ask)
      : item?.review_item_type==='ticket' && !item.proposal && item.messages.length===0 && item.ask!==null && askKey(item.ask)===askKey(ask);
    void afterTheFile(() => {
      answeredAsks={...answeredAsks,[askKey(ask)]:true};
      if(item && leaves)chooseNext(itemKey(item));
      busyConversations={...busyConversations,[ask.conversation_id]:false};
      void navigation.owner.recover().catch(()=>undefined);
    }, leaves ? 'left' : 'drop');
  }
  function messageBusyChanged(busy:boolean,conversationId:string):void {
    if(Boolean(busyConversations[conversationId])!==busy)busyConversations={...busyConversations,[conversationId]:busy};
  }

  // While an artifact covers the card, the bar under it holds the one live copy of the note and
  // the edited text. The card underneath is drawn again when the artifact closes, so it never
  // writes over what the bar keeps.
  function covered(composerOnly: boolean): boolean {
    return !composerOnly && Boolean(artifact.shown);
  }

  function proposalResolved(identity: string): void {
    const item=currentItem;
    // A decision made under the artifact ends it, and the artifact goes first.
    void afterTheFile(() => {
      decidedProposals = { ...decidedProposals, [identity]: true };
      if(item?.review_item_type==='ticket' && item.proposal && reviewProposalIdentity(item.proposal)===identity && item.messages.length===0 && !item.ask)chooseNext(itemKey(item));
      void navigation.owner.recover().catch(() => undefined);
    }, item?.review_item_type==='ticket' && item.messages.length===0 && !item.ask ? 'left' : 'drop');
  }

  // An artifact opens over the card it was named on. The bar under it is the card's own
  // controls, chosen by what held the link: a message's reply, or else the proposal's
  // decisions. Close, Escape, or the card leaving returns to the queue.
  let heldFile = $state<ManagedFileTarget | null>(null);
  const artifact = createArtifactOnThePage({
    shown: () => heldFile,
    keep: (file) => { heldFile = file; },
    conversationState: () => "rest",
    dismissConversation: () => undefined,
    root: () => screenElement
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
  // What is on screen, named by what moves it: an item, or the final screen. A change inside the
  // same view, such as a late refresh, is not a move.
  let viewKey = $derived(showFinal ? FINAL_VIEW : currentItem ? itemKey(currentItem) : 'none');
  let partsKey = $derived(currentItem?.review_item_type==='ticket' ? JSON.stringify([Boolean(currentItem.proposal),currentItem.messages.map(message=>message.conversation_id),currentItem.ask?.conversation_id ?? null]) : '');
  // The deck is drawn from the first real view on. Until the review has loaded, and until it
  // is known to hold an item or to be finished, the skeleton stands instead and nothing moves.
  let opened = $state(false);
  $effect.pre(() => { if (viewKey !== 'none') opened = true; });
  // Runs before the screen is redrawn, while it still shows what is about to leave.
  $effect.pre(() => {
    const view=viewKey;
    // Loading is not a view. The deck has nothing to leave until it has drawn something.
    if(!opened)return;
    void partsKey;
    void artifact.shown;
    untrack(() => deck.beforeChange(rootElement,view,deckItemElement));
  });
  let wasCovered=false;
  $effect.pre(() => {
    const covered=Boolean(artifact.shown);
    untrack(() => {
      if(wasCovered && !covered)coverEpoch+=1;
      if(!wasCovered && covered)layerOpening+=1;
      wasCovered=covered;
    });
  });
  /** The message whose reply stands under the artifact, or null for the proposal's decisions. */
  let barMessage = $derived.by(() => {
    if (!artifact.shown || !currentItem) return null;
    if (currentItem.review_item_type === 'message') return currentItem;
    if (currentItem.review_item_type === 'ask') return null;
    const origin = artifact.origin;
    const named = origin?.startsWith('message:') ? currentItem.messages.find(message => `message:${message.conversation_id}` === origin) : undefined;
    if (named) return named;
    return currentItem.proposal || currentItem.ask ? null : currentItem.messages[0] ?? null;
  });

  // Global review shortcuts (approved addition): s = skip, o = open ticket,
  // Cmd/Ctrl+Enter = approve the current ask. They fire only when the keystroke
  // did not originate in an editable control and was not already handled there —
  // InlineEdit's own Cmd/Ctrl+Enter preventDefaults and blurs to <body>, so an
  // activeElement check alone would let that approve by accident.
  function typingTarget(event: KeyboardEvent): boolean {
    const target = event.target as HTMLElement | null;
    if (!target) return false;
    if (target.isContentEditable) return true;
    return ["INPUT", "TEXTAREA", "SELECT", "BUTTON"].includes(target.tagName);
  }

  function onWindowKeydown(event: KeyboardEvent): void {
    if (showFinal) return;
    const item = currentItem;
    if (!item) return;
    // Ignore auto-repeat: holding a key must not skip/approve through the decisions.
    if (event.repeat || event.defaultPrevented || typingTarget(event) || landing) return;

    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      // The decision is the one in front: the artifact's bar, else the item that is not leaving.
      const scope = artifact.shown && artifact.revealed && layerElement ? layerElement : screenElement?.querySelector("[data-deck-item]:not([data-deck-leaving])");
      const button = scope?.querySelector<HTMLButtonElement>(
        item.review_item_type === "ticket" && item.proposal ? "[data-review-card] [data-accept]" : "[data-review-card] [data-review-send]"
      );
      if (button && !button.disabled) {
        event.preventDefault();
        button.click();
      }
      return;
    }

    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;

    if (event.key === "s" || event.key === "S") {
      event.preventDefault();
      skip(item);
    } else if (event.key === "o" || event.key === "O") {
      event.preventDefault();
      openTicket(item);
    }
  }

  $effect(() => {
    window.addEventListener("keydown", onWindowKeydown);
    return () => window.removeEventListener("keydown", onWindowKeydown);
  });
</script>

{#snippet messageKeys()}
  <div class="review-keys"><kbd>⌘↩</kbd> send &nbsp;·&nbsp; <kbd>S</kbd> skip &nbsp;·&nbsp; <kbd>O</kbd> open</div>
{/snippet}

{#snippet askKeys()}
  <div class="review-keys"><kbd>S</kbd> skip &nbsp;·&nbsp; <kbd>O</kbd> open</div>
{/snippet}

{#snippet proposalKeys()}
  <div class="review-keys">
    <kbd>⌘↩</kbd> approve &nbsp;·&nbsp; <kbd>S</kbd> skip &nbsp;·&nbsp; <kbd>O</kbd> open ticket
  </div>
{/snippet}

{#snippet proposalCard(proposal: import("../lib/types").NavigationReviewProposalItem, composerOnly: boolean)}
  {@const identity = reviewProposalIdentity(proposal)}
  {#key identity}
    <ReviewProposalCard identity={proposal} embedded {composerOnly} ticketId={proposal.ticket_id} field={proposal.field}
      title={proposal.title} onResolved={() => proposalResolved(identity)}
      initialRevisionDraft={proposalDraft?.identity===identity ? proposalDraft.text : ""}
      onRevisionDraftChange={text=>{if(covered(composerOnly))return;proposalDraft={identity,text};}}/>
  {/key}
{/snippet}

<!-- The card's own controls, under an artifact opened from it. -->
{#snippet reviewBar()}
  {#if barMessage}
    {@const message = barMessage}
    {#key message.conversation_id}
      <ReviewMessageCard item={message} embedded replyOnly onSkip={() => { if (currentItem) skip(currentItem); }}
        onResolved={through=>messageResolved(message.conversation_id,through)} onBusy={messageBusyChanged}/>
    {/key}
  {:else if currentItem?.review_item_type === "ticket" && currentItem.proposal}
    {@render proposalCard(currentItem.proposal, true)}
  {/if}
{/snippet}

<svelte:window onkeydown={artifact.closeOnEscape} />

<div class="review-root" data-review-root bind:this={rootElement}>
  <div class="review-scroll" data-deck-scroll data-page-scroll>
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- The card stays drawn under an artifact, so the artifact can drop onto it. It takes no input meanwhile, except while the file is still being waited for. -->
    <section class="review-screen" class:review-screen--final={showFinal} data-screen="review" inert={Boolean(artifact.shown && artifact.revealed) || landing} bind:this={screenElement} onclick={artifact.claimPress}>
      <ResourceState shape="block" layout={showFinal ? "fill" : "flow"} loading={!opened} hasData={opened} loadingText="Loading review...">
        {#if opened}
        <ReviewDeck {deck} view={viewKey} final={showFinal} bind:element={deckItemElement}>
          {#key coverEpoch}
          {#if showFinal}
            <ReviewFinalState summary={finalSummary} pending={finalSummaryState.kind==='pending'} {runningWorkerCount} {returning} {returnError} onReturn={next => void startPass(next)} />
          {:else if currentItem}
            {#if currentItem.review_item_type === "message"}
              {@const message = currentItem}
              {#key itemKey(message)}
                <ReviewMessageCard item={message} onSkip={()=>skip(message)} onResolved={through=>messageResolved(message.conversation_id,through)}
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
                <ReviewTicketCard item={ticket} onSkip={()=>skip(ticket)} busy={messageBusy} inlineDecision={Boolean(ticket.proposal) || ticket.messages.length > 0 || Boolean(ticket.ask)}>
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
                  {#each ticket.messages as message, index (message.conversation_id)}
                    <div data-deck-part out:deckPartOut={{ deck }}>
                      <ReviewMessageCard item={message} embedded onSkip={()=>skip(ticket)}
                        onResolved={through=>messageResolved(message.conversation_id,through)} onBusy={messageBusyChanged}/>
                    </div>
                  {/each}
                  {#if ticket.proposal}{@render proposalKeys()}{:else if ticket.messages.length}{@render messageKeys()}{:else}{@render askKeys()}{/if}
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
    <!-- The artifact is a layer over the card: it rises to open and drops to close. A link
         inside a Markdown artifact opens the next artifact in the same viewer. -->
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
  /* The page is a scroll area with the artifact layer over it. The layer is not part of the
     scrolling, so it covers what is on screen however far the card is scrolled. */
  .review-root { position:relative; flex:1; min-height:0; display:flex; flex-direction:column; }
  .review-scroll { flex:1; min-height:0; display:flex; flex-direction:column; overflow-y:auto; }
  .review-scroll:has(:global([data-review-empty])) { container-type:size; }
  .review-screen--final { width:100%; min-height:0; padding:var(--page-top) 0 0; }
  .review-layer { position:absolute; inset:0; z-index:1; }
  /* A file still being waited for is not on screen, and the card keeps the presses. */
  .review-layer:has(> :global([data-artifact-waiting])) { pointer-events:none; }
</style>
