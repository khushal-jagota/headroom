<script lang="ts">
  import type { Snippet } from "svelte";
  import "./pageKit/pageList.css";
  import StageMark from "./StageMark.svelte";
  import { fold } from "../lib/motion/fold";
  import TicketFieldBody from "./TicketFieldBody.svelte";
  import type { InlineEditDraft } from "../lib/inlineEditDraft";
  import type { TicketFieldApproval } from "../lib/types";
  import type { FieldStageVisualState } from "../lib/ui";
  import { fieldIsPassedFor, fieldLabelFor, gatingFieldFor, type Lifecycle } from "../lib/lifecycle";

  let {
    name, value, ticketId, draft, ticketStage, approval, lifecycle = null, stageState = "upcoming",
    runLabel, proposal, work, onSaveValue
  }: {
    name: string;
    value?: string;
    ticketId?: string;
    draft?: InlineEditDraft;
    ticketStage: string;
    approval?: TicketFieldApproval;
    lifecycle?: Lifecycle | null;
    stageState?: FieldStageVisualState;
    runLabel?: string | null;
    proposal?: Snippet<[Snippet, boolean, string]>;
    work?: Snippet;
    onSaveValue?: (raw: string, replaced: string) => Promise<unknown>;
  } = $props();

  const approvalLabel = $derived(approval?.method === "explicit_accept" && approval.principal?.kind === "manager"
    ? "Approved by Manager" : approval?.display_label);
  const current = $derived(gatingFieldFor(lifecycle, ticketStage) === name);
  const passed = $derived(fieldIsPassedFor(lifecycle, name, ticketStage));
  // Only a change to this step's current state resets the reader's choice.
  let open = $derived(current);
  const bodyId = $props.id();
  // Mount field editors on first use and keep them through the closing animation.
  let visited = $state(false);
  $effect(() => { if (open && !current) visited = true; });
</script>

{#snippet heading()}
  <button type="button" class="page-line page-heading step disclosure-row" class:current aria-expanded={open}
    aria-controls={bodyId} onclick={() => open = !open}>
    <span class="page-slot"><StageMark state={stageState} /></span>
    <span class="page-name">{fieldLabelFor(lifecycle, name)}</span>
    {#if !proposal && (approvalLabel || runLabel)}
      <span class="page-meta">{approvalLabel || runLabel}</span>
    {/if}
  </button>
{/snippet}

<section class="list-card" class:open class:review={!!proposal} data-field={name} data-stage-state={stageState}
  data-worker-live-card={current || undefined}>
  {#if proposal}
    {@render proposal(heading, open, bodyId)}
  {:else}
    {@render heading()}
    <div class="page-fold" class:open inert={!open} id={bodyId} use:fold={{ open }}>
      <div>
        {#if current && work}
          {@render work()}
        {:else if open || visited}
          <div class="detail" class:page-meta={!passed}>
            <TicketFieldBody {ticketId} {name} {value} {draft} emptyText="Not written yet."
              editable={passed} onSave={onSaveValue} />
          </div>
        {/if}
      </div>
    </div>
  {/if}
</section>

<style>
  :global(.list-card) + .list-card { margin-top:var(--cv-s1); }
  .list-card.review.open { background:var(--cv-surface); }
  .step { flex:1; }
  .current .page-name { font-weight:var(--cv-weight-label); color:var(--cv-narration-ink); }
  .step .page-meta { flex-shrink:0; max-width:50%; text-align:right; }
  .detail { padding:var(--section-pad) var(--list-pad) var(--section-pad) var(--list-inset); }
  @media (max-width:359px) { .step .page-meta { font-size:var(--cv-type-caption); } }
</style>
