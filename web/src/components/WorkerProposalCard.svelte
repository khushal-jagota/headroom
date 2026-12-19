<script module lang="ts">
  import { SvelteMap, SvelteSet } from "svelte/reactivity";
  /** The decisions being sent, by proposal id, and why the last one failed. A card and the
   *  bar under its artifact are two copies of one decision, so both show it, whichever of them
   *  sent it, and the card still shows it after the artifact closed. */
  const decisionsInFlight = new SvelteSet<string>();
  const decisionFailures = new SvelteMap<string, unknown>();
  function deciding(key: string): () => void {
    decisionsInFlight.add(key);
    return () => { decisionsInFlight.delete(key); };
  }
</script>

<script lang="ts">
  import Button from "./Button.svelte";
  import { fold } from "../lib/motion/fold";
  import BriefConfiguration from "./BriefConfiguration.svelte";
  import { onDestroy, untrack, type Snippet } from "svelte";
  import CeilingPicker from "./CeilingPicker.svelte";
  import MarkdownBlock from "./MarkdownBlock.svelte";
  import ErrorLine from "./ErrorLine.svelte";
  import type { PendingAttachment } from "../lib/conversation/videoUploads/contracts";
  import { pendingUploadsAsPieces, restoredPendingUploads, openAttachmentDraft, clearAttachmentDraft } from "../lib/conversation/videoUploads/uploads";
  import DraftComposer from "./conversation/DraftComposer.svelte";
  import { pendingFilesAsPieces, restoredPendingFiles, type PendingConversationFile } from "../lib/conversation/pendingFiles";
  import { pendingImagesAsPieces, releasePendingImages, restoredPendingImages, type PendingConversationImage } from "../lib/conversation/pendingImages";
  import { advanceTargetFor, finalApprovalFor, fieldLabelFor, preferredScopeCeilingFor, type Lifecycle } from "../lib/lifecycle";
  import { decisionIdentity, decisionRefusals, DecisionRefusedError, recallDecisionAttachments, recallReviewDecision, recoverReviewDecision, submitReviewDecision } from "../lib/review/decision";
  import { NOT_DONE_UNREACHABLE, reachPanels } from "../lib/connectionSign";
  import { buildProposalApproveDecision, buildProposalSendBackDecision, proposalNote } from "../lib/review/proposalState";
  import type { SavedDecision } from "../lib/review/contracts";
  import type { PendingTicketProposal, Principal, TicketDetail } from "../lib/types";
  import { shortcutAttributes } from "../lib/keyboard/shortcuts";

  let { ticketId, conversationId = null, revisionUploads = $bindable([]), proposal, lifecycle, stage, ceiling, holder, manager, onAccept, onScope, onReturn, canReturn = true, returnUnavailableReason = "No existing Worker conversation to send a revision to.", disabled = false, revisionEditor, revisionImages = $bindable([]), revisionFiles = $bindable([]), attachmentReadBusy = $bindable(false), holdDecisions = false, briefDetail, utilityActions, step, composerOnly = false }: {
    ticketId: string;
    conversationId?: string | null;
    revisionUploads?: PendingAttachment[];
    proposal: PendingTicketProposal; lifecycle: Lifecycle; stage: string; ceiling: string; holder: Principal;
    manager: { id: string; title: string } | null;
    onAccept: () => Promise<unknown>;
    onScope: (body: Record<string,unknown>) => Promise<void>;
    onReturn: () => Promise<unknown>;
    canReturn?: boolean;
    disabled?: boolean;
    /** The Review screen's voice-enabled note field beside the decision controls.
     *  What is written there goes with Send it back, and with Approve. */
    revisionEditor?: Snippet<[() => void, boolean, ReturnType<typeof proposalNote>]>;
    /** Pictures and files attached beside the note. They go with Send it back, and with Approve. */
    revisionImages?: PendingConversationImage[];
    revisionFiles?: PendingConversationFile[];
    /** Pictures or files are still being read: the decisions wait for them. */
    attachmentReadBusy?: boolean;
    /** The line is being spoken into: Send it back and Approve wait for its words to land. */
    holdDecisions?: boolean;
    returnUnavailableReason?: string;
    briefDetail?: TicketDetail;
    /** Only the note and the decisions: no stage line, approver line or proposal text. Used where the
     *  proposal's own text is already on another screen and this stands in for a conversation composer. */
    composerOnly?: boolean;
    step?: { heading: Snippet; open: boolean; bodyId: string };
    /** Actions about the queue rather than the proposal (Skip, Open ticket): they come before
     *  the decision group in the row's right-hand run. */
    utilityActions?: Snippet;
  } = $props();
  let scopePicker = $state<{openApproval: (anchor?: HTMLElement, returnFocus?: HTMLElement | null) => void; openReviewer: (anchor?: HTMLElement) => void; readonly expanded: boolean; readonly controls: string | undefined} | undefined>();
  let mounted = true;
  onDestroy(() => { mounted = false; releasePendingImages(revisionImages); });
  let attachmentPieces = $derived([...pendingImagesAsPieces(revisionImages), ...pendingFilesAsPieces(revisionFiles), ...pendingUploadsAsPieces(revisionUploads)]);
  let hasAttachments = $derived(revisionImages.length > 0 || revisionFiles.length > 0 || revisionUploads.length > 0);
  function clearAttachments(): void {
    releasePendingImages(revisionImages);
    revisionImages = []; revisionFiles = []; revisionUploads = []; clearAttachmentDraft(`proposal:${ticketId}:${proposal.proposal_id}`);
  }
  // An unconfirmed decision made with attachments brings them back with its note, so a retry matches it.
  $effect(() => {
    const key = decisionKey;
    untrack(() => {
      let saved;
      try { saved = recallReviewDecision(key); } catch { return; }
      if (!saved?.attachmentCount || hasAttachments) return;
      void recallDecisionAttachments(key).then((pieces) => {
        if (!mounted || decisionKey !== key || hasAttachments) return;
        const restoredImages = restoredPendingImages(pieces, 0);
        revisionImages = restoredImages.images;
        revisionFiles = restoredPendingFiles(pieces, restoredImages.nextId).files;
        revisionUploads = openAttachmentDraft(`proposal:${ticketId}:${proposal.proposal_id}`, restoredPendingUploads(pieces, { kind: "ticket", id: ticketId, expected_conversation_id: conversationId }));
      });
    });
  });
  let decisionRow = $state<HTMLElement | null>(null);
  // Enter in the note cannot know which decision is meant, so it shows the choices: the focus
  // ring breathes once around each decision button that can be used, then leaves.
  function flashDecisions(): void {
    if (!decisionRow) return;
    decisionRow.classList.remove("flash");
    void decisionRow.offsetWidth;
    decisionRow.classList.add("flash");
  }
  let note = $derived(proposalNote(ticketId, proposal));
  let pendingDecision = $state<SavedDecision | null>(null);
  $effect(() => {
    const key = decisionKey;
    busy; terminalRefusal;
    untrack(() => {
      try {
        pendingDecision = recallReviewDecision(key);
        if (pendingDecision && !note.text) note.text = pendingDecision.command.message ?? "";
      } catch (problem) { error = problem; }
    });
  });
  /** Wait for Panels before a decision. A decision made while Panels cannot be reached is not kept
   *  for later: the card says so. A press that waited goes only if this card still shows the
   *  proposal it was made on; otherwise it is dropped without a word. */
  async function reachPanelsFor(key: string): Promise<boolean> {
    await reachPanels(NOT_DONE_UNREACHABLE);
    return mounted && decisionKey === key;
  }
  async function checkDecision(): Promise<void> {
    const saved = pendingDecision;
    if (!saved || busy || disabled) return;
    const key = decisionKey;
    const submittedNote = note;
    const done = deciding(key);
    error = null; decisionFailures.delete(key);
    try {
      if (!await reachPanelsFor(key)) return;
      if (!await recoverReviewDecision(saved)) return;
      submittedNote.clearSubmitted(saved.command.message ?? "");
      if (saved.command.decision === "approve") await onAccept(); else await onReturn();
      if (!mounted || decisionKey !== key) return;
      clearAttachments(); resolved = true;
    } catch (problem) { if (!(problem instanceof DecisionRefusedError)) decisionFailures.set(key, problem); }
    finally { done(); }
  }
  let resolved = $state(false);
  let error = $state<unknown>(null);
  // A refusal names the Ticket and field, so it survives replacement of the reviewed proposal.
  let terminalRefusal = $derived($decisionRefusals.filter(entry => entry.saved.ticketId === ticketId && entry.saved.command.field === proposal.field).slice(-1)[0]?.error);
  let newStage = $derived(advanceTargetFor(lifecycle, stage, ""));
  let nextCeiling = $derived(preferredScopeCeilingFor(lifecycle, newStage));
  let finalApproval = $derived(finalApprovalFor(lifecycle, stage));
  let decisionKey = $derived(decisionIdentity(ticketId, proposal.proposal_id));
  let busy = $derived(decisionsInFlight.has(decisionKey));
  let visibleError = $derived(error ?? terminalRefusal ?? decisionFailures.get(decisionKey));
  function reviewerLabel(value: Principal): string {
    return value.kind === "owner" ? "User" : value.kind === "chief" ? "Chief" : value.kind === "ticket" ? "Worker" : "Manager";
  }
  async function completeScope(change: { ceiling?: string; holder: Principal | null; approval?: boolean }): Promise<void> {
    if (!change.holder || disabled || busy || resolved || pendingDecision || (change.approval && (holdDecisions || attachmentReadBusy))) return;
    // Capture the exact proposal displayed for this gesture before awaiting any write.
    const proposalId = proposal.proposal_id;
    const key = decisionKey;
    const text = note.text;
    const attachments = attachmentPieces;
    const submittedNote = note;
    const done = deciding(key);
    error = null; decisionFailures.delete(key);
    try {
      if (!await reachPanelsFor(key)) return;
      if (change.approval && (change.ceiling || finalApproval)) {
        await submitReviewDecision(ticketId, proposal.field, buildProposalApproveDecision({
          proposal: { proposal_id: proposalId },
          message: text,
          attachments,
          finalApproval,
          nextCeiling: change.ceiling,
          nextHolder: change.holder
        }));
        submittedNote.clearSubmitted(text);
        // Run onAccept before checking mounted/decisionKey: the refresh that
        // submitReviewDecision starts can clear pending_proposal and unmount this bar first.
        await onAccept();
        if (!mounted || decisionKey !== key) return;
        clearAttachments();
        resolved = true;
      } else {
        await onScope({ ...(change.ceiling === undefined ? {} : { ceiling:change.ceiling }), ceiling_holder:change.holder });
      }
    } catch (err) { if (!(err instanceof DecisionRefusedError)) decisionFailures.set(key, err); }
    finally { done(); }
  }
  async function sendBack(message: string): Promise<void> {
    if (proposal.field === "brief" || disabled || !canReturn || busy || resolved || pendingDecision || holdDecisions || attachmentReadBusy || (!message.trim() && !hasAttachments)) return;
    const attachments = attachmentPieces;
    const key = decisionKey;
    const submittedNote = note;
    const done = deciding(key);
    error = null; decisionFailures.delete(key);
    const proposalId = proposal.proposal_id;
    try {
      if (!await reachPanelsFor(key)) return;
      await submitReviewDecision(ticketId, proposal.field, buildProposalSendBackDecision({
        proposal: { proposal_id: proposalId },
        message,
        attachments
      }));
      submittedNote.clearSubmitted(message);
      await onReturn();
      if (!mounted || decisionKey !== key) return;
      clearAttachments();
      resolved = true;
    }
    catch (err) { if (!(err instanceof DecisionRefusedError)) decisionFailures.set(key, err); }
    finally { done(); }
  }
  let revisionSlot = $state<HTMLElement | null>(null);
  // Send it back needs a note. Asked for with none, the note takes the caret and says so, until
  // something is written in it.
  let askingForNote = $state(false);
  $effect(() => { if (note.text.trim() || hasAttachments) askingForNote = false; });
  function sendItBack(): void {
    if (!canReturn || holdDecisions || attachmentReadBusy) return;
    const message = note.text;
    if (message.trim() || hasAttachments) void sendBack(message);
    else {
      askingForNote = true;
      revisionSlot?.querySelector<HTMLElement>("textarea")?.focus();
    }
  }
  // The stage picker gives focus back to where the owner was: the note when they approved from
  // it, else the page. Never to Approve.
  function openApproval(button: HTMLElement): void {
    const from = document.activeElement;
    scopePicker?.openApproval(button, from instanceof HTMLElement && revisionSlot?.contains(from) ? from : null);
  }

