<script lang="ts">
  import { messageDraftKey } from "../lib/conversation/composerDraft";
  import { postOwnerSend } from "../lib/conversation/ownerSend";
  /** The Chief of Staff's conversation, wherever the Chief is shown.
   *
   * There is nothing here a Ticket does not also have: the same pane, the same two doors,
   * and a conversation the server records against the Chief the way it records a Ticket's
   * against its row. What it starts as comes from the Chief's own managed settings, and
   * this asks the server what that is rather than guessing, so the backend and the models
   * shown before anybody types are the ones a first message would actually run on.
   *
   * It stays separate from the Agents layout because this component owns the canonical
   * Chief conversation while the route owns roster selection and responsive navigation.
   */
  import { onDestroy, untrack } from "svelte";
  import { navigationApplication } from "../lib/navigation/application.svelte";

  import { createQuery } from "@tanstack/svelte-query";
  import HolderDocument from './pageKit/HolderDocument.svelte';
  import {holderPageQuery} from '../lib/pageKit/holderEditing';
  import HolderPageHeader from "./pageHeader/HolderPageHeader.svelte";
  import ManagerFrame from "./ManagerFrame.svelte";
  import type { ConversationState } from "../lib/conversation/conversationState";
  import PageTickets from "./pageKit/PageTickets.svelte";
  import LiveConversation from "./conversation/LiveConversation.svelte";
  import { mutateJson } from "../lib/mutate";
  import { queries } from "../lib/queryCatalogue";
  import {
    type BackendSnapshot,
    type DeliveredMessage,
    type OwnerSendBody
  } from "../lib/conversation/wire";

  import type { ViewerTarget } from "../lib/filePreview";
  let { requestedConversationId = null, openedFile = null, onOpenFile }: { requestedConversationId?: string | null; openedFile?: ViewerTarget | null; onOpenFile?: (file: ViewerTarget | null) => void } = $props();
  const navigation = (() => {
    const value = navigationApplication();
    if (!value) throw new Error("Chief conversation requires the application navigation owner");
    return value;
  })();

  let root = $state<HTMLElement | null>(null);
  let displayed = $state.raw<import("../lib/navigation/knowledge").EffectiveNavigationView | null>(null);
  $effect(() => { const view = navigation.selectors.effective; if (view) displayed = view; });
  let chief = $derived(displayed ? navigation.presentationFor(displayed).chief : null);
  $effect(()=>navigation.owner.setDemand('chief',{selected:{kind:'chief',id:'chief'},selected_conversation_id:selectedPastConversationId,windows:[]}));
  onDestroy(()=>navigation.owner.setDemand('chief',undefined));
  let conversationState = $state<ConversationState>("rest");
  let conversationId = $state<string | null>(null);
  let selectedPastConversationId = $state<string | null>(null);
  let shownConversationId = $derived(selectedPastConversationId ?? conversationId);
  let requestedConversationApplied: string | null | undefined;
  $effect(() => {
    if (!chief || requestedConversationApplied === requestedConversationId) return;
    requestedConversationApplied = requestedConversationId;
    selectedPastConversationId = requestedConversationId && requestedConversationId !== chief.conversation_id ? requestedConversationId : null;
    if (requestedConversationId) conversationState = "opened";
  });
  let observedPointer: string | undefined = $state();
  const backendCards = createQuery(() => queries.backends());
  // Starts from the cache, so a composer whose backends are known names its model in its first frame.
  let backends = $state<readonly BackendSnapshot[]>(untrack(() => backendCards.data ?? []));
  // What a conversation for the Chief would start on. It is a query rather than a read on
  // arrival because the owner changes it on the Config screen, and this must not go on
  // showing what the Chief was configured on before they did.
  const startValues = createQuery(() => queries.chiefConversationStartValues());
  const chiefPage=createQuery(()=>holderPageQuery({kind:'chief',id:'chief'}));
  const chiefSettings = createQuery(() => queries.chiefSettings());

  $effect(() => {
    if (!chief) return;
    const pointer = JSON.stringify(chief.conversation_id);
    if (pointer !== observedPointer) {
      observedPointer = pointer;
      conversationId = chief.conversation_id;
    }
  });

  async function sendToTheChief(body: OwnerSendBody): Promise<DeliveredMessage> {
    return postOwnerSend("/api/chief/conversation/send", body);
  }
  async function newConversation():Promise<void> {
    await mutateJson("/api/chief/conversation/reset",{method:"POST"});
    conversationId=null;
  }

  // The cards follow the change signal, so a usage refresh in progress ends on screen too.
  $effect(() => { if (backendCards.data) backends = backendCards.data; });
</script>

<div class="chief-workspace-host" bind:this={root}>
<ManagerFrame class="chief-workspace" bind:conversationState {openedFile} {onOpenFile}>
  <HolderPageHeader owner={{kind:"chief"}} name="Chief of Staff"
    machineId={chiefSettings.data?.machine_id}
    recap={chiefSettings.data && {text: chiefSettings.data.recap, updatedAt: chiefSettings.data.recap_updated_at, requestedAt: chiefSettings.data.recap_requested_at}}>
    {#snippet title()}Chief of Staff{/snippet}
  </HolderPageHeader>
  <section class="manager-workers" aria-label="Workers">
    <PageTickets principal={{ kind: "chief", id: "chief" }} />
  </section>
  {#if chiefPage.data?.page}<div class="manager-content"><HolderDocument holder={{kind:"chief",id:"chief"}}/></div>{/if}
  {#snippet conversation()}
  <LiveConversation
    ownerLoading={!chief}
    bind:conversationState
    conversationId={shownConversationId}
    bind:selectedPastConversationId
    readOnly={selectedPastConversationId !== null}
    persistenceKey={messageDraftKey({ kind: "chief", id: "chief" })}
    uploadOwner={{kind:"chief",id:"chief"}}
    label="Chief of Staff"
    bind:backends
    startValues={startValues.data ?? null}
    senderLabel="owner"
    sendMessage={sendToTheChief}
    onNewConversation={newConversation}
  />

  {/snippet}
</ManagerFrame>
</div>
<style>
  .chief-workspace-host { display:contents; }
  .manager-workers, .manager-content { margin-top:var(--page-section-gap); }
</style>
