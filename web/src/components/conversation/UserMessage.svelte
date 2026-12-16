<script lang="ts">
  import MessagePieces from './MessagePieces.svelte';
  import MessageActions from './MessageActions.svelte';
  import TranscriptStatusRow from './TranscriptStatusRow.svelte';
  import QueuedMessageActions from './composer/QueuedMessageActions.svelte';
  import ConversationItem from './items/ConversationItem.svelte';
  import AgentMessageItem from './items/AgentMessageItem.svelte';
  import MessageWords from './items/MessageWords.svelte';
  import MessageMenu, { type MessageMenuAction } from './items/MessageMenu.svelte';
  import { sentByPanels } from './items/principalName.svelte';
  import { TRANSCRIPT_SEND_ACTIONS, uploadPresentation, type TranscriptSendActions } from '../../lib/conversation/sentMessages/display';
  import { promptLabelFor, promptOutcomeStatus, statusReason, type PromptRow, type TranscriptStatus } from '../../lib/conversation/transcript';
  import { openComposerModelPicker } from '../../lib/conversation/modelPicker';
  import { editableWords, homeHasTheSend, isSending, sentMessageNote, type SentMessage } from '../../lib/conversation/sentMessages/fate';
  import { MACHINE_WAITING_REASON, type MachineWaitingReason } from '../../lib/conversation/heldPrompts';
  import { conversationHeight } from '../../lib/conversation/surfaceMotion';
  import { refusalOffersResend } from '../../lib/conversation/transcript';
  import { recordedContentCanBeResent, RESEND_RECORDED_MESSAGE, type ResendRecordedMessage } from '../../lib/conversation/resendRefused';
  import { getContext } from 'svelte';
  import { localMediaOf, sentAttachmentsOf, type LocalMediaPiece } from '../../lib/conversation/localSentMedia';
  let { presentationRowKey = null, row = null, local = null, conversationId, ownSenderLabel = null, onStopDrawingMessage, onSendAgain }: {
    presentationRowKey?: string | null;
    row?: PromptRow | null;
    local?: SentMessage | null;
    conversationId: string;
    ownSenderLabel?: string | null;
    onStopDrawingMessage?: (id: string) => Promise<void> | void;
    onSendAgain?: (id: string) => Promise<void> | void;
  } = $props();
  let busy = $state(false);
  const senderLabel = $derived(row?.senderLabel ?? local?.senderLabel ?? '');
  // The record names the person as the sender when it was them: that is their bubble, under any label.
  const label = $derived(row?.sender?.kind === 'owner' ? null : promptLabelFor(senderLabel, ownSenderLabel));
  // Someone other than the person wrote it: Panels itself ("Panels system"), or another agent
  // ("Message received · from <name>"). Each is one item that opens to the message.
  const fromPanels = $derived(label !== null && sentByPanels(row?.sender, senderLabel));
  let panelsMessageOpen = $state(false);
  const content = $derived(row?.content ?? local?.content ?? []);
  const actions = getContext<TranscriptSendActions | undefined>(TRANSCRIPT_SEND_ACTIONS);
  const held = $derived(!row && local?.fate.kind === "held" ? local.fate : null);
  const upload = $derived(!row && local ? uploadPresentation(local) : null);
  const queuedWords = $derived(held?.heldPromptId && local ? editableWords(local) : null);
  // The pictures and videos this browser sent with the message, from its own files. While the
  // message is on its way they are drawn in place of their upload, at their final size, with
  // the upload's progress on them. Once Panels has stored them, the stored copies draw over them.
  const sentAttachments = $derived(sentAttachmentsOf(local?.messageId ?? row?.senderMessageId));
  const localMedia = $derived(sentAttachments.map((attachment, index): LocalMediaPiece | null => {
    const media = localMediaOf(attachment);
    return media && { ...media, progress: upload?.files[index]?.progress ?? null };
  }));
  const isUploadPiece = (piece: (typeof content)[number]) => piece.piece === 'attachment_upload' || piece.piece === 'video_upload';
  const storedPieces = $derived(content.flatMap((piece, at) => piece.piece === 'image' || piece.piece === 'file' ? [at] : []));
  const drawsLocalMedia = $derived(localMedia.some(Boolean) && storedPieces.length === 0);
  const displayedContent = $derived.by(() => {
    if (!drawsLocalMedia) return content;
    const local = new Set(sentAttachments.flatMap((attachment, index) => localMedia[index] && attachment.uploadId ? [attachment.uploadId] : []));
    return [...localMedia.filter(media => media !== null),
      ...content.filter(piece => !(isUploadPiece(piece) && 'upload_id' in piece && local.has(piece.upload_id)))];
  });
  /** Each stored piece's own local copy, when this browser sent it and the order agrees. */
  const backdrops = $derived(storedPieces.length > 0 && storedPieces.length === sentAttachments.length
    ? new Map(storedPieces.flatMap((at, index) => localMedia[index] ? [[at, localMedia[index]!.url] as const] : []))
    : undefined);
  /** A picture or video says its progress on itself; only other files keep a line. */
  const drawnLocally = (index: number) => drawsLocalMedia && localMedia[index] !== null && localMedia[index] !== undefined;
  const uploadLines = $derived((upload?.files ?? []).filter((file, index) => !drawnLocally(index) || file.failed));
  const pendingNames = $derived((!row && !held && !upload ? local?.attachmentNames ?? [] : []).filter((_name, index) => !drawnLocally(index)));
  /** A message from Panels as one plain line of text (Markdown marks dropped), for its preview. */
  const systemText = $derived(content.flatMap(piece => piece.piece === 'text' ? [piece.text] : []).join(' ')
    .replace(/`([^`]*)`/g, '$1').replace(/(\*\*|__)(.+?)\1/g, '$2').replace(/\s+/g, ' ').trim());
  // A message turned away for a reason sending it again can get past offers Resend, on the
  // message itself and at rest, not on hover: it is the next step its status line names.
  // Once it has gone out again the button goes, so one press is one more message.
  const resendRecorded = getContext<ResendRecordedMessage | undefined>(RESEND_RECORDED_MESSAGE);
  const machineWaitingReason = getContext<MachineWaitingReason | undefined>(MACHINE_WAITING_REASON);
  const waitingReason = $derived(machineWaitingReason?.() ?? null);
  let resent = $state(false);
  let resendFailed = $state(false);
  let edited = $state(false);
  let editFailed = $state(false);
  const offersResend = $derived(row?.kind === 'prompt_refused' && resendRecorded !== undefined && resendRecorded.available() && refusalOffersResend(row.reason) && recordedContentCanBeResent(row.content));
  const localFailed = $derived(!row && local?.fate.kind === 'refused');
  const localUpload = $derived(local?.content.some(piece => piece.piece === 'video_upload' || piece.piece === 'attachment_upload') ?? false);
  const offersEdit = $derived(!edited && !resent && resendRecorded?.available() && (
    row?.kind === 'prompt_refused' && resendRecorded.edit && row.content.length > 0
    || localFailed && resendRecorded.editLocal
  ));
  // What became of the message, said under it in the thread's status voice, never inside
  // the words the person wrote.
  const status = $derived.by((): TranscriptStatus | null => {
    if (row?.kind === 'prompt_refused' || row?.kind === 'prompt_uncertain' || row?.kind === 'prompt_discarded') return promptOutcomeStatus(row, offersResend);
    if (held) {
      const place = held.count > 1 ? ` · ${held.position} of ${held.count}` : "";
      // Nothing can run while the machine is away, so its name is the visible reason.
      if (waitingReason !== null) return {tone: "neutral", title: `Queued${place} · ${waitingReason}`, detail: null};
      const reason = held.queueReason === "attachment" ? "Attachments cannot join the running turn."
        : held.queueReason === "run_change" ? "The run settings will change when it starts."
        : held.queueReason === "steer_refused" ? "The running turn could not take the message."
        : held.queueReason === "command_needs_its_own_turn" ? "The command needs its own turn." : null;
      return {tone: "neutral", title: `Queued${place}`, detail: reason};
    }
    if (upload) return {tone: upload.failed ? "error" : "neutral", title: upload.note, detail: null};
    // A send the server took says nothing: arriving is the normal case.
    if (local && (local.fate.kind === "delivered" || row?.kind === "prompt") && label === null) return null;
    if (row || !local) return null;
    // The machine was away: not delivered, said under the bubble, the server's words behind Copy error.
    if (local.fate.kind === 'refused') return { tone: 'error', title: local.fate.reason, detail: local.fate.machineOffline ? local.fate.detail || null : null };
    const note = sentMessageNote(local);
    if (note === null) return null;
    return { tone: (local.fate.kind === 'no_answer' || local.fate.kind === 'uncertain') ? 'warning' : 'neutral', title: note, detail: null };
  });
  const attachesFiles = $derived(content.some(piece => piece.piece === 'file' && !/^(image|video)\//.test(piece.media_type)));
  // A message the offline machine turned away can go again once the machine is back, or be let go.
  const machineOffline = $derived(!row && local?.fate.kind === 'refused' && local.fate.machineOffline === true);
  // A message whose answer never came can be sent again or let go. While it is on its way,
  // there is nothing to decide.
  const heldActions = $derived(local && !row && local.fate.kind === 'no_answer' ? ['stop_drawing', 'send_again'] : []);
  const canRetryUnanswered = $derived(heldActions.includes('send_again') && !!local?.request);
  const hasQueuedActions = $derived(!!held?.heldPromptId && !!actions);
  const hasHeldLineActions = $derived(hasQueuedActions || canRetryUnanswered || heldActions.includes('stop_drawing'));
  async function recoverUpload(way: 'retry' | 'edit' | 'remove') {
    if (!local || !actions || busy) return;
    busy = true;
    try {
      if (way === 'edit') await actions.editUpload?.(local.messageId);
      else if (way === 'remove') await actions.removeUpload?.(local.messageId);
      else await actions.retryUpload?.(local.messageId);
    } finally {
      busy = false;
    }
  }
  async function stop(): Promise<void> {
    if (!local || busy) return;
    busy = true;
    try { await onStopDrawingMessage?.(local.messageId); }
    finally { busy = false; }
  }
  async function resendRefused(): Promise<void> {
    if (!offersResend || !row || busy || resent) return;
    busy = true;
    resendFailed = false;
    try { resent = await resendRecorded!.resend(conversationId, row.content, row.sequence); resendFailed = !resent; }
    catch { resendFailed = true; }
    finally { busy = false; }
  }
  async function edit(): Promise<void> {
    if (!offersEdit || busy) return;
    busy = true;
    editFailed = false;
    try {
      if (row) edited = await resendRecorded!.edit!(conversationId, row.content);
      else if (local) edited = await resendRecorded!.editLocal!(local.messageId);
    } catch {
      editFailed = true;
    } finally {
      busy = false;
    }
  }
  async function resend(): Promise<void> { if (!local || busy) return; busy = true; try { await onSendAgain?.(local.messageId); } finally { busy = false; } }
  // The person's message that was not delivered says so on one line under its bubble:
  // "Not delivered · <reason>", its one primary action, and the rest in "…".
  const undelivered = $derived(label === null && status?.tone === 'error' ? status : null);
  /** A message from another agent that did not reach this one says so on its own item. */
  const agentOutcome = $derived(label === null || fromPanels || row === null || row.kind === 'prompt' ? null
    : row.kind === 'prompt_refused' ? "Not delivered" : row.kind === 'prompt_uncertain' ? "Not confirmed" : "Discarded");
  let root = $state<HTMLElement | null>(null);
  const uploadFailed = $derived(!!upload?.failed && !!actions);
  /** The one action the line offers at rest: sending the message again, however it was sent. */
  const primary = $derived.by((): { attributes: Record<`data-${string}`, string | undefined>; title: string; run: () => Promise<void> } | null => {
    if (offersResend && !resent && !edited) return { attributes: { 'data-conversation-resend-refused': row?.key }, title: resendFailed ? "It did not go out. Try again." : "Send this message again", run: resendRefused };
    if (uploadFailed) return { attributes: { 'data-conversation-upload-retry': '' }, title: "Send this message again", run: () => recoverUpload('retry') };
    if (!upload && localFailed && !edited && !localUpload && onSendAgain) return { attributes: { 'data-conversation-held-send-again': local?.messageId }, title: "Send this message again", run: resend };
    return null;
  });
  async function copyError(): Promise<void> {
    if (!undelivered) return;
    try { await navigator.clipboard.writeText(undelivered.detail ?? undelivered.title); } catch { /* Nothing to fall back to. */ }
  }
  /** The rest, in the "…" menu: Edit, Choose another model, Copy error, then Dismiss. */
  const menuActions = $derived.by((): MessageMenuAction[] => {
    if (!undelivered) return [];
    const list: MessageMenuAction[] = [];
    if (uploadFailed) list.push({ label: "Edit", disabled: busy, onSelect: () => recoverUpload('edit'), attributes: { 'data-conversation-upload-edit': '' } });
    else if (!upload && offersEdit) list.push({ label: "Edit", disabled: busy, onSelect: edit, attributes: { 'data-conversation-edit-unsent': '' } });
    if (undelivered.action === 'choose-model') list.push({ label: "Choose another model", onSelect: () => openComposerModelPicker(root), attributes: { 'data-conversation-status-choose-model': '' } });
    list.push({ label: "Copy error", onSelect: copyError, attributes: { 'data-conversation-status-copy-error': '' } });
    if (uploadFailed && actions?.removeUpload) list.push({ label: "Remove", danger: true, disabled: busy, onSelect: () => recoverUpload('remove'), attributes: { 'data-conversation-upload-remove': '' } });
    else if (localFailed && (machineOffline || edited)) list.push({ label: "Dismiss", danger: true, disabled: busy, title: "Stop showing this message", onSelect: stop, attributes: { 'data-conversation-held-stop-drawing': local?.messageId } });
    return list;
  });
</script>
<!-- Passed only when there is an action: an empty actions slot keeps its gap, and the
     caption would end short of the bubble's edge. -->
{#snippet heldLineActions()}
  {#if hasQueuedActions && held?.heldPromptId && actions}
    {@const heldPromptId = held.heldPromptId}
    <QueuedMessageActions {heldPromptId} showSteer={actions.canSteer()} running={actions.running()}
      onDiscard={() => actions.discard(heldPromptId)} onPromote={mode => actions.promote(heldPromptId, mode)}
      onEdit={queuedWords !== null && actions.canEditHeld() ? () => actions.editHeld(heldPromptId, queuedWords!) : undefined}/>
  {/if}
  {#if canRetryUnanswered}<button type="button" data-conversation-held-send-again={local?.messageId} disabled={busy} onclick={()=>void resend()}>Try Again</button>{/if}
  {#if heldActions.includes('stop_drawing')}<button type="button" data-conversation-held-stop-drawing={local?.messageId} title="Stop showing this message" disabled={busy} onclick={()=>void stop()}>Dismiss</button>{/if}
{/snippet}
{#snippet undeliveredLine()}
  {#if undelivered}
    <div class="c2-undelivered" role="alert" data-conversation-message-status="error">
      <span class="c2-undelivered-dot" aria-hidden="true"></span>
      <span class="c2-undelivered-reason" data-conversation-status-next title={undelivered.detail ?? undefined}>Not delivered<span aria-hidden="true">{" · "}</span>{statusReason(undelivered)}</span>
      {#if primary}
        <button type="button" class="c2-undelivered-act" {...primary.attributes} title={primary.title} disabled={busy} onclick={() => void primary.run()}>{busy ? "Sending…" : "Try again"}</button>
      {/if}
      <MessageMenu actions={menuActions} disabled={busy} />
    </div>
    {#if editFailed}<p class="c2-undelivered-note" role="status">An attachment could not be restored.</p>{/if}
  {/if}
{/snippet}
{#snippet panelsMessageWords()}<MessageWords {content} {conversationId} />{/snippet}
{#snippet bubbleFooter()}
  {#each uploadLines as file}
    <div class="c2-outgoing-attachment">
      <span>{file.name}</span>
      {#if file.progress !== null}
        <progress max="100" value={file.progress} aria-label={`Uploading ${file.name}`}></progress>
        <span>{file.progress}%</span>
      {:else}
        <span>{file.note}</span>
      {/if}
    </div>
  {/each}
  {#each pendingNames as name}<div class="c2-outgoing-attachment">{name}</div>{/each}
{/snippet}
<article bind:this={root} class={label === null ? 'chat-u' : 'chat-system'} class:attaches-files={attachesFiles} data-conversation-accepted={row?.kind === "prompt" || (local && homeHasTheSend(local)) ? "true" : undefined} data-conversation-sending={local && !local.restored && isSending(local) ? "true" : undefined} data-conversation-row={row?.kind} data-conversation-outgoing={local?.messageId}
  data-conversation-held-row={held ? (held.heldPromptId ? `held:${held.heldPromptId}` : `local:${local?.messageId}`) : undefined} data-local-video-send={upload ? local?.messageId : undefined}>
  {#if fromPanels}
    <ConversationItem icon="panels" label="Panels system" preview={systemText} open={panelsMessageOpen}
      onToggle={() => (panelsMessageOpen = !panelsMessageOpen)} details={panelsMessageWords} data-conversation-message-from="panels"/>
  {:else if label !== null}
    <AgentMessageItem direction="received" principal={row?.sender} {senderLabel} {content} {conversationId} outcome={agentOutcome}
      failure={agentOutcome !== null && status ? [status.title, status.detail].filter(Boolean).join(" ") : null} data-conversation-message-from="agent"/>
  {:else}
    <MessagePieces {presentationRowKey} content={displayedContent} {backdrops} {conversationId} bubble footer={uploadLines.length || pendingNames.length ? bubbleFooter : undefined}/>
  {/if}
  <div class="message-status-window" use:conversationHeight><div class="message-status">
    {#if undelivered}
      {@render undeliveredLine()}
    {:else if status && agentOutcome === null}
      <TranscriptStatusRow {status} align={label === null ? 'end' : 'start'} role={status.tone === 'error' ? 'alert' : 'status'}
        data-conversation-message-status={status.tone} data-conversation-outgoing-label={local && !row ? '' : undefined}
        actions={hasHeldLineActions ? heldLineActions : undefined}/>
    {/if}
  </div></div>
  {#if label === null}<MessageActions {content} createdAt={row?.createdAt ?? null}/>{/if}
</article>
<style>
  article { position: relative; }
  .c2-outgoing-attachment { display: flex; flex-wrap: wrap; gap: var(--cv-s2); align-items: center; overflow-wrap: anywhere; }
  .c2-outgoing-attachment progress { max-inline-size: 8rem; }
  .c2-outgoing-attachment + .c2-outgoing-attachment { margin-block-start: var(--cv-s1); }
  /* The message is a column of the things that make it up: the bubble (with what was
     attached inside it) and the captions under it, on one right edge. */
  .chat-u, .chat-system {
    display: flex;
    flex-direction: column;
    gap: var(--cv-gap-bubble-stack);
    background: transparent;
    padding: 0;
    border-radius: 0;
    color: var(--cv-t1);
    font-family: var(--cv-font);
  }
  .chat-u { align-self: flex-end; align-items: flex-end; max-width: 80%; }
  /* A message from Panels or another agent is an item: it spans the thread like every row. */
  .chat-system { align-self: stretch; align-items: stretch; }
  .attaches-files { min-inline-size: min(100%, 320px); }
  .chat-u :global(.c2-piece-image-slot), .chat-u :global(.conversation-file-card) { margin-block: 0; }
  /* One group with one right edge, the bubble's. A picture's slot can be wider than the
     picture, so the picture is set against the slot's end. */
  .chat-u :global(.c2-piece-image-slot) { display: flex; justify-content: flex-end; max-width: 100%; }
  .chat-u :global(.conversation-file-card--media) { align-self: flex-end; }

  /* Not delivered: one status line under the bubble, the primary action, the rest in "…". */
  .c2-undelivered {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: var(--cv-s2);
    margin-block-start: var(--cv-s2);
    color: var(--cv-system-ink);
    font-family: var(--cv-font);
    font-size: var(--cv-type-meta);
    font-weight: var(--cv-weight-body);
    line-height: var(--cv-leading-meta);
  }
  .c2-undelivered-dot { flex: none; width: 6px; height: 6px; margin-right: -2px; border-radius: 50%; background: var(--cv-failure-ink); }
  .c2-undelivered-reason { min-width: 0; overflow-wrap: anywhere; }
  .c2-undelivered-act {
    flex: none;
    height: 24px;
    padding: 0 var(--cv-s2);
    border: 0;
    border-radius: var(--cv-r-md);
    background: none;
    color: var(--cv-system-action-ink);
    font: inherit;
    font-weight: var(--cv-weight-label);
    cursor: pointer;
    transition: background-color var(--cv-dur-fast) var(--cv-ease-out), color var(--cv-dur-fast) var(--cv-ease-out);
  }
  .c2-undelivered-act:hover:not(:disabled) { background: var(--cv-control); color: var(--cv-hover-ink); }
  .c2-undelivered-act:focus-visible { outline: var(--cv-focus-width) solid var(--cv-accent); outline-offset: calc(var(--cv-focus-width) * -1); }
  .c2-undelivered-act:disabled { color: var(--cv-system-ink); cursor: default; }
  .c2-undelivered-note { margin: var(--cv-s1) 0 0; color: var(--cv-system-ink); font-size: var(--cv-type-meta); line-height: var(--cv-leading-meta); text-align: end; }
  @media (prefers-reduced-motion: reduce) {
    .c2-undelivered-act { transition: none; }
  }

  .message-status-window { align-self: stretch; margin-block-start: calc(var(--cv-gap-bubble-stack) * -1); }
  .message-status { display: flex; flex-direction: column; }
  .message-status > :global(.c2-status) { margin-block-start: var(--cv-gap-bubble-stack); }
</style>
