<script lang="ts">
  import { tick } from "svelte";
  import ListboxPicker, {
    type ListboxPickerController,
    type ListboxPickerItem
  } from "./conversation/ListboxPicker.svelte";
  import PickerRail from "./conversation/PickerRail.svelte";
  import PickerRailRow from "./conversation/PickerRailRow.svelte";
  import { ceilingPickerChoices, preferredScopeCeilingFor, type Lifecycle } from "../lib/lifecycle";
  import { holderOptionsFor, holderValue, holderFromValue, holderLabelFor } from "../lib/ceilingHolder";
  import { pendingCeilingApproves, type PendingCeilingIntent } from "../lib/pendingCeiling";
  import { ceilingLabelFor } from "../lib/ceilingPresentation";
  import type { Principal } from "../lib/types";

  // Keep the stage and reviewer visible above both lists. Editing only the
  // reviewer leaves the existing ceiling unchanged.
  let {
    newStage,
    lifecycle = null,
    ceiling = $bindable<string | null>(null),
    holder = $bindable<Principal | null>(null),
    manager = null,
    stageLocked = false,
    below = false,
    document = false,
    triggerLabel = null,
    holderLabel = null,
    pendingStage = null,
    approvalCeiling = null,
    externalTrigger = false,
    controller = $bindable(),
    onComplete
  }: {
    newStage: string | null;
    pendingStage?: string | null;
    approvalCeiling?: string | null;
    externalTrigger?: boolean;
    document?: boolean;
    /** `returnFocus` is where focus goes when the panel closes: an element, or null for the page. */
    controller?: { openApproval: (anchor?: HTMLElement, returnFocus?: HTMLElement | null) => void; openReviewer: (anchor?: HTMLElement) => void; readonly expandedFor: "reviewer" | "approval" | null; readonly controls: string | undefined };
    triggerLabel?: string | null;
    holderLabel?: ((holder: Principal | null) => string) | null;
    lifecycle?: Lifecycle | null;
    ceiling?: string | null;
    holder?: Principal | null;
    manager?: { id: string; title: string } | null;
    stageLocked?: boolean;
    /** Prefer opening downward. The panel flips when that side does not fit. */
    below?: boolean;
    /** Only the halves the user set. A reviewer chosen on its own carries no ceiling. */
    onComplete?: (change: { ceiling?: string; holder: Principal | null; approval?: boolean }) => void;
  } = $props();

  // Everything the reader is part-way through is a draft. Nothing reaches the bound
  // values or `onComplete` until both halves are answered, so a dismissed panel leaves
  // the Ticket exactly as it found it and the closed trigger never shows an unsaved
  // choice.
  let requestedApproval = false;
  let intent = $state<PendingCeilingIntent>("scope");
  let approvalAnchor = $state<HTMLElement | null>(null);
  let requestedPart: "ceiling" | "holder" | null = null;
  function openAt(part: "ceiling" | "holder", approval: boolean, anchor?: HTMLElement, returnFocus?: HTMLElement | null): void {
    picker.close(false);
    approvalAnchor = anchor ?? null;
    requestedApproval = approval;
    requestedPart = part;
    picker.open(returnFocus === undefined ? undefined : { returnFocus });
  }
  controller = {
    openApproval: (anchor?: HTMLElement, returnFocus?: HTMLElement | null) => openAt("ceiling",true,anchor,returnFocus),
    openReviewer: (anchor?: HTMLElement) => openAt("holder",false,anchor),
    get expandedFor() { return !picker?.expanded ? null : intent === "approve" ? "approval" : "reviewer"; },
    get controls() { return picker?.controls; }
  };
  let showing = $state<"ceiling" | "holder">("ceiling");
  let draftCeiling = $state<string | null>(null);
  let draftHolder = $state<Principal | null>(null);
  let ceilingTouched = $state(false);
  let holderTouched = $state(false);
  let picker = $state<ListboxPickerController>(null!);
  let ceilingOptions = $derived(ceilingPickerChoices(lifecycle, pendingStage || newStage, pendingStage !== null));
  let holders = $derived(holderOptionsFor(manager, holder).map((option) => ({
    value: option.value, name: pendingStage ? (holderLabel ? holderLabel(holderFromValue(option.value)) : option.label) : `${option.label}${option.detail ? ` · ${option.detail}` : ""}`, detail:pendingStage ? undefined : option.detail
  })));
  let rows = $derived((showing === "ceiling" ? ceilingOptions : holders) as readonly ListboxPickerItem[]);
  let draftHolderValue = $derived(holderValue(draftHolder ?? holder));
  let selectedValue = $derived(showing === "ceiling" ? draftCeiling : draftHolderValue);
  // The trigger reports the saved ceiling, never a draft.
  let ceilingName = $derived(ceilingLabelFor(lifecycle,ceiling));
  let holderName = $derived(holderLabel ? holderLabel(holder) : holderLabelFor(manager, holder));
  let draftCeilingName = $derived(ceilingLabelFor(lifecycle,draftCeiling));
  let draftHolderName = $derived(holderLabel ? holderLabel(draftHolder ?? holder) : holderLabelFor(manager,draftHolder ?? holder));
  let resolvedTriggerLabel = $derived(triggerLabel ?? (stageLocked
    ? `then ${holderName}`
    : ceiling === "done" ? `Until ${ceilingName}` : `Until ${ceilingName ?? "Choose ceiling"} · then ${holderName}`));

  function preferredCeiling(): string | null {
    return ceiling ?? preferredScopeCeilingFor(lifecycle, newStage) ?? "none";
  }

  // Drafts start and end with the panel, so a dismissal discards them.
  function reset(): void {
    if (requestedPart === null) approvalAnchor = null;
    intent = requestedApproval ? "approve" : "scope";
    requestedApproval = false;
    draftCeiling = intent === "approve" && approvalCeiling ? approvalCeiling : preferredCeiling();
    draftHolder = null;
    ceilingTouched = false;
    holderTouched = false;
    showing = requestedPart ?? (stageLocked ? "holder" : "ceiling");
    requestedPart = null;
  }

  function show(part: "ceiling" | "holder"): void {
    if (part === "ceiling" && stageLocked) return;
    showing = part;
    void tick().then(() => picker.setActiveValue(part === "ceiling" ? draftCeiling : draftHolderValue));
  }

  // The one place a draft is published. A host that saves owns the value: it is told
  // once and the control reads back whatever the Ticket then has, so a refused save
  // cannot leave this trigger claiming a ceiling the Ticket never took. A host that only
  // binds, like the approve row, has nowhere else to keep it, so it is written here.
  function commit(): void {
    const nextHolder = draftHolder ?? holder;
    const nextCeiling = ceilingTouched ? draftCeiling : null;
    if (onComplete) {
      const approves = ceilingTouched && pendingStage !== null && pendingCeilingApproves(lifecycle,pendingStage,ceiling,draftCeiling,ceilingTouched,intent);
      onComplete({ ...(nextCeiling !== null ? { ceiling:nextCeiling } : approves && draftCeiling ? { ceiling:draftCeiling } : {}), holder:nextHolder,
        ...(pendingStage ? { approval:approves } : {}) });
    } else {
      if (nextCeiling !== null) ceiling = nextCeiling;
      holder = nextHolder;
    }
    picker.close();
  }

  // ←→ and Tab move between the two lists, How far and Who reviews.
  function switchList(event: KeyboardEvent): void {
    if (!(event.target instanceof Element) || event.target.getAttribute("role") !== "listbox") return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const toHolder = event.key === "ArrowRight" || (event.key === "Tab" && !event.shiftKey);
    const toCeiling = event.key === "ArrowLeft" || (event.key === "Tab" && event.shiftKey);
    if (!toHolder && !toCeiling) return;
    event.preventDefault();
    event.stopPropagation();
    show(toHolder ? "holder" : "ceiling");
  }

  function choose(value: string): void {
    if (showing === "ceiling") {
      draftCeiling = value;
      ceilingTouched = true;
      if (holderTouched) return commit();
      return show("holder");
    }
    draftHolder = holderFromValue(value);
    holderTouched = true;
    // The approve row starts with no ceiling at all and cannot approve without one, so
    // the unanswered half is asked for rather than guessed. A held stage cannot be
    // asked for, so there the reviewer alone completes the choice.
    if (!ceilingTouched && ceiling === null && !stageLocked) return show("ceiling");
    commit();
  }