</script>

{#snippet notices()}
  {#if proposal.field !== "brief" && !canReturn}<p class="return-unavailable" data-return-unavailable>{returnUnavailableReason}</p>{/if}
  {#if visibleError}<ErrorLine error={visibleError} />{/if}
{/snippet}

{#snippet content()}
  {#if !composerOnly}
  <div class="proposal-prose">
    <MarkdownBlock text={proposal.body} />
  </div>
  {/if}
  {#if !composerOnly && proposal.field === "brief" && briefDetail?.employee_configuration_editable}<div class="context"><BriefConfiguration detail={briefDetail} /></div>{/if}
  <div class="revision" bind:this={revisionSlot} data-asking-for-note={askingForNote || undefined}>
    {#if revisionEditor}{@render revisionEditor(flashDecisions, askingForNote, note)}{:else}
      <DraftComposer draftKey={`proposal:${ticketId}:${proposal.proposal_id}`} uploadDestination={{ kind: "ticket", id: ticketId, expected_conversation_id: conversationId }} bind:uploads={revisionUploads} bind:value={note.text} bind:images={revisionImages} bind:files={revisionFiles} bind:intakeBusy={attachmentReadBusy}
        placeholder={askingForNote ? "Add a note to send it back" : "Add a note for the worker…"}
        inputAttributes={{ "data-revision-note": "" }} onsubmit={flashDecisions} />
    {/if}
  </div>
  <!-- Every button row sits at the right, the most important action furthest right, as in a
       macOS dialog: the actions about the queue (Skip, Open ticket), 16px, then the decision
       group, Send it back and Approve last. -->
  <div class="actions">
    {#if utilityActions}<div class="utilities">{@render utilityActions()}</div>{/if}
    <div class="decision" bind:this={decisionRow} onanimationend={() => decisionRow?.classList.remove("flash")}>
      {#if pendingDecision}<Button variant="secondary" data-check-decision disabled={disabled || busy || resolved} onclick={() => void checkDecision()}>Check decision</Button>{/if}
      {#if proposal.field !== "brief"}
        <Button variant="secondary" data-send-back {...shortcutAttributes("sendBack")} disabled={disabled || !canReturn || busy || resolved || Boolean(pendingDecision) || holdDecisions || attachmentReadBusy}
          onclick={() => void sendItBack()}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 9.5 2.5 6 6 2.5" /><path d="M2.5 6h7a3.5 3.5 0 0 1 0 7H8" /></svg>Send it back</Button>
      {/if}
      <!-- Approve wears Send it back's fill (owner): its place, furthest right, marks it. -->
      <Button variant="secondary" data-accept {...shortcutAttributes("approve")} aria-haspopup={finalApproval ? undefined : "listbox"} aria-expanded={finalApproval ? undefined : scopePicker?.expanded ?? false} aria-controls={finalApproval ? undefined : scopePicker?.controls}
        onkeydown={(event: KeyboardEvent) => { if (!finalApproval && (event.key === "ArrowDown" || event.key === "ArrowUp")) { event.preventDefault(); openApproval(event.currentTarget as HTMLElement); } }} disabled={disabled || busy || resolved || Boolean(pendingDecision) || holdDecisions || attachmentReadBusy || (!finalApproval && !nextCeiling)}
        onclick={(event) => finalApproval ? void completeScope({ approval:true, holder }) : openApproval(event.currentTarget as HTMLElement)}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 5" /></svg>Approve</Button>
    </div>
  </div>
{/snippet}

<section inert={disabled || busy || resolved} class="worker-proposal" class:in-step={!!step} data-proposal-id={proposal.proposal_id} data-proposal-created-at={proposal.created_at} class:composer-only={composerOnly} data-approval-block data-artifact-origin="proposal" data-mode="pending" data-field={proposal.field}>
  {#if !composerOnly}
  <div class="proposal-line">
    {#if step}
      {@render step.heading()}
    {:else}
    <h2>{fieldLabelFor(lifecycle, proposal.field)}</h2>
    <!-- What this is, then who approves it, as one pair (owner): 'Design · Approver User ⌄', the
         reviewer a select with a chevron (the word inside 'For User to approve' read badly). -->
    <span class="proposal-line-sep" aria-hidden="true">·</span>
    {/if}
    <div class="approver">
      <span class="approver-label">Approver</span>
      <button type="button" class="reviewer" data-reviewer-heading aria-haspopup="listbox" aria-expanded={scopePicker?.expanded ?? false} aria-controls={scopePicker?.controls} onkeydown={(event) => { if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); scopePicker?.openReviewer(event.currentTarget); } }} onclick={(event) => scopePicker?.openReviewer(event.currentTarget)}>{reviewerLabel(holder)}<svg class="reviewer-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="m4.5 6.5 3.5 3.5 3.5-3.5"/></svg></button>
    </div>
  </div>
  {/if}
  {#if step}
    <div class="page-fold" class:open={step.open} inert={!step.open} id={step.bodyId} use:fold={{ open: step.open }}>
      <div><div class="step-content">{@render content()}{@render notices()}</div></div>
    </div>
  {:else}
    {@render content()}
  {/if}
  <!-- The decisions are the page's foot. The panel opens above them, in the viewport. -->
  <CeilingPicker externalTrigger newStage={stage} {lifecycle} {ceiling} {holder} {manager} below={!composerOnly} pendingStage={stage}
    approvalCeiling={nextCeiling} bind:controller={scopePicker}
    holderLabel={(value) => value ? reviewerLabel(value) : "User"} onComplete={(change) => void completeScope(change)} />
  {#if !step}{@render notices()}{/if}
</section>
<style>
  /* THE CARD (page system). Its actions are the one Button, in one row at the card's right:
     the ghost actions about the queue, 16px, then the decision group (secondary, then primary),
     the most important furthest right; 8px between buttons. */
  .worker-proposal { --decision-button-height:var(--button-main-height); padding:var(--page-card-pad); background:var(--page-card-fill); border:var(--border-hairline) solid var(--page-card-edge); border-radius:var(--page-card-radius); }
  /* Standing in for the conversation composer: the note and decisions sit bare, like it does. */
  .worker-proposal.composer-only { padding:0; background:none; border:0; border-radius:0; }
  .worker-proposal.composer-only > .revision { margin-top:0; }
  .proposal-line { display:flex; align-items:center; flex-wrap:wrap; min-height:20px; color:var(--tone-secondary); font-size:var(--type-small); font-weight:var(--weight-small); line-height:18px; }
  h2 { margin:0; font:inherit; letter-spacing:0; color:inherit; }
  /* The header: the stage, a dot, then its approver, one pair at the left. */
  .proposal-line-sep { padding-inline:var(--space-2); color:var(--tone-tertiary); }
  .approver { display:inline-flex; align-items:baseline; gap:2px; }
  .approver-label { color:var(--tone-tertiary); }
  .approver .reviewer { padding:0 var(--space-1) 0 6px; }
  /* The proposal's first paragraph leads at the section-head size, at 500 so the page title stays the one peak; the rest
     is body text, all in the primary tone. It fills the card's inner width, edge to edge with the note and
     the decisions below it (owner's choice), rather than stopping at the prose measure. */
  .proposal-prose { margin-top:var(--space-2); color:var(--tone-primary); }
  .proposal-prose :global(.markdown) { font-family:var(--font-ui); font-size:var(--type-body); font-weight:var(--weight-body); line-height:var(--leading-body); color:var(--tone-primary); }
  .worker-proposal:not(.in-step) .proposal-prose :global(.markdown > p:first-child), .worker-proposal:not(.in-step) .proposal-prose :global(.markdown:first-child > :first-child:is(p)) { margin-bottom:var(--space-3); font-size:var(--type-page-section); font-weight:var(--weight-page-lead); line-height:22px; color:var(--tone-strong); }
  .actions { display:flex; align-items:center; justify-content:flex-end; flex-wrap:wrap; gap:var(--space-2); margin-top:var(--space-5); }
  /* The approver is a select: the reviewer's name in the primary tone with a chevron, no fill
     until pointed at, on a 28px target. */
  .reviewer { display:inline-flex; align-items:center; gap:var(--space-1); height:28px; font:inherit; font-weight:var(--weight-needs-you); line-height:1; padding:0 var(--space-2); border:0; background:transparent; color:var(--tone-primary); border-radius:var(--radius-md); cursor:pointer; }
  .reviewer:hover, .reviewer[aria-expanded="true"] { background:var(--wash-hover); color:var(--tone-strong); }
  .reviewer-chevron { width:12px; height:12px; flex:none; fill:none; stroke:var(--tone-tertiary); stroke-width:1.5; stroke-linecap:round; stroke-linejoin:round; }
  .reviewer:focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:2px; }
  .return-unavailable { color:var(--tone-tertiary); font-size:var(--type-small); margin:var(--space-2) 0 0; }
  .revision { margin-top:var(--space-5); min-width:0; }
  /* Send it back asked for a note that is not there: the note's edge takes the accent until it is written. */
  .revision[data-asking-for-note] :global(.chat-box) { border-color:var(--accent-bright); }
  /* The decision's own buttons are never smaller than staging's (37px tall, 18px either side). */
  .decision :global(.button) { height:var(--decision-button-height); padding-inline:18px; }
  /* Approve and Send it back turn cobalt on hover; at rest both keep the secondary fill. */
  /* The decision marks, a return arrow and a tick, are drawn in the label's colour at the app's icon stroke. */
  .decision :global(.button:is([data-accept], [data-send-back]) svg) { fill:none; stroke:currentColor; stroke-width:1.6; stroke-linecap:round; stroke-linejoin:round; }
  .decision :global(.button:is([data-accept], [data-send-back]):hover:not(:disabled)) { background:var(--control-decision-fill-hover); color:var(--control-lit-ink); }
  .context { margin-top:var(--space-4); }
  .utilities { display:flex; align-items:center; gap:var(--space-2); margin-right:calc(var(--space-4) - var(--space-2)); }
  .decision { display:flex; align-items:center; gap:var(--space-2); }
  .decision:global(.flash) :global(.button:not(:disabled)) { animation:decision-flash calc(var(--pulse-in) + var(--pulse-hold) + var(--pulse-out)) ease-in-out; outline-offset:2px; }
  @keyframes decision-flash {
    0%, 100% { outline:var(--focus-width) solid color-mix(in srgb, var(--focus-ring) 0%, transparent); }
    50% { outline:var(--focus-width) solid color-mix(in srgb, var(--focus-ring) 60%, transparent); }
  }
  @media (prefers-reduced-motion:reduce) {
    .decision:global(.flash) :global(.button:not(:disabled)) { animation:none; outline:var(--focus-width) solid color-mix(in srgb, var(--focus-ring) 60%, transparent); }
  }
  /* On both proposal screens the card ends in one
     row: the note, then Send it back and Approve; Skip and Open ticket stand in the page's top
     band, as staging (owner's choice). On a phone the decisions go under the note. */
  :is(.worker-proposal, .step-content):has(> .revision) { display:grid; grid-template-columns:minmax(0,1fr) auto; column-gap:var(--space-2); align-items:end; }
  :is(.worker-proposal, .step-content):has(> .revision) > * { grid-column:1 / -1; }
  :is(.worker-proposal, .step-content):has(> .revision) > .revision { grid-column:1; }
  :is(.worker-proposal, .step-content):has(> .revision) > .actions { grid-column:2; margin-top:0; }
  /* Beside the note the decisions take the composer's own rest height and corner (one source in
     tokens.css), so their edges and shapes line up whatever the composer's size. */
  :is(.worker-proposal, .step-content):has(> .revision) > .actions .decision :global(.button) { height:var(--cv-composer-rest-height); border-radius:var(--cv-surface-radius); }
  @media (max-width:720px) {
    :is(.worker-proposal, .step-content):has(> .revision) > .actions { grid-column:1 / -1; margin-top:var(--space-3); }
  }
  /* The picker's own trigger is hidden here, so its empty line must not add height. */
  .worker-proposal > :global(div:has(> [data-ceiling-picker])) { display:flex; }
  .worker-proposal.in-step { background:none; padding:0; border:0; }
  /* On a Ticket page the header is two keys, the stage and its approver, as far apart as the
     Manager cards (owner, 18 Dec). Each lights only under the pointer. "Approver User" is one key
     at the row's full height: the reviewer button's target covers it. It turns cobalt under the
     pointer and while the reviewer list is open; the stage key takes the page rows' grey hover. */
  .in-step .proposal-line { flex-wrap:nowrap; align-items:stretch; gap:var(--rail-bubble-gap); }
  /* Here the stage key does not keep the open card's hover look: it lights only under the pointer,
     like the approver key (owner, 18 Dec: "why does the clickble header stay hovered when open"). */
  .in-step .proposal-line :global(.page-line[aria-expanded="true"]:not(:hover)) { background-image:none; color:var(--cv-t3); }
  .in-step .approver { position:relative; flex:none; font:var(--list-meta); gap:var(--cv-s1); padding:0 var(--list-pad) 0 var(--cv-s3); align-items:center;
    border-radius:var(--cv-r-lg); transition:background-color var(--list-fade); }
  .in-step .reviewer-chevron { display:none; }
  .in-step .approver-label { color:var(--cv-system-ink); transition:color var(--list-fade); }
  .in-step .reviewer { height:auto; font:inherit; color:var(--cv-narration-ink); margin:0; padding:0; border-radius:0; transition:color var(--list-fade); }
  .in-step .reviewer::after { content:""; position:absolute; inset:0; border-radius:inherit; }
  .in-step .reviewer:is(:hover, [aria-expanded="true"]) { background:none; }
  .in-step .reviewer:focus-visible { outline:none; }
  .in-step .approver:has(.reviewer:focus-visible) { outline:var(--focus-width) solid var(--focus-ring); outline-offset:calc(-1 * var(--cv-focus-offset)); }
  .in-step .approver:has(.reviewer[aria-expanded="true"]) { background:var(--control-approver-fill-hover); }
  .in-step .approver:has(.reviewer[aria-expanded="true"]) .approver-label { color:color-mix(in srgb, var(--control-lit-ink) 78%, transparent); }
  .in-step .approver:has(.reviewer[aria-expanded="true"]) .reviewer { color:var(--control-lit-ink); }
  @media (hover:hover) {
    .in-step .approver:hover { background:var(--control-approver-fill-hover); }
    .in-step .approver:hover .approver-label { color:color-mix(in srgb, var(--control-lit-ink) 78%, transparent); }
    .in-step .approver:hover .reviewer { color:var(--control-lit-ink); }
  }
  .step-content { --control-pad:calc(var(--page-card-pad) + var(--border-hairline)); padding:var(--section-pad) var(--control-pad) var(--cv-s4); }
  .step-content .proposal-prose { margin:0 0 0 calc(var(--list-inset) - var(--control-pad)); }
</style>
