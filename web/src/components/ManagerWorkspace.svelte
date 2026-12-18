<script lang="ts">
  import { messageDraftKey } from "../lib/conversation/composerDraft";
  import { postOwnerSend } from "../lib/conversation/ownerSend";
  import { selectedRecap } from "../lib/navigation/views/recap.svelte";
  import { createQuery } from "@tanstack/svelte-query";
  import { onMount, onDestroy } from "svelte";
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
  let backends = $state<readonly BackendSnapshot[]>([]);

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
  const backendCards = createQuery(() => queries.backends());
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
      loading={workspace.isLoading}
      hasData={workspace.data !== undefined}
      loadingText="Loading manager…"
    >
      {#if workspace.data}
        {@const item = workspace.data}
          <div bind:this={headerElement}>
          <HolderPageHeader owner={{kind:"manager",id:item.id}} place={item.project ?? "No project"} stateFact={item.settled ? "Settled" : null}
            machineId={item.machine_id} settled={item.settled ?? false}
            recap={{text:item.recap, updatedAt:item.recap_updated_at, requestedAt:item.recap_requested_at}}>
            {#snippet title()}{item.title}{/snippet}
          </HolderPageHeader>
          </div>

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
      {/if}
    </ResourceState>
  {#snippet conversation()}
    {#if content.data && (!content.data.id || content.data.id === itemId)}
      {@const persistenceKey = managerConversationKey(messageDraftKey(historyOwner), content.data.previous_manager_id)}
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
    {/if}
  {/snippet}
</ManagerFrame>

<style>
  /* Until the Tickets card knows its counts it cannot take its height, so what stands under it
     waits unseen: it loads in place and shows where it stays, never pushed off the screen. */
  .manager-workers:has(:global([data-tickets-loading])) ~ :is(.manager-content, .manager-bands) { visibility:hidden; }
  /* The page's own text stands above the bands, so they wait for it the same way. */
  .manager-bands.page-waiting { visibility:hidden; }
  .manager-workers, .manager-content { margin-top:var(--page-section-gap); }
  .manager-bands { margin-top:var(--page-section-gap); }
  .manager-goal { padding:var(--cv-s1) var(--list-pad) var(--cv-s2) var(--list-inset); font-size:var(--type-body); line-height:var(--leading-body); color:var(--tone-primary); max-width:var(--page-prose-measure); }
  .manager-goal p { margin:0; }
  .manager-workers :global(summary:focus-visible) { outline:var(--focus-width) solid var(--focus-ring); outline-offset:2px; }
</style>