</script>

<div class="scope" class:external={externalTrigger} class:document onkeydowncapture={switchList} role="presentation">
<ListboxPicker
  items={rows}
  {selectedValue}
  label={resolvedTriggerLabel}
  listLabel={showing === "ceiling" ? "Ceiling stage" : "Who holds the ceiling"}
  kind="rail"
  hideTrigger={externalTrigger}
  anchor={approvalAnchor}
  {below}
  attributes={{ "data-ceiling-picker": "" }}
  triggerAttributes={{ "data-scope-ceiling": "" }}
  panelAttributes={{ "data-ceiling-picker-panel": "" }}
  bind:controller={picker}
  onOpen={reset}
  onClose={() => { requestedApproval = false; reset(); }}
  onChoose={choose}
  optionAttributes={(choice) => ({
    "data-ceiling-picker-choice": choice.value,
    "data-scope-holder": showing === "holder" ? choice.value : undefined
  })}
>
  {#snippet triggerContent()}
    {#if document}
      <span>Approved until <b>{ceilingName ?? "Choose ceiling"}</b>{#if ceiling !== "done"}, then <b>{holderName}</b> reviews{/if}</span>
    {:else}<span>{resolvedTriggerLabel}</span>{/if}
  {/snippet}
  {#snippet beforeList()}
    <PickerRail label="Parts of the ceiling" attributes={{ "data-ceiling-rail": "" }}>
      <!-- Each rail row keeps its current choice visible while the other half's list
           is open. The active half is also ticked in the list. -->
      <PickerRailRow
        on={showing === "ceiling"}
        dim={stageLocked}
        disabled={stageLocked}
        label="How far"
        detail={draftCeilingName}
        attributes={{
          "data-ceiling-part": "ceiling",
          "aria-pressed": showing === "ceiling" ? "true" : "false",
          "aria-disabled": stageLocked ? "true" : undefined
        }}
        onclick={() => show("ceiling")}
      />
      <PickerRailRow
        on={showing === "holder"}
        label="Who reviews"
        detail={draftHolderName}
        attributes={{
          "data-ceiling-part": "holder",
          "aria-pressed": showing === "holder" ? "true" : "false"
        }}
        onclick={() => show("holder")}
      />
    </PickerRail>
  {/snippet}
  {#snippet optionContent(choice)}
    {#if showing === "holder"}
      {@const option = holders.find((item) => item.value === choice.value)}
      <span>{pendingStage ? choice.name : holderOptionsFor(manager,holder).find((item) => item.value === choice.value)?.label ?? choice.name}</span>
      {#if option?.detail}<small class="holder-detail">{option.detail}</small>{/if}
    {:else}<span>{choice.name}</span>{/if}
  {/snippet}
</ListboxPicker>
</div>

<style>
  /* The approval buttons own the trigger, so the closed picker needs no line box. */
  .scope.external { display:flex; }
  .document { width:100%; }
  .document :global(.listbox-picker) { display:block; width:100%; }
  .document :global([data-scope-ceiling]) { display:block; width:fit-content; max-width:calc(100% + 24px); }
  .document :global(.listbox-picker-chevron) { display:inline-block; vertical-align:middle; width:6px; height:6px; margin-left:4px; font-size:0; border-right:1.5px solid currentColor; border-bottom:1.5px solid currentColor; transform:translateY(-2px) rotate(45deg); }
  .document :global([data-scope-ceiling] b) { font-weight:660; color:var(--text-strong); }
  /* Two equal tabs keep both decisions visible, even when the choices have long names. */
  .scope :global(.listbox-picker-panel.rail) {
    width:min(340px, calc(100vw - 32px)); padding:6px; gap:6px;
    grid-template-columns:minmax(0,1fr); grid-template-rows:auto minmax(0,1fr);
    background:var(--surface-raised); border-radius:18px; box-shadow:var(--shadow-float);
  }
  .scope :global(.picker-rail) { background:none; display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:4px; padding:0; }
  .scope :global(.picker-rail-row) { font-family:var(--font-ui); padding:9px 10px; border-radius:12px; }
  .scope :global(.picker-rail-row-label) { font-size:12px; color:var(--tone-secondary); }
  .scope :global(.picker-rail-row-detail) { max-width:none; font-size:14px; font-weight:550; color:var(--tone-strong); }
  .scope :global(.picker-rail-row.on) { background:var(--state-step); }
  .scope :global(.listbox-picker-list) { padding:0; }
  .scope :global(.listbox-picker-option) { min-height:38px; border-radius:11px; font:450 var(--type-row)/1.4 var(--font-ui); }
  .scope :global(.listbox-picker-option.on) { font-weight:620; }
  .holder-detail { color:inherit; font-size:var(--type-xs); overflow-wrap:anywhere; }
  @media (pointer:coarse) { .scope :global(.listbox-picker-option) { min-height:44px; } }
</style>
