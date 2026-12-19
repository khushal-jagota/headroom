<script lang="ts">
  import { untrack } from "svelte";
  import { messageDraftKey } from "../lib/conversation/composerDraft";
  import { ownerSendPath, postOwnerSend } from "../lib/conversation/ownerSend";
  /** A managed file outside an existing conversation pane belongs beside its owner's
   * current conversation. Opening the file leaves that conversation at rest. */
  import { createQuery } from "@tanstack/svelte-query";
  import ManagerFrame from "../components/ManagerFrame.svelte";
  import LiveConversation from "../components/conversation/LiveConversation.svelte";
  import ErrorLine from "../components/ErrorLine.svelte";
  import { shownReadError } from "../lib/connectionSign";
  import { queries } from "../lib/queryCatalogue";
  import type { ManagedFileTarget, ViewerTarget } from "../lib/filePreview";
  import { targetFromPreviewQuery, previewHashHref } from "../lib/filePreview";
  import { managerConversationKey } from "../lib/conversation/managerPersistence";

  import type { ConversationState } from "../lib/conversation/conversationState";
  import { type BackendSnapshot, type DeliveredMessage, type OwnerSendBody } from "../lib/conversation/wire";

  let { target: suppliedTarget = null, onClose }: {
    target?: ManagedFileTarget | null;
    onClose?: () => void;
  } = $props();
  function parseTarget(): ManagedFileTarget | null {
    const queryIndex = window.location.hash.indexOf("?");
    return targetFromPreviewQuery(new URLSearchParams(queryIndex >= 0 ? window.location.hash.slice(queryIndex + 1) : ""));
  }
  let target = $derived(suppliedTarget ?? parseTarget());
  let ticketId = $derived(target?.kind === "ticket-file" ? target.ticketId : "");
  let managerId = $derived(target?.kind === "manager-file" ? target.managerId : "");
  let chiefOwned = $derived(target?.kind === "chief-file");
  const chief = createQuery(() => ({ ...queries.chiefConversation(), enabled: chiefOwned }));
  const ticket = createQuery(() => ({ ...queries.ticket(ticketId), enabled: Boolean(ticketId), retry: false }));
  const manager = createQuery(() => ({ ...queries.managerWorkspace(managerId), enabled: Boolean(managerId), retry: false }));
  const currentManager = $derived(manager.data?.id === managerId || manager.data?.previous_manager_id === managerId
    ? manager.data : undefined);
  const ticketStart = createQuery(() => ({ ...queries.ticketConversationStartValues(ticketId), enabled: Boolean(ticketId) }));
  const managerStart = createQuery(() => ({ ...queries.managerConversationStartValues(currentManager?.id ?? ""), enabled: Boolean(currentManager) }));
  const chiefStart = createQuery(() => ({ ...queries.chiefConversationStartValues(), enabled: chiefOwned }));
  let owner = $derived(ticketId && ticket.data?.id === ticketId ? { kind: "ticket" as const, id: ticketId, title: ticket.data.title, conversationId: ticket.data.conversation_id, locale: ticket.data.locale }
    : currentManager ? { kind: "manager" as const, id: currentManager.id, title: currentManager.title, conversationId: currentManager.manager.conversation_id }
    : chiefOwned && chief.data ? { kind: "chief" as const, id: "chief", title: "Chief of Staff", conversationId: chief.data.conversation_id }
    : null);
  let ownerError = $derived(ticketId ? ticket.error : managerId ? manager.error : chief.error);
  let ownerLoaded = $derived(ticketId ? ticket.isSuccess : managerId ? manager.isSuccess : chief.isSuccess);
  let startValues = $derived(ticketId ? ticketStart.data : managerId ? managerStart.data : chiefStart.data);
  let shownFile = $state<ViewerTarget | null>(null);
  let conversationState = $state<ConversationState>("rest");
  const backendCards = createQuery(() => queries.backends());
  // Starts from the cache, so a composer whose backends are known names its model in its first frame.
  let backends = $state<readonly BackendSnapshot[]>(untrack(() => backendCards.data ?? []));
  // A send can assign the first conversation before its owner query catches up.
  // Subsequent canonical pointer changes still replace that transient assignment.
  let observedPointer = "";
  $effect(() => {
    const pointer = owner ? JSON.stringify([owner.kind, owner.id, owner.conversationId]) : "";
    if (pointer !== observedPointer) {
      observedPointer = pointer;
    }
  });
  let identity = $derived(target ? previewHashHref(target) : "");
  $effect(() => { identity; shownFile = target; conversationState = "rest"; });
  // The cards follow the change signal, so a usage refresh in progress ends on screen too.
  $effect(() => { if (backendCards.data) backends = backendCards.data; });

  function close(): void {
    if (onClose) onClose();
    else window.location.hash = "#/workspace";
  }
  function changeFile(file: ViewerTarget | null): void {
    if (!file) close();
    else shownFile = file;
  }
  async function sendMessage(body: OwnerSendBody): Promise<DeliveredMessage> {
    if (!owner || ownerError) throw new Error("The artifact's conversation is unavailable.");
    return postOwnerSend(ownerSendPath(owner), body);
  }
</script>

<section class="file-preview-route" data-file-preview-route>
  {#if target}
    <ManagerFrame openedFile={shownFile} onOpenFile={changeFile} bind:conversationState>
      <p>{owner?.title ?? "Artifact"}</p>
      {#snippet conversation()}
        {#if owner && !ownerError}
          {#key identity}
            {@const persistenceKey = owner.kind === "manager"
              ? managerConversationKey(messageDraftKey(owner), currentManager?.previous_manager_id)
              : messageDraftKey(owner)}
            <LiveConversation bind:conversationState conversationId={owner.conversationId}
              {persistenceKey} uploadOwner={{kind: owner.kind, id: owner.id}}
              label={owner.title} title={owner.title} locale={"locale" in owner ? owner.locale : undefined}
              composerPlaceholder={`Message ${owner.title}...`} {backends} startValues={startValues ?? null}
              senderLabel="owner" {sendMessage} />
          {/key}
        {:else if ownerError || ownerLoaded}
          <p data-artifact-owner-unavailable>The artifact's conversation is unavailable.</p>
          {#if shownReadError(ownerError, owner !== null)}<ErrorLine error={ownerError} />{/if}
        {:else}<p>Loading the artifact's conversation…</p>{/if}
      {/snippet}
    </ManagerFrame>
  {:else}<div class="quiet-line">file preview not found</div>{/if}
</section>

<style>
  .file-preview-route { flex:1; width:100%; height:100%; min-height:0; display:flex; flex-direction:column; }
</style>
