<script lang="ts">
  import { getContext, type Snippet } from 'svelte';
  import { DECK_CONTEXT, deckGapOut, type Deck } from '../lib/review/deckMotion';
  import type { NavigationReviewTicketItem } from '../lib/types';
  import { holdDeckWhile } from '../lib/review/deckHold.svelte';
  import { navigationApplication } from '../lib/navigation/application.svelte';

  import { mutateJson } from '../lib/mutate';
  import { workspaceAddress } from '../lib/workspaceAddress';
  import { selectedRecap } from '../lib/navigation/views/recap.svelte';
  import RequestRecapAction from './RequestRecapAction.svelte';
  import Button from './Button.svelte';
  import { shortcutAttributes } from '../lib/keyboard/shortcuts';
  import ReviewPassButton from './ReviewPassButton.svelte';
  import ReviewTopLine from './ReviewTopLine.svelte';
  import InlineEdit from './InlineEdit.svelte';
  import ClampedText from './ClampedText.svelte';
  import MarkdownBlock from './MarkdownBlock.svelte';
  let {item,onSkip,busy=false,children}:{item:NavigationReviewTicketItem;onSkip:()=>void;busy?:boolean;children:Snippet}=$props();
  const navigation=navigationApplication()!;
  const deck=getContext<Deck>(DECK_CONTEXT);
  let record=$derived(navigation.selectors.effective ? navigation.presentationFor(navigation.selectors.effective).rawTicketsById.get(item.ticket_id)?.value : undefined);
  const recapBody=selectedRecap(()=>record && 'recap_reference' in record ? record.recap_reference as import('../lib/navigation/contracts').ViewContentReference|null : null,()=>true);
  let recap=$derived(recapBody.body ?? record?.recap ?? '');
  // The recap text replaces the short one the queue carried, so the card waits for it.
  holdDeckWhile(()=>Boolean(record && 'recap_reference' in record && record.recap_reference) && recapBody.body===undefined && recapBody.error===null);
  async function saveTitle(title:string):Promise<unknown> {
    return mutateJson(`/api/tickets/${item.ticket_id}`,{method:'PATCH',body:{title}});
  }
</script>
<div data-review-ticket-card data-review-item-type="ticket" data-ticket-id={item.ticket_id}>
  <!-- Skip and Open ticket stand at the right of the page's top line, as staging (owner's choice). -->
  <ReviewTopLine>
    {#snippet controls()}
      <div class="review-ticket-decision-line review-ticket-decision-line--top" data-review-top-decisions>
        <ReviewPassButton />
        <Button variant="ghost" data-open-ticket {...shortcutAttributes("openTicket")} href={workspaceAddress({kind:'ticket',id:item.ticket_id})}>Open ticket</Button>
        <Button variant="ghost" data-skip {...shortcutAttributes("skip")} disabled={busy} onclick={onSkip}>Skip</Button>
      </div>
    {/snippet}
  </ReviewTopLine>
  <div class="review-ticket-heading review-page-head"><div class="review-ticket-heading-main">
    <div class="review-ticket-title" data-page-title><InlineEdit value={item.title} placeholder="Untitled" onSave={saveTitle}/></div>
    {#if recap}<ClampedText class="review-recap" contentKey={recap}><MarkdownBlock text={recap}/></ClampedText>{/if}
    {#if item.messages.length}<div class="review-recap-request" data-deck-part out:deckGapOut={{deck}}><RequestRecapAction kind="ticket" id={item.ticket_id}/></div>{/if}
  </div></div>
  {@render children()}
</div>

<style>
  .review-recap-request{display:flex;justify-content:flex-end;margin-top:var(--space-2);font-size:var(--type-sm)}
</style>
