<script lang="ts">
  import { messageDraftKey } from "../lib/conversation/composerDraft";
  import { postOwnerSend } from "../lib/conversation/ownerSend";
  import { selectedRecap } from "../lib/navigation/views/recap.svelte";
  import { createQuery } from "@tanstack/svelte-query";
  import { onMount, onDestroy, untrack } from "svelte";
  import { readPage } from "../lib/pageReads";
  import { createPageBody } from "../lib/pageBody.svelte";
  import PageBodyPlaceholder from "./PageBodyPlaceholder.svelte";
  import { mutateJson } from "../lib/mutate";
  import { queries } from "../lib/queryCatalogue";
  import PageTickets from "./pageKit/PageTickets.svelte";
  import HolderDocument from "./pageKit/HolderDocument.svelte";
  import {holderPageQuery} from "../lib/pageKit/holderEditing";
  import { navigationApplication } from "../lib/navigation/application.svelte";
  import type { EffectiveNavigationView } from "../lib/navigation/knowledge";


  import type { ConversationState } from "../lib/conversation/conversationState";
  import {
    type BackendSnapshot,
    type DeliveredMessage,
    type OwnerSendBody
  } from "../lib/conversation/wire";
  import MarkdownBlock from "./MarkdownBlock.svelte";
  import LiveConversation from "./conversation/LiveConversation.svelte";
  import ResourceState from "./ResourceState.svelte";
  import HolderPageHeader from "./pageHeader/HolderPageHeader.svelte";
  import ManagerFrame from "./ManagerFrame.svelte";
  import ArtifactsBand from "./ArtifactsBand.svelte";
  import PageCardRow from "./pageKit/PageCardRow.svelte";
  import type { ManagerWorkspaceContent } from "../lib/types";
  import { managerConversationKey } from "../lib/conversation/managerPersistence";

  export type ManagerWorkspaceResource = {
    data: ManagerWorkspaceContent | undefined;
    error: unknown;
    isLoading: boolean;
  };

  let {
    itemId,
    requestedConversationId = null,
    workspaceResource = null
  }: {
    itemId: string;
    requestedConversationId?: string | null;
    workspaceResource?: ManagerWorkspaceResource | null;
  } = $props();

  const holderPage=createQuery(()=>holderPageQuery({kind:'manager',id:itemId}));
  const ownWorkspace = createQuery(() => ({
    ...queries.managerWorkspaceContent(itemId),
    enabled: workspaceResource === null
  }));
  const navigation=(()=>{
    const context=navigationApplication();
    if(!context) throw new Error('ManagerWorkspace requires the application navigation owner');
    return context;
  })();

  let displayedView=$state.raw<EffectiveNavigationView | undefined>(undefined);
  $effect(()=>{const view=navigation.selectors.effective;if(view) displayedView=view;});
  let shared=$derived(displayedView ? navigation.presentationFor(displayedView) : undefined);
  let rawPublicItem=$derived(shared?.managersById.get(itemId));
  const fullRecap=selectedRecap(()=>rawPublicItem?.recap_reference,()=>true);
  let publicItem=$derived(rawPublicItem?.recap_reference && fullRecap.body===undefined?undefined:rawPublicItem?{...rawPublicItem,recap:fullRecap.body ?? rawPublicItem.recap}:undefined);
  let content=$derived(workspaceResource ?? ownWorkspace);
  let workspace=$derived({data:publicItem && content.data ? {...publicItem,...content.data} : undefined,
    error:fullRecap.error ?? content.error,isLoading:content.isLoading || !publicItem});
  let headerElement=$state<HTMLElement | null>(null);
  // The page draws its line and title at once from what the sidebar holds. The rest waits for what
  // the page reads (lib/pageReads) and comes in one piece: at once when the reads were done before
  // the page drew, or with a short fade when they come after it.
  const body = createPageBody(readPage({ openManagerId: untrack(() => itemId), markedTicketId: null, chiefMarked: false }, navigation), () => workspace.data !== undefined);
  const bodyComesLate = body.comesLate;
  let whole = $derived(body.whole);

  const startValues = createQuery(() => queries.managerConversationStartValues(itemId));
  let conversationId = $state<string | null>(null);
  let selectedPastConversationId = $state<string | null>(null);
  let selectedConversationId = $derived(selectedPastConversationId ?? conversationId);
  let historyOwner=$derived({kind:'manager' as const,id:itemId});
  $effect(()=>navigation.owner.setDemand('manager',{selected:historyOwner,selected_conversation_id:selectedPastConversationId,windows:[]}));
  onDestroy(()=>navigation.owner.setDemand('manager',undefined));
  let conversationState = $state<ConversationState>("rest");
  let requestedConversationApplied: string | null | undefined;
  $effect(() => {
    if (!workspace.data || requestedConversationApplied === requestedConversationId) return;
    requestedConversationApplied = requestedConversationId;
    selectedPastConversationId = requestedConversationId && requestedConversationId !== workspace.data.conversation_id ? requestedConversationId : null;
    if (requestedConversationId) conversationState = "opened";
  });
  const backendCards = createQuery(() => queries.backends());
  // Starts from the cache, so a composer whose backends are known names its model in its first frame.
  let backends = $state<readonly BackendSnapshot[]>(untrack(() => backendCards.data ?? []));

  let observedPointer=$state<string | null>(null);
  $effect(() => {
    const item=publicItem;
    if(!item) return;
    const identity=JSON.stringify([itemId,item.conversation_id]);
    if(identity!==observedPointer) {
      observedPointer=identity;
      conversationId=item.conversation_id;
    }
  });

  // The cards follow the change signal, so a usage refresh in progress ends on screen too.
  $effect(() => { if (backendCards.data) backends = backendCards.data; });

  async function sendMessage(body: OwnerSendBody): Promise<DeliveredMessage> {
    return postOwnerSend(`/api/managers/${encodeURIComponent(itemId)}/conversation/send`, body);
  }

  async function newConversation(): Promise<boolean> {
    const result = await mutateJson<{conversation_id: string | null}>(
      `/api/managers/${encodeURIComponent(itemId)}/conversation/reset`, {method:"POST"});
    conversationId = result.conversation_id;
    return result.conversation_id !== null;
  }

