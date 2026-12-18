<script lang="ts">
  import { NOT_DONE_UNREACHABLE, reachPanels } from "../lib/connectionSign";
  /** A question, permission ask or key request that waits on the owner, answered from Review.
   *
   * The ask itself is read from the conversation, as the conversation page reads it, and the
   * answer goes through the same two routes. Nothing here decides what the agent does next: a
   * permission ask answers with one of its own options, and a question with its options or the
   * owner's own words. A key request is named by the conversation's record and outlives its
   * turn, so it is drawn from the record, with the same form the conversation shows. Inside a
   * Ticket's card it is one part of that card. For a Manager or the Chief it is the whole card,
   * with the same top band as a message.
   */
  import { onMount, untrack, type Snippet } from "svelte";
  import Button from "./Button.svelte";
  import { wideLayout } from "../lib/stage/frame.svelte";
  import { shortcutAttributes } from "../lib/keyboard/shortcuts";
  import ReviewTopLine from "./ReviewTopLine.svelte";
  import ErrorLine from "./ErrorLine.svelte";
  import ClampedText from "./ClampedText.svelte";
  import MarkdownBlock from "./MarkdownBlock.svelte";
  import RequestRecapAction from "./RequestRecapAction.svelte";
  import SkeletonRegion from "./SkeletonRegion.svelte";
  import { releasePendingImages, type PendingConversationImage } from "../lib/conversation/pendingImages";
  import type { PendingAttachment } from "../lib/conversation/videoUploads/contracts";
  import { clearAttachmentDraft } from "../lib/conversation/videoUploads/uploads";
  import type { PendingConversationFile } from "../lib/conversation/pendingFiles";
  import DraftComposer from "./conversation/DraftComposer.svelte";
  import ConversationCredentialRequestCard from "./conversation/ConversationCredentialRequestCard.svelte";
  import { createQuery } from "@tanstack/svelte-query";
  import { withinScreenWait } from "../lib/mutate";
  import type { ReviewAskItem } from "../lib/types";
  import { machineName } from "../lib/ticketMachines";
  import { queries } from "../lib/queryCatalogue";
  import { selectedRecap } from "../lib/navigation/views/recap.svelte";
  import { queryClient } from "../lib/queryClient";
  import { reviewQuestion } from "../lib/review/prepare";
  import { reviewAskHref } from "../lib/review/asks";
  import {
    answerPermissionAsk,
    answerUserInput,
    readConversation,
    type ConversationView,
    type UserInputAnswers
  } from "../lib/conversation/wire";
  import { messageDraftKey } from "../lib/conversation/composerDraft";
  import { executorAnswerAvailable, executorAnswerSentence } from "../lib/conversation/executorEvidence";
  import { readableConversationDetail } from "../lib/conversation/conversationDetail";
  import {
    completeUserInputAnswers,
    pendingAnswerAttachments,
    emptyUserInputDraft,
    finishUserInputDraft,
    recallUserInputDraft,
    rememberUserInputDraft,
    withOwnAnswer,
    toggleUserInputChoice,
    userInputAnswerFor,
    type SavedUserInputDraft,
    type UserInputDraft
  } from "../lib/conversation/userInput";

  let { item, onSkip, onResolved, onBusy, embedded = false, footer }: {
    item: ReviewAskItem;
    onSkip: () => void;
    /** This card answered its ask. An ask answered elsewhere leaves when the queue drops it. */
    onResolved: () => void;
    onBusy?: (busy: boolean, conversationId: string) => void;
    embedded?: boolean;
    footer?: Snippet;
  } = $props();

  // The route keys this card by its conversation, so the item never changes under it.
  const conversationId = untrack(() => item.conversation_id);
  let view = $state.raw<ConversationView | null>(null);
  let loaded = $state(false);
  let error = $state<unknown>(null);
  let busy = $state(false);
  let note = $state<string | null>(null);
  let noteSaved = $state(false);
  const machines = createQuery(() => ({ ...queries.machines(), enabled: !!view?.machine_id }));
  const destinationName = $derived(machineName(undefined, view?.machine_id, machines.data?.machines));
  const displayedNote = $derived(noteSaved ? executorAnswerSentence("saved", destinationName) : note);
  let draft = $state<UserInputDraft>(emptyUserInputDraft());
  let savedDraft: SavedUserInputDraft | null = null;
  let draftRequestId = $state("");
  let attachmentDrafts = $state<Record<string, { images: PendingConversationImage[]; files: PendingConversationFile[]; uploads: PendingAttachment[]; busy: boolean }>>({});
  let attachmentReadBusy = $derived(Object.values(attachmentDrafts).some((value) => value.busy));
  function releaseAttachments(): void {
    for (const [questionId, entry] of Object.entries(attachmentDrafts)) {
      releasePendingImages(entry.images);
      clearAttachmentDraft(`answer:${conversationId}:${draftRequestId}:${questionId}`);
    }
    attachmentDrafts = {};
  }
  let destroyed = false;

  const chief = createQuery(() => ({ ...queries.chiefSettings(), enabled: item.owner_kind === "chief" && !embedded }));
  const recapBody = selectedRecap(() => item.recap_reference, () => !embedded);
  let recap = $derived(item.owner_kind === "chief" ? chief.data?.recap ?? "" : recapBody.body ?? item.recap);

  let permission = $derived(view?.pending_permission_ask ?? null);
  let userInput = $derived(view?.pending_user_input ?? null);
  let credentialRequest = $derived(item.pending_ask?.kind === "credential_request" ? item.pending_ask.request : null);
  let from = $derived(item.owner_kind === "ticket" ? "the Worker" : item.owner_kind === "manager" ? "the Manager" : "the Chief");
  let available = $derived(
    permission
      ? executorAnswerAvailable(view, "permission", permission.ask_id)
      : userInput
        ? executorAnswerAvailable(view, "user_input", userInput.request_id)
        : false
  );
  let answers = $derived(userInput ? completeUserInputAnswers(draft, userInput.questions, Object.fromEntries(Object.entries(attachmentDrafts).map(([id, entry]) => [id, pendingAnswerAttachments(entry.images, entry.files, entry.uploads)]))) : null);
  let detail = $derived(readableConversationDetail(permission?.detail));
  $effect(() => {
    const active = busy || attachmentReadBusy;
    untrack(() => onBusy?.(active, conversationId));
  });
  function editAnswer(next: UserInputDraft, step: number): void {
    if (!userInput) return;
    draft = next;
    // Open the conversation at the question just edited. Keep its saved file references.
    rememberUserInputDraft(conversationId, {
      requestId: draftRequestId, step, draft, inheritedText: savedDraft?.inheritedText,
      attachmentsByQuestion: savedDraft?.attachmentsByQuestion ?? {}
    });
  }
  function prepareQuestionDraft(next: ConversationView): void {
    const id = next.pending_user_input?.request_id ?? "";
    if (id === draftRequestId) return;
    releaseAttachments();
    draftRequestId = id;
    const questions = next.pending_user_input?.questions ?? [];
    savedDraft = id ? recallUserInputDraft(conversationId, { requestId: id, questions }) : null;
    draft = savedDraft?.draft ?? emptyUserInputDraft();
    attachmentDrafts = Object.fromEntries(questions.map((question) => [question.question_id, { images: [], files: [], uploads: [], busy: false }]));
  }

  async function load(initial = false): Promise<void> {
    try {
      const read = initial ? await queryClient.fetchQuery(reviewQuestion(item)) : await readConversation(conversationId);
      if (destroyed) return;
      // Install each entry before its field can publish default upload/read state.
      prepareQuestionDraft(read);
      view = read;
      error = null;
      loaded = true;
    } catch (problem) {
      if (!destroyed) error = problem;
    }
  }
  onMount(() => {
    void load(true);
    return () => { destroyed = true; for (const entry of Object.values(attachmentDrafts)) releasePendingImages(entry.images); };
  });

  /** The ask that the server took an answer for. The card can stay for a moment after
   *  that, and a second press must not send a second answer. */
  let answered: string | null = null;
  function sentence(fate: "applied" | "saved" | "refused", refused: string): string | null {
    noteSaved = fate === "saved";
    return fate === "refused" ? refused : null;
  }
  /** The answer this card sent closed the ask. Only its own answer says so: a read that finds
   *  no ask is not one, as a key request or a not yet published ask waits outside the read. */
  function resolveIfClosed(): void {
    if (!destroyed && view && !view.pending_permission_ask && !view.pending_user_input) onResolved();
  }
  async function answerPermission(optionId: string): Promise<void> {
    const ask = permission;
    if (!ask || busy || !available || answered === ask.ask_id) return;
    busy = true;
    error = null;
    note = null;
    noteSaved = false;
    try {
      const pressedIn = conversationId;
      await reachPanels(NOT_DONE_UNREACHABLE);
      // An answer that waited goes only to the ask it was pressed on, and only while this card shows it.
      if (destroyed || conversationId !== pressedIn || permission?.ask_id !== ask.ask_id) return;
      const { fate } = await answerPermissionAsk(conversationId, ask.ask_id, optionId);
      if (fate !== "refused") answered = ask.ask_id;
      note = sentence(fate, "The backend did not take that answer. Open the conversation to stop the turn.");
      // The card leaves when the conversation is read again. Review waits for that only
      // a short, limited time.
      if (fate === "refused") return;
      await withinScreenWait(load());
      resolveIfClosed();
    } catch (problem) {
      error = problem;
    } finally {
      busy = false;
    }
  }
  async function submitUserInput(): Promise<void> {
    const request = userInput;
    if (!request || !answers || busy || attachmentReadBusy || !available || answered === request.request_id) return;
    busy = true;
    error = null;
    note = null;
    noteSaved = false;
    try {
      const pressedIn = conversationId;
      const submitted = answers;
      await reachPanels(NOT_DONE_UNREACHABLE);
      // Answers that waited go only to the question they were given for, and only while this card shows it.
      if (destroyed || conversationId !== pressedIn || userInput?.request_id !== request.request_id) return;
      const key = messageDraftKey({ kind: item.owner_kind, id: item.owner_id });
      const { fate } = await answerUserInput(conversationId, request.request_id, submitted);
      if (fate !== "refused") answered = request.request_id;
      note = sentence(fate, "The backend did not take those answers. You can try again.");
      if (fate === "refused") return;
      finishUserInputDraft(conversationId, { requestId: request.request_id, questions: request.questions }, submitted, key);
      releaseAttachments();
      await withinScreenWait(load());
      resolveIfClosed();
    } catch (problem) {
      error = problem;
    } finally {
      busy = false;
    }
  }
