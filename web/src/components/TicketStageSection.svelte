<script lang="ts">
  import Disclosure from "./Disclosure.svelte";
  import StageMark from "./StageMark.svelte";
  import TicketFieldBody from "./TicketFieldBody.svelte";
  import type { InlineEditDraft } from "../lib/inlineEditDraft";
  import type { TicketFieldApproval } from "../lib/types";
  import { type FieldStageVisualState } from "../lib/ui";
  import {
    fieldIsPassedFor,
    fieldLabelFor,
    gatingFieldFor,
    type Lifecycle
  } from "../lib/lifecycle";

  let {
    name,
    value,
    ticketId,
    draft,
    ticketStage,
    approval,
    lifecycle = null,
    stageState = "upcoming",
    emptyText = "Not written yet.",
    editableValue = true,
    runLabel = null,
    runLabelAttention = false,
    readerLeftItOpen = null,
    onReaderToggle,
    onSaveValue
  }: {
    name: string;
    value?: string;
    ticketId?: string;
    draft?: InlineEditDraft;
    ticketStage: string;
    approval?: TicketFieldApproval;
    lifecycle?: Lifecycle | null;
    stageState?: FieldStageVisualState;
    emptyText?: string;
    editableValue?: boolean;
    runLabel?: string | null;
    runLabelAttention?: boolean;
    /** How the reader last left this stage, when they have touched it. A settling stage
     *  moves into the fold above and is rebuilt there, so the answer is kept by the
     *  screen rather than by this component. */
    readerLeftItOpen?: boolean | null;
    onReaderToggle?: (open: boolean) => void;
    /** `replaced` is the settled text the editor showed when the edit began. */
    onSaveValue?: (raw: string, replaced: string) => Promise<unknown>;
  } = $props();

  let approvalLabel = $derived(approval?.method === "explicit_accept" && approval.principal?.kind === "manager"
    ? "Approved by Manager"
    : approval?.display_label);
  let fieldLabel = $derived(fieldLabelFor(lifecycle, name));
  let isBrief = $derived(name === "brief");
  let isGating = $derived(gatingFieldFor(lifecycle, ticketStage) === name);
  let passed = $derived(fieldIsPassedFor(lifecycle, name, ticketStage));
  let defaultOpen = $derived(readerLeftItOpen ?? isGating);

</script>

<Disclosure
  variant={isBrief ? "brief" : "stage"}
  class={isBrief ? "disclosure-band" : ""}
  lazy
  {defaultOpen}
  {onReaderToggle}
  chevron="none"
  data-field={name}
  data-stage-state={stageState}
>
  {#snippet summary()}
    {#if !isBrief}<StageMark state={stageState} />{/if}
    <span class="disclosure-stage-name">{fieldLabel}</span>
    {#if approvalLabel}
      <span class="ticket-field-approval">{approvalLabel}</span>
    {/if}
    {#if runLabel}
      <span
        class="ticket-stage-run"
        class:ticket-stage-run--attention={runLabelAttention}
        data-stage-run-label={runLabel}
      >
        {runLabel}
      </span>
    {/if}
  {/snippet}
  <TicketFieldBody {ticketId} {name} {value} {draft} {emptyText}
    editable={editableValue && passed} onSave={onSaveValue} />
</Disclosure>

<style>
  .ticket-field-approval {
    font-family: var(--font-ui);
    font-size: var(--type-sm);
    font-weight: var(--weight-small);
    color: var(--text-faintest);
    margin-left: auto;
    text-align: right;
  }

  @media (max-width: 420px) {
    .ticket-field-approval {
      font-size: var(--type-xs);
      max-width: 52%;
      overflow-wrap: anywhere;
    }
  }
</style>