</script>

<ManagerFrame
  class="manager-resource-workspace"
  bind:conversationState
  data-manager-workspace={itemId}
  data-manager-view={itemId}
>
    <ResourceState shape="document"
      error={workspace.error}
      loading={!rawPublicItem}
      hasData={rawPublicItem !== undefined}
      loadingText="Loading manager…"
    >
      {#if rawPublicItem}
          {@const head = rawPublicItem}
          <div bind:this={headerElement}>
          <HolderPageHeader owner={{kind:"manager",id:head.id}} name={head.title} place={head.project ?? "No project"} stateFact={head.settled ? "Settled" : null}
            machineId={whole ? workspace.data?.machine_id : undefined} settled={head.settled ?? false} recapArrives={bodyComesLate}
            recap={whole && workspace.data ? {text:workspace.data.recap, updatedAt:workspace.data.recap_updated_at, requestedAt:workspace.data.recap_requested_at} : undefined}>
            {#snippet title()}{head.title}{/snippet}
          </HolderPageHeader>
          </div>
      {/if}
      {#if body.placeholder}<PageBodyPlaceholder loadingText="Loading manager…" />{/if}
      {#if whole && workspace.data}
        {@const item = workspace.data}
          <div class:page-arrives={bodyComesLate}>

          {#snippet tickets()}
            <section class="manager-workers" aria-label="Workers">
              <PageTickets principal={{ kind: "manager", id: itemId }} />
            </section>
          {/snippet}
          {@render tickets()}
          {#if holderPage.data?.page}<div class="manager-content"><HolderDocument holder={{kind:"manager",id:itemId}}/></div>{/if}
          <div class="page-list manager-bands" class:page-waiting={holderPage.isPending}>
            <PageCardRow icon="flag" name="Goal" meta={item.goal.trim() ? undefined : "Not set"} data-goal-band>
              <div class="manager-goal">
                {#if item.goal.trim()}<MarkdownBlock text={item.goal} quiet="" />{:else}<p class="page-meta">No goal set.</p>{/if}
              </div>
            </PageCardRow>
            <ArtifactsBand owner={{kind:"manager",id:itemId}} />
          </div>
          </div>
      {/if}
    </ResourceState>
  {#snippet conversation()}
    {#if whole && content.data && (!content.data.id || content.data.id === itemId)}
      {@const persistenceKey = managerConversationKey(messageDraftKey(historyOwner), content.data.previous_manager_id)}
      <div class="manager-conversation" class:page-arrives={bodyComesLate}>
      <LiveConversation {historyOwner}
        bind:conversationState
        conversationId={selectedConversationId}
        {persistenceKey}
        uploadOwner={historyOwner}
        readOnly={selectedPastConversationId !== null}
        bind:selectedPastConversationId
        label="Manager"
        title={workspace.data?.title ?? null}
        composerPlaceholder={workspace.data?.title ? `Message ${workspace.data.title}…` : "Message this manager…"}
        bind:backends
        startValues={startValues.data ?? null}
        senderLabel="owner"
        {sendMessage}
        onNewConversation={newConversation}
      />
      </div>
    {/if}
  {/snippet}
</ManagerFrame>

<style>
  /* The page's own text stands above the bands, so they wait for it the same way. */
  .manager-bands.page-waiting { visibility:hidden; }
  /* Holds the conversation in the layer's flex column, so it can fade in with the page's body. */
  .manager-conversation { display:flex; flex-direction:column; flex:1; min-height:0; min-width:0; }
  .manager-workers, .manager-content { margin-top:var(--page-section-gap); }
  .manager-bands { margin-top:var(--page-section-gap); }
  .manager-goal { padding:var(--cv-s1) var(--list-pad) var(--cv-s2) var(--list-inset); font-size:var(--type-body); line-height:var(--leading-body); color:var(--tone-primary); max-width:var(--page-prose-measure); }
  .manager-goal p { margin:0; }
  .manager-workers :global(summary:focus-visible) { outline:var(--focus-width) solid var(--focus-ring); outline-offset:2px; }
</style>