</script>

<div data-review-ask-card data-review-item-type="ask" data-conversation-id={conversationId}>
  {#if !embedded}
    <ReviewTopLine card>
      {#snippet controls()}
        <Button variant="ghost" data-open-conversation {...shortcutAttributes("openTicket")} href={reviewAskHref(item)} aria-label="Open conversation">{wideLayout.current ? "Open conversation" : "Open"}</Button>
        <Button variant="ghost" data-skip {...shortcutAttributes("skip")} disabled={busy} onclick={onSkip}>Skip</Button>
      {/snippet}
    </ReviewTopLine>
    <div class="review-page-head">
      <h1 class="review-ticket-title" data-page-title>{item.title}</h1>
      {#if recap}<ClampedText class="review-recap" contentKey={recap}><MarkdownBlock text={recap} /></ClampedText>{/if}
      <div class="review-recap-request"><RequestRecapAction kind={item.owner_kind} id={item.owner_id} /></div>
    </div>
  {/if}
  <SkeletonRegion shape="block" loading={!loaded && !error} loadingText="Loading question...">
    {#if permission || userInput}
      <section class="ask" data-review-card data-review-ask={permission ? "permission" : "question"} data-artifact-origin={`ask:${conversationId}`} class:ask--alone={!embedded}>
        <div class="ask-line"><h2>{permission ? "Permission" : "Question"}</h2><span class="ask-sep" aria-hidden="true">·</span><span>From {from}</span></div>
        {#if permission}
          <p class="ask-lead">{permission.title}</p>
          {#if detail}<pre class="ask-detail" data-review-ask-detail>{detail}</pre>{/if}
          <div class="ask-actions">
            {#each permission.options as option (option.option_id)}
              <Button variant="secondary" data-review-ask-option={option.option_id} disabled={busy || !available} onclick={() => void answerPermission(option.option_id)}>{option.label}</Button>
            {/each}
          </div>
        {:else if userInput}
          {#each userInput.questions as question, step (question.question_id)}
            <div class="ask-question" data-review-ask-question={question.question_id}>
              {#if question.header}<div class="ask-header">{question.header}</div>{/if}
              <p class="ask-lead">{question.question}</p>
              {#if question.options.length}
                <div class="ask-choices" role="group" aria-label="Answers">
                  {#each question.options as option, index (option.label)}
                    <button type="button" class="ask-choice" data-review-ask-choice={option.label}
                      aria-pressed={(draft.selected[question.question_id] ?? []).includes(option.label)}
                      disabled={busy || !available}
                      onclick={() => { editAnswer(toggleUserInputChoice(draft, question, option.label), step); }}>
                      <span class="ask-choice-text"><span>{option.label}</span>{#if option.description}<span class="ask-choice-description">{option.description}</span>{/if}</span>
                      <span class="ask-number" aria-hidden="true">{index + 1}</span>
                    </button>
                  {/each}
                </div>
              {/if}
              {#if question.allow_other || question.options.length === 0}
                {@const attachmentDraft = attachmentDrafts[question.question_id]}
                {#if attachmentDraft}
                <div class="ask-own-words">
                  <DraftComposer
                    draftKey={`answer:${conversationId}:${draftRequestId}:${question.question_id}`}
                    uploadDestination={{ kind: "conversation", id: conversationId, expected_conversation_id: conversationId }}
                    bind:uploads={attachmentDraft.uploads}
                    bind:images={attachmentDraft.images}
                    bind:files={attachmentDraft.files}
                    bind:intakeBusy={attachmentDraft.busy}
                    onError={(problem) => { error = problem; }}
                    bind:value={
                      () => draft.other[question.question_id] ?? "",
                      (text) => editAnswer(withOwnAnswer(draft, question, text), step)
                    }
                    placeholder={question.options.length ? "Or answer in your own words…" : "Type your answer…"}
                    label="Your answer"
                    disabled={busy || !available}
                    inputAttributes={{ "data-review-ask-own-words": question.question_id }} />
                </div>
                {/if}
              {:else}
                <p class="ask-note" data-composer-attachment-unavailable>This question only accepts the listed choices. Answer with a listed choice, then attach files in a message.</p>
              {/if}
            </div>
          {/each}
          <div class="ask-actions">
            <Button variant="secondary" data-review-ask-send disabled={busy || attachmentReadBusy || !available || !answers} onclick={() => void submitUserInput()}>Send answer</Button>
          </div>
        {/if}
        {#if displayedNote}<p class="ask-note" data-review-ask-note>{displayedNote}</p>{/if}
        {#if error}<ErrorLine {error} />{/if}
      </section>
    {:else if credentialRequest}
      <!-- The form the conversation shows, with its own plane. Saving or declining it settles the
           request, and the card leaves when the queue no longer holds it. -->
      <div class="ask-credential" data-review-card data-review-ask="credential" data-review-key-request class:ask--alone={!embedded}>
        <ConversationCredentialRequestCard request={credentialRequest} requester={`From ${item.title}`} />
      </div>
    {:else if error}
      <ErrorLine {error} />
      <div class="ask-actions"><Button variant="secondary" onclick={() => void load()}>Retry</Button></div>
    {:else}
      <p class="ask-note" data-review-ask-unshown>{from[0].toUpperCase() + from.slice(1)} waits on you. Open the conversation to see what it asks.</p>
    {/if}
  </SkeletonRegion>
  {#if !embedded}{@render footer?.()}{/if}
</div>

<style>
  /* The same card as a proposal: its plane, its line above, its prose, and its action row. */
  .ask { padding:var(--page-card-pad); background:var(--page-card-fill); border:var(--border-hairline) solid var(--page-card-edge); border-radius:var(--page-card-radius); }
  .ask--alone { margin-top:var(--space-5); }
  .ask:not(.ask--alone), .ask-credential:not(.ask--alone) { margin-bottom:var(--space-3); }
  /* Inside a Ticket's card the key request can follow the title directly. */
  .ask-credential:not(.ask--alone) { margin-top:var(--space-4); }
  .ask-line { display:flex; align-items:center; flex-wrap:wrap; min-height:20px; color:var(--tone-secondary); font-size:var(--type-small); font-weight:var(--weight-small); line-height:18px; }
  h2 { margin:0; font:inherit; letter-spacing:0; color:inherit; }
  .ask-sep { padding-inline:var(--space-2); color:var(--tone-tertiary); }
  /* The question fills the card, as the proposal text does (owner's choice). */
  .ask-lead { margin:var(--space-2) 0 0; color:var(--tone-primary); font-size:var(--type-body); line-height:var(--leading-body); overflow-wrap:anywhere; }
  .ask-header { margin-top:var(--space-4); color:var(--tone-tertiary); font-size:var(--type-small); }
  .ask-question + .ask-question { margin-top:var(--space-4); }
  .ask-detail { margin:var(--space-3) 0 0; max-height:calc(var(--type-xs) * 12); overflow:auto; color:var(--tone-secondary); font-family:var(--font-mono); font-size:var(--type-xs); white-space:pre-wrap; overflow-wrap:anywhere; }
  .ask-choices { display:grid; gap:var(--space-1); margin-top:var(--space-4); }
  .ask-choice { display:flex; align-items:center; gap:var(--space-3); width:100%; background:transparent; border:var(--border-hairline) solid var(--border-color); border-radius:var(--radius-sm); color:var(--accent-text); cursor:pointer; font:inherit; font-size:var(--type-sm); padding:var(--space-2) var(--space-3); text-align:start; }
  .ask-choice:hover:not(:disabled), .ask-choice:focus-visible { border-color:var(--accent-bright); }
  .ask-choice[aria-pressed="true"] { border-color:var(--accent-bright); background:var(--accent-surface); }
  .ask-choice:disabled { cursor:default; opacity:.7; }
  .ask-choice-text { flex:1; min-width:0; display:grid; gap:2px; overflow-wrap:anywhere; }
  .ask-choice-description { color:var(--tone-secondary); font-size:var(--type-xs); }
  .ask-number { flex:none; min-width:var(--space-4); border:var(--border-hairline) solid var(--border-color); border-radius:var(--radius-sm); color:var(--accent-bright); font-family:var(--font-mono); font-size:var(--type-xs); font-variant-numeric:tabular-nums; padding:0 var(--space-1); text-align:center; }
  .ask-own-words { margin-top:var(--space-3); }
  .ask-actions { display:flex; align-items:center; justify-content:flex-end; flex-wrap:wrap; gap:var(--space-2); margin-top:var(--space-5); }
  .ask-note { margin:var(--space-3) 0 0; color:var(--tone-secondary); font-size:var(--type-small); }
  .review-recap-request { display:flex; justify-content:flex-end; margin-top:var(--space-2); font-size:var(--type-sm); }
</style>
