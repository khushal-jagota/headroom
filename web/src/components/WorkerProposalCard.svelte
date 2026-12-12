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
  import { buildProposalApproveDecision, buildProposalSendBackDecision, proposalContentIdentity, syncProposalDraftState } from "../lib/review/proposalState";
  import type { SavedDecision } from "../lib/review/contracts";
  import type { PendingTicketProposal, Principal, TicketDetail } from "../lib/types";
  import { shortcutAttributes } from "../lib/keyboard/shortcuts";

  let { ticketId, conversationId = null, revisionUploads = $bindable([]), proposal, lifecycle, stage, ceiling, holder, manager, onAccept, onScope, onReturn, canReturn = true, returnUnavailableReason = "No existing Worker conversation to send a revision to.", disabled = false, revisionEditor, revisionText = $bindable(""), revisionImages = $bindable([]), revisionFiles = $bindable([]), attachmentReadBusy = $bindable(false), holdDecisions = false, briefDetail, utilityActions, composerOnly = false }: {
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
    revisionEditor?: Snippet<[() => void, boolean]>;
    /** What is written in that line now. */
    revisionText?: string;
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
    /** Actions about the queue rather than the proposal (Skip, Open ticket): they come before
     *  the decision group in the row's right-hand run. */
    utilityActions?: Snippet;
  } = $props();
  let scopePicker = $state<{openApproval: (anchor?: HTMLElement, returnFocus?: HTMLElement | null) => void; openReviewer: (anchor?: HTMLElement) => void; readonly expandedFor: "reviewer" | "approval" | null; readonly controls: string | undefined} | undefined>();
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
  let pendingDecision = $state<SavedDecision | null>(null);
  $effect(() => {
    const key = decisionKey;
    busy; terminalRefusal;
    untrack(() => { try { pendingDecision = recallReviewDecision(key); } catch (problem) { error = problem; } });
  });
  async function checkDecision(): Promise<void> {
    const saved = pendingDecision;
    if (!saved || busy || disabled) return;
    const key = decisionKey;
    const done = deciding(key);
    error = null; decisionFailures.delete(key);
    try {
      if (!await recoverReviewDecision(saved)) return;
      if (saved.command.decision === "approve") await onAccept(); else await onReturn();
      if (!mounted) return;
      revisionText = ""; clearAttachments(); resolved = true;
    } catch (problem) { if (!(problem instanceof DecisionRefusedError)) decisionFailures.set(key, problem); }
    finally { done(); }
  }
  let resolved = $state(false);
  let error = $state<unknown>(null);
  // A refusal names the Ticket and field, so it survives replacement of the reviewed proposal.
  let terminalRefusal = $derived($decisionRefusals.filter(entry => entry.saved.ticketId === ticketId && entry.saved.command.field === proposal.field).slice(-1)[0]?.error);
  let lastKey: string | null = null;
  let lastRecalledKey: string | null = null;
  let newStage = $derived(advanceTargetFor(lifecycle, stage, ""));
  let nextCeiling = $derived(preferredScopeCeilingFor(lifecycle, newStage));
  let finalApproval = $derived(finalApprovalFor(lifecycle, stage));
  let identity = $derived(JSON.stringify([
    ticketId,
    proposalContentIdentity(proposal),
    lifecycle.workerType,
    newStage,
    finalApproval,
    lifecycle.stageOrder,
    lifecycle.ceilingRange,
    manager?.id || ""
  ]));
  let decisionKey = $derived(decisionIdentity(ticketId, proposal.proposal_id));
  let busy = $derived(decisionsInFlight.has(decisionKey));
  let visibleError = $derived(error ?? terminalRefusal ?? decisionFailures.get(decisionKey));
  $effect(() => {
    const nextIdentity = identity;
    const nextDecisionKey = decisionKey;
    untrack(() => {
      const synced = syncProposalDraftState(
        {
          lastIdentity: lastKey,
          lastRecalledKey,
          revisionText,
          resolved,
          error
        },
        {
          identity: nextIdentity,
          decisionKey: nextDecisionKey
        },
        recallReviewDecision
      );
      lastKey = synced.lastIdentity;
      lastRecalledKey = synced.lastRecalledKey;
      revisionText = synced.revisionText;
      resolved = synced.resolved;
      error = synced.error;
    });
  });
  function reviewerLabel(value: Principal): string {
    return value.kind === "owner" ? "User" : value.kind === "chief" ? "Chief" : value.kind === "ticket" ? "Worker" : "Manager";
  }
  async function completeScope(change: { ceiling?: string; holder: Principal | null; approval?: boolean }): Promise<void> {
    if (!change.holder || disabled || busy || resolved || pendingDecision || (change.approval && (holdDecisions || attachmentReadBusy))) return;
    // Capture the exact proposal displayed for this gesture before awaiting any write.
    const proposalId = proposal.proposal_id;
    const key = decisionKey;
    const text = revisionText;
    const attachments = attachmentPieces;
    const done = deciding(key);
    error = null; decisionFailures.delete(key);
    try {
      if (change.approval && (change.ceiling || finalApproval)) {
        await submitReviewDecision(ticketId, proposal.field, buildProposalApproveDecision({
          proposal: { proposal_id: proposalId },
          message: text,
          attachments,
          finalApproval,
          nextCeiling: change.ceiling,
          nextHolder: change.holder
        }));
        // Run onAccept before checking mounted/decisionKey: the refresh that
        // submitReviewDecision starts can clear pending_proposal and unmount this bar first.
        await onAccept();
        if (!mounted || decisionKey !== key) return;
        revisionText = "";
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
    const done = deciding(key);
    error = null; decisionFailures.delete(key);
    const proposalId = proposal.proposal_id;
    try {
      await submitReviewDecision(ticketId, proposal.field, buildProposalSendBackDecision({
        proposal: { proposal_id: proposalId },
        message,
        attachments
      }));
      await onReturn();
      if (!mounted || decisionKey !== key) return;
      revisionText = "";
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
  $effect(() => { if (revisionText.trim() || hasAttachments) askingForNote = false; });
  function sendItBack(): void {
    if (!canReturn || holdDecisions || attachmentReadBusy) return;
    const message = revisionText;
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

<section inert={disabled || busy || resolved} class="worker-proposal" class:composer-only={composerOnly} data-approval-block data-artifact-origin="proposal" data-mode="pending" data-field={proposal.field}>
  {#if !composerOnly}
  <div class="proposal-line">
    <h2>{fieldLabelFor(lifecycle, proposal.field)}</h2>
    <div class="approver">
      <button type="button" class="reviewer" aria-label={`Reviewer: ${reviewerLabel(holder)}`} data-reviewer-heading aria-haspopup="listbox" aria-expanded={scopePicker?.expandedFor === "reviewer"} aria-controls={scopePicker?.controls} onkeydown={(event) => { if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); scopePicker?.openReviewer(event.currentTarget); } }} onclick={(event) => scopePicker?.openReviewer(event.currentTarget)}>{reviewerLabel(holder)} reviews<svg class="reviewer-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="m4.5 6.5 3.5 3.5 3.5-3.5"/></svg></button>
    </div>
  </div>
  <div class="proposal-prose">
    <MarkdownBlock text={proposal.body} />
  </div>
  {/if}
  {#if !composerOnly && proposal.field === "brief" && briefDetail?.employee_configuration_editable}<div class="context"><BriefConfiguration detail={briefDetail} /></div>{/if}
  <div class="response">
    <div class="revision" bind:this={revisionSlot} data-asking-for-note={askingForNote || undefined}>
      {#if revisionEditor}{@render revisionEditor(flashDecisions, askingForNote)}{:else}
        <DraftComposer draftKey={`proposal:${ticketId}:${proposal.proposal_id}`} uploadDestination={{ kind: "ticket", id: ticketId, expected_conversation_id: conversationId }} bind:uploads={revisionUploads} bind:value={revisionText} bind:images={revisionImages} bind:files={revisionFiles} bind:intakeBusy={attachmentReadBusy}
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
            onclick={() => void sendItBack()}>
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3 2 7l4 4M2 7h7a5 5 0 0 1 5 5v1"/></svg>
            Send it back
          </Button>
        {/if}
        <Button variant="primary" data-accept {...shortcutAttributes("approve")} aria-haspopup={finalApproval ? undefined : "listbox"} aria-expanded={finalApproval ? undefined : scopePicker?.expandedFor === "approval"} aria-controls={finalApproval ? undefined : scopePicker?.controls}
          onkeydown={(event: KeyboardEvent) => { if (!finalApproval && (event.key === "ArrowDown" || event.key === "ArrowUp")) { event.preventDefault(); openApproval(event.currentTarget as HTMLElement); } }} disabled={disabled || busy || resolved || Boolean(pendingDecision) || holdDecisions || attachmentReadBusy || (!finalApproval && !nextCeiling)}
          onclick={(event) => finalApproval ? void completeScope({ approval:true, holder }) : openApproval(event.currentTarget as HTMLElement)}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m2 8 4 4 8-8"/></svg>
          Approve
        </Button>
      </div>
    </div>
  </div>
  <!-- The decisions are the page's foot. The panel opens above them, in the viewport. -->
  <CeilingPicker externalTrigger newStage={stage} {lifecycle} {ceiling} {holder} {manager} below={!composerOnly} pendingStage={stage}
    approvalCeiling={nextCeiling} bind:controller={scopePicker}
    holderLabel={(value) => value ? reviewerLabel(value) : "User"} onComplete={(change) => void completeScope(change)} />
  {#if proposal.field !== "brief" && !canReturn}<p class="return-unavailable" data-return-unavailable>{returnUnavailableReason}</p>{/if}
  {#if visibleError}<ErrorLine error={visibleError} />{/if}
</section>
<style>
  .worker-proposal { container:proposal / inline-size; }
  .worker-proposal:not(.composer-only) {
    padding:var(--page-card-pad);
    border-radius:var(--page-card-radius);
    background:var(--page-card-fill);
  }
  @media (max-width:720px) {
    .worker-proposal:not(.composer-only) { padding:var(--space-4); }
  }
  .proposal-line { display:flex; align-items:center; flex-wrap:wrap; gap:var(--space-1); margin:0 0 var(--space-2); color:var(--tone-secondary); font-size:var(--type-small); }
  h2 { margin:0; font:600 var(--type-small)/1.5 var(--font-ui); color:var(--tone-secondary); }
  .approver { display:inline-flex; align-items:center; gap:2px; }
  .approver::before { content:""; height:3px; width:3px; border-radius:50%; background:var(--tone-faint); margin-inline:5px 1px; }
  .approver .reviewer { padding:0 var(--space-1) 0 6px; }
  /* Give the first paragraph a little more weight within the same reading measure. */
  .proposal-prose { max-width:var(--page-prose-measure); color:var(--tone-primary); }
  .proposal-prose :global(.markdown) { font-family:var(--font-ui); font-size:var(--type-body); font-weight:var(--weight-body); line-height:var(--leading-body); color:var(--tone-primary); }
  .proposal-prose :global(.markdown > p:first-child), .proposal-prose :global(.markdown:first-child > :first-child:is(p)) { margin-bottom:var(--space-3); font-size:17px; font-weight:var(--weight-page-lead); line-height:1.5; color:var(--tone-strong); }
  /* Inset the note and decisions together, without a rule across the card. */
  .response { display:flex; gap:var(--space-2); align-items:flex-end; padding:6px; margin-top:var(--space-5); border-radius:14px; background:var(--surface-1); }
  .composer-only .response { margin-top:0; background:var(--surface-2); }
  .response:has(:global(textarea:focus)) { box-shadow:0 0 0 2px var(--focus-ring); }
  .revision { flex:1; min-width:0; }
  .revision :global(.chat-box), .revision :global(.chat-box:focus-within) { border-color:transparent; box-shadow:none; background:none; }
  .revision :global(.chat-box.is-compact) { min-height:40px; padding:3px; }
  .actions { display:flex; align-items:center; justify-content:flex-end; flex-wrap:wrap; gap:var(--space-2); }
  .decision { display:flex; align-items:center; gap:var(--space-1); }
  .decision :global(.button) { height:40px; padding-inline:14px; border-radius:10px; gap:7px; }
  .decision :global(.button[data-send-back]) { background:transparent; }
  .decision :global(.button[data-send-back]:hover:not(:disabled)) { background:var(--surface-hover); }
  .decision :global(.button[data-accept]:not(:disabled)) { font-weight:600; background:var(--action-green); color:white; }
  .decision :global(.button[data-accept]:hover:not(:disabled)) { background:#043d2d; }
  .decision svg { fill:none; stroke:currentColor; stroke-width:1.6; stroke-linecap:round; stroke-linejoin:round; }
  .response:has([data-asking-for-note]) { box-shadow:0 0 0 2px var(--action-grape); }
  .context { margin-top:var(--space-4); }
  .utilities { display:flex; align-items:center; gap:var(--space-2); }
  @container proposal (max-width:575px) {
    .response { flex-direction:column; align-items:stretch; gap:var(--space-1); margin-top:var(--space-4); }
    .revision { flex:auto; }
    .decision { flex:1; flex-wrap:wrap; }
    .decision :global(.button) { flex:1; padding-inline:var(--space-2); height:44px; }
    .decision :global(.button:only-child) { flex:none; margin-left:auto; padding-inline:var(--space-5); }
  }
  @container proposal (max-width:305px) {
    .decision svg { display:none; }
  }
  /* The approver is a select: the reviewer's name in the primary tone with a chevron, no fill
     until pointed at, on a 28px target. */
  .reviewer { display:inline-flex; align-items:center; gap:var(--space-1); height:28px; font:inherit; font-weight:var(--weight-needs-you); line-height:1; padding:0 var(--space-2); border:0; background:transparent; color:var(--tone-primary); border-radius:var(--radius-md); cursor:pointer; }
  .reviewer:hover, .reviewer[aria-expanded="true"] { background:var(--wash-hover); color:var(--tone-strong); }
  .reviewer:hover .reviewer-chevron { stroke:currentColor; }
  .reviewer-chevron { width:12px; height:12px; flex:none; fill:none; stroke:var(--tone-tertiary); stroke-width:1.5; stroke-linecap:round; stroke-linejoin:round; }
  .reviewer:focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:2px; }
  .return-unavailable { color:var(--tone-tertiary); font-size:var(--type-small); margin:var(--space-2) 0 0; }
  .decision:global(.flash) :global(.button:not(:disabled)) { animation:decision-flash .9s ease-in-out; outline-offset:2px; }
  @keyframes decision-flash {
    0%, 100% { outline:var(--focus-width) solid color-mix(in srgb, var(--focus-ring) 0%, transparent); }
    50% { outline:var(--focus-width) solid color-mix(in srgb, var(--focus-ring) 60%, transparent); }
  }
  @media (prefers-reduced-motion:reduce) {
    .decision:global(.flash) :global(.button:not(:disabled)) { animation:none; outline:var(--focus-width) solid color-mix(in srgb, var(--focus-ring) 60%, transparent); }
  }

</style>
