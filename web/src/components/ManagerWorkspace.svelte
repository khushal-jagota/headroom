<script lang="ts">
  import { postOwnerSend } from "../lib/conversation/ownerSend";
  import { selectedRecap } from "../lib/navigation/views/recap.svelte";
  import { createQuery } from "@tanstack/svelte-query";
  import { onMount, onDestroy } from "svelte";
  import { mutateJson, mutateJsonAndWaitForScreen } from "../lib/mutate";
  import { queries } from "../lib/queryCatalogue";
  import PageTickets from "./pageKit/PageTickets.svelte";
  import HolderDocument from "./pageKit/HolderDocument.svelte";
  import {holderPageQuery} from "../lib/pageKit/holderEditing";
  import { createRailHoverController, listenForUserScroll } from "../lib/workspaceRailInteraction";
  import WorkspaceRailHover from "./WorkspaceRailHover.svelte";
  import type { WorkItemTicketFacts } from "../lib/workItemPresentation";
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
  let hoverElement=$state<HTMLDivElement | null>(null);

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

  let hoverTarget = $state<HTMLElement | null>(null);
  let hoverWorkerId = $state<string | null>(null);
  let rawHoverWorker = $derived(shared?.ticketsByParent.get(`manager:${itemId}`)?.find(ticket=>ticket.id===hoverWorkerId) ?? null);
  let hoverVisible = $state(false);
  const hoverBody=selectedRecap(()=>rawHoverWorker?.recap_reference,()=>hoverVisible);
  let hoverWorker=$derived(rawHoverWorker && hoverBody.body!==undefined?{...rawHoverWorker,recap:hoverBody.body}:rawHoverWorker);
  let hoverInstant = $state(false);
  const hover = createRailHoverController<{target:HTMLElement; ticket:WorkItemTicketFacts}>((value, instant) => {
    if (!value.target.isConnected) return;
    hoverTarget = value.target; hoverWorkerId = value.ticket.id;
    hoverVisible = true; hoverInstant = instant;
  }, () => hoverVisible = false);
  onDestroy(() => hover.dispose());
  // A touch hold keeps the preview after the finger lifts (createRailPreviewInput), so a
  // press outside it and its row, or the person's own scrolling, is what dismisses it.
  onMount(() => {
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (hoverVisible && !hoverElement?.contains(target) && !hoverTarget?.contains(target)) hover.leave();
    };
    window.addEventListener("pointerdown", outside);
    const stopUserScroll = listenForUserScroll(window, event => {
      const target = event.target as Node | null;
      // A key on the previewed row itself moves focus, which opens the next preview.
      if (hoverElement?.contains(target) || (event.type === "keydown" && hoverTarget?.contains(target))) return;
      hover.leave();
    });
    return () => { window.removeEventListener("pointerdown", outside); stopUserScroll(); };
  });
  function hoverRow(target: HTMLElement, ticket: WorkItemTicketFacts, immediate = false): void {
    hover.enter({target, ticket}, immediate);
  }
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

  let settleBusy = $state(false);
  let settleError = $state("");
  async function setSettled(settled: boolean): Promise<void> {
    settleBusy = true;
    settleError = "";
    try {
      await mutateJsonAndWaitForScreen(`/api/managers/${encodeURIComponent(itemId)}/settled`, {method:"PATCH",body:{settled}});
    } catch (error) {
      settleError = error instanceof Error ? error.message : "The manager could not be updated.";
    } finally {
      settleBusy = false;
    }
  }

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
            machineId={item.machine_id} movable={!item.settled}
            actions={[{id:"settle", label:item.settled ? "Reopen" : "Settle", disabled:settleBusy, run:()=>void setSettled(!(item.settled??false))}]}
            recap={{text:item.recap, updatedAt:item.recap_updated_at, requestedAt:item.recap_requested_at}}
            error={settleError ? {message: settleError} : null} signal={item.conversation_signal} conversationId={item.conversation_id}>
            {#snippet title()}{item.title}{/snippet}
          </HolderPageHeader>
          </div>

          {#snippet tickets()}
            <section class="manager-workers" aria-label="Workers">
              <PageTickets principal={{ kind: "manager", id: itemId }} publication={displayedView?.publication}
                onHover={(element, id, immediate) => {
                  const ticket = shared?.ticketsByParent.get(`manager:${itemId}`)?.find(candidate=>candidate.id===id);
                  if (ticket) hoverRow(element, ticket, immediate);
                }} onLeave={() => hover.leave()} />
            </section>
          {/snippet}
          {@render tickets()}
          {#if holderPage.data?.page}<div class="manager-content"><HolderDocument holder={{kind:"manager",id:itemId}}/></div>{/if}
          <div class="manager-bands disclosure-bands">
            <details class="disclosure-band goal-band" data-goal-band>
              <summary>Goal<span class="disclosure-band-trailing goal-chevron" aria-hidden="true"></span></summary>
              <div class="disclosure-band-body">
                <div class="manager-goal">
                  <MarkdownBlock text={item.goal} quiet="" />
                </div>
              </div>
            </details>
            <ArtifactsBand owner={{kind:"manager",id:itemId}} />
          </div>
      {/if}
    </ResourceState>
  {#snippet conversation()}
    {#if content.data && (!content.data.id || content.data.id === itemId)}
      {@const persistenceKey = managerConversationKey(itemId, content.data.previous_manager_id)}
      <LiveConversation {historyOwner}
        bind:conversationState
        conversationId={selectedConversationId}
        {persistenceKey}
        uploadOwner={{kind:"manager",id:itemId}}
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

<WorkspaceRailHover bind:element={hoverElement} visible={hoverVisible} instant={hoverInstant} target={hoverTarget} title={hoverWorker?.title ?? ""} kicker={workspace.data?.title ?? "Manager"} worker={hoverWorker} cards={[]} rail={hoverTarget} recapTarget={hoverWorker ? { kind: "ticket", id: hoverWorker.id } : null} onKeepOpen={() => hover.keepOpen()} onLeave={() => hover.leave()} />
<style>
  .manager-workers, .manager-content { margin-top:var(--page-section-gap); }
  .manager-bands { margin-top:var(--page-section-gap); }
  .manager-goal { font-size:var(--type-body); line-height:var(--leading-body); color:var(--tone-primary); max-width:var(--page-prose-measure); }
  .goal-chevron { font-size:var(--type-body); line-height:1; }
  .goal-chevron::before { content:"\203A"; }
  .goal-band[open] > summary .goal-chevron::before { content:"\2304"; }
  .manager-workers :global(summary:focus-visible) { outline:var(--focus-width) solid var(--focus-ring); outline-offset:2px; }
</style>
