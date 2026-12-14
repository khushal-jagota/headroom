<script lang="ts">
  import { tick } from "svelte";
  import {
    type ModelPickerChoice,
    type ModelPickerView
  } from "../../lib/conversation/modelPicker";
  import { effortOptionsFor } from "../../lib/conversation/composer";
  import { readBackends, type BackendModel, type BackendSnapshot, type ConversationBackendKey } from "../../lib/conversation/wire";
  import { failureNote, refreshUsageAccounts } from "../../lib/usage/usageAccounts";
  import RefreshIcon from "../RefreshIcon.svelte";
  import BackendMark from "./BackendMark.svelte";
  import ListboxPicker, {
    type ListboxPickerController,
    type ListboxPickerItem
  } from "./ListboxPicker.svelte";
  import PickerRail from "./PickerRail.svelte";
  import PickerRailRow from "./PickerRailRow.svelte";
  import UsageRings from "./UsageRings.svelte";
  import { windowCoversModel } from "../../lib/conversation/usagePresentation";

  let {
    readError = null,
    onRetry,
    view,
    snapshots = $bindable(),
    models,
    backendEffortOptions,
    disabled = false,
    keepOpenWhenDisabled = false,
    showUsage = false,
    tonedMark = false,
    below = false,
    align = "left",
    chevron = "typed",
    label = "Model",
    attributes = {},
    onOpen,
    afterChoose,
    onChooseBackend,
    onChooseModel
  }: {
    /** Scoped transport failure; it supplies no canonical launch judgment. */
    readError?: string | null;
    onRetry?: () => Promise<void>;
    view: ModelPickerView;
    snapshots: readonly BackendSnapshot[];
    models: readonly BackendModel[];
    backendEffortOptions: readonly string[];
    disabled?: boolean;
    /** Keep an open backend catalogue visible while a persisted selection saves. */
    keepOpenWhenDisabled?: boolean;
    /** Which chevron the trigger draws. The composer asks for the drawn one so its rail
     *  matches the icons beside it; the setup screens keep the typed caret they had. */
    chevron?: "typed" | "drawn" | "none";
    /** Usage belongs only beside the run choice in the conversation composer. */
    showUsage?: boolean;
    /** The composer draws the provider mark in its chip's text tone rather than its colours. */
    tonedMark?: boolean;
    below?: boolean;
    align?: "left" | "right";
    label?: string;
    attributes?: Record<string, string | undefined>;
    onOpen?: () => void;
    afterChoose?: () => void;
    onChooseBackend: (
      backend: ConversationBackendKey,
      defaults: { model: string | null; reasoningEffort: string | null }
    ) => void;
    onChooseModel: (model: string, reasoningEffort: string | null) => void;
  } = $props();

  let showing = $state<"models" | "efforts">("models");
  let pendingProvider = $state<string | null>(null);
  let pendingModel = $state<string | null>(null);
  let feedback = $state<string | null>(null);
  let refreshing = $state(false);
  let picker = $state<ListboxPickerController>(null!);

  let displayed = $derived({
    backendKey: view.backendKey,
    model: view.modelValue,
    reasoningEffort: view.reasoningEffort || null
  });
  let currentEffort = $derived(displayed.reasoningEffort);
  let activeBackendKey = $derived(displayed.backendKey);
  let activeBackendName = $derived(view.backendName);
  let effortRows = $derived(view.offersReasoning
    ? effortOptionsFor(models, pendingModel ?? displayed.model ?? "", backendEffortOptions)
    : []);
  let currentProvider = $derived(view.providers.find(group =>
    group.models.some(model => model.value === displayed.model)
  ));
  let provider = $derived(view.providers.find(group => group.key === pendingProvider)
    ?? currentProvider ?? view.providers[0]);
  let rows = $derived<readonly ListboxPickerItem[]>(
    showing === "models" ? provider?.models ?? view.models : effortRows
  );
  let chosenValue = $derived(showing === "models" ? displayed.model : currentEffort ?? "");
  let triggerFace = $derived(view.face);
  // The Usage page's refresh. It spins while this picker asked, or while any account it shows
  // is being checked by a refresh started anywhere.
  let usageChecking = $derived(showUsage && snapshots.some((snapshot) => snapshot.cached_usage?.checking === true));
  let usageBusy = $derived(refreshing || usageChecking);
  /** An account whose refresh failed keeps its figures, and the foot names it. */
  let usageFailures = $derived(showUsage
    ? view.backends.flatMap((backend) => {
        const usage = snapshotFor(backend.key)?.cached_usage;
        const note = usage && !usage.checking ? failureNote(usage, Date.now()) : null;
        return note && showsBackendUsage(backend.key) ? [`${backend.name}: ${note}`] : [];
      }).join(" · ") || null
    : null);
  let foot = $derived(feedback ?? readError ?? (showing === "models" ? view.emptyReason : null) ?? usageFailures);
  let pickerBusy = $derived(disabled);

  function snapshotFor(key: ConversationBackendKey): BackendSnapshot | null {
    return snapshots.find((snapshot) => snapshot.backend_key === key) ?? null;
  }

  function showsBackendUsage(key: ConversationBackendKey): boolean {
    return snapshotFor(key)?.identity?.status !== "unauthenticated";
  }

  function hasModelUsage(modelId: string): boolean {
    const snapshot = view.backendKey === null ? null : snapshotFor(view.backendKey);
    if (snapshot?.identity?.status === "unauthenticated") return false;
    return snapshot?.cached_usage?.windows.some(
      (window) => windowCoversModel(window, modelId)
    ) ?? false;
  }

  function preparePanel(): void {
    onOpen?.();
    pendingProvider = null;
    showing = "models";
    pendingModel = null;
    feedback = null;
  }

  function take(choice: ModelPickerChoice): void {
    if (disabled) return;
    if (showing === "models") {
      const efforts = view.offersReasoning ? effortOptionsFor(models, choice.value, backendEffortOptions) : [];
      if (!efforts.length) {
        finish(choice.value, null);
        return;
      }
      pendingModel = choice.value;
      showing = "efforts";
      void tick().then(() => picker.setActiveValue(currentEffort ?? ""));
      return;
    }
    finish(pendingModel ?? displayed.model ?? "", choice.value);
  }

  function finish(model: string, effort: string | null): void {
    onChooseModel(model, effort);
    pendingModel = null;
    picker.close(!afterChoose);
    if (afterChoose) void tick().then(afterChoose);
  }

  function chooseBackend(key: ConversationBackendKey, _unavailableReason: string | null): void {
    if (disabled) return;
    if (view.backendLocked && key !== activeBackendKey) {
      feedback = _unavailableReason;
      return;
    }
    if (key !== activeBackendKey) onChooseBackend(key, {model: null, reasoningEffort: null});
    showModels(null);
  }

  function showModels(key: string | null): void {
    feedback = null;
    showing = "models";
    pendingModel = null;
    pendingProvider = key;
    void tick().then(() => picker.setActiveValue(displayed.model));
  }

  function showReasoning(): void {
    if (disabled) return;
    feedback = null;
    pendingModel = null;
    showing = "efforts";
    void tick().then(() => picker.setActiveValue(currentEffort ?? ""));
  }

  async function runRefresh(): Promise<void> {
    if (refreshing) return;
    refreshing = true;
    feedback = null;
    try {
      // The one refresh: every machine's cards and every account's figures.
      await refreshUsageAccounts();
      if (onRetry) await onRetry();
      else snapshots = await readBackends();
    } catch (error) {
      feedback = error instanceof Error ? error.message : "The read failed. Check again.";
    } finally { refreshing = false; }
    await tick();
    picker.focusList();
  }
</script>

<ListboxPicker
  items={rows}
  selectedValue={chosenValue}
  {disabled}
  selectionDisabled={pickerBusy}
  {keepOpenWhenDisabled}
  label={`${label}: ${activeBackendName} ${triggerFace}`.trim()}
  listLabel={showing === "models" ? "Models" : "Reasoning efforts"}
  kind="rail"
  {chevron}
  {below}
  {align}
  attributes={{ "data-conversation-model-picker": "", ...attributes }}
  panelBusy={pickerBusy}
  bind:controller={picker}
  triggerAttributes={{ "data-conversation-picker-trigger": "" }}
  panelAttributes={{ "data-conversation-picker-panel": "" }}
  optionAttributes={(choice, active, selected) => ({
    "data-conversation-picker-choice": choice.value,
    "data-conversation-picker-active": active ? "true" : undefined,
    "data-conversation-picker-chosen": selected ? "true" : undefined
  })}
  onOpen={preparePanel}
  onChoose={(value) => {
    const choice = rows.find((row) => row.value === value);
    if (choice) take(choice as ModelPickerChoice);
  }}
>
  {#snippet triggerContent(open)}
    {#if view.backendMark}<BackendMark mark={view.backendMark} toned={tonedMark} />{/if}
    {#if triggerFace}<span class="model-picker-face">{view.modelFace}{#if view.effortFace}{" "}<span class="model-picker-effort">{view.effortFace}</span>{/if}</span>{/if}
  {/snippet}
  {#snippet beforeList()}
    <PickerRail label="Backend and reasoning" attributes={{ "data-conversation-backend-rail": "" }}>
      {#each view.backends as backend (backend.key)}
        <PickerRailRow
          held={backend.key === activeBackendKey}
          on={backend.key === activeBackendKey && !provider && showing === "models"}
          dim={view.backendLocked && backend.key !== activeBackendKey}
          disabled={pickerBusy}
          label={backend.name}
          attributes={{
            "data-conversation-backend": backend.key,
            "data-conversation-backend-showing": backend.key === activeBackendKey ? "true" : undefined,
            "aria-pressed": backend.key === activeBackendKey && !provider && showing === "models" ? "true" : "false",
            "aria-disabled": view.backendLocked && backend.key !== activeBackendKey ? "true" : undefined
          }}
          onclick={() => chooseBackend(backend.key, backend.unavailableReason)}
        >
          {#snippet icon()}<BackendMark mark={backend.mark} />{/snippet}
          {#snippet trailing()}
            {#if showUsage && showsBackendUsage(backend.key)}
              <UsageRings windows={snapshotFor(backend.key)?.cached_usage?.windows ?? []} checking={snapshotFor(backend.key)?.cached_usage?.checking ?? false} compact />
            {/if}
          {/snippet}
        </PickerRailRow>
        {#if backend.key === activeBackendKey && provider}
          <div class="model-picker-providers" role="group" aria-label="Providers">
            {#each view.providers as group (group.key)}
              <PickerRailRow
                label={group.name}
                on={group.key === provider.key && showing === "models"}
                disabled={pickerBusy}
                attributes={{ "aria-pressed": group.key === provider.key && showing === "models" ? "true" : "false" }}
                onclick={() => showModels(group.key)}
              >
                {#snippet icon()}{#if group.mark}<BackendMark mark={group.mark} />{/if}{/snippet}
              </PickerRailRow>
            {/each}
          </div>
        {/if}
      {/each}
      <div class="model-picker-tools">
        <PickerRailRow
          disabled={pickerBusy || usageBusy}
          label="Refresh"
          attributes={{
            "data-conversation-picker-refresh": "",
            "aria-busy": usageBusy ? "true" : "false"
          }}
          onclick={() => void runRefresh()}
        >
          {#snippet icon()}<RefreshIcon spinning={usageBusy} size={13} />{/snippet}
        </PickerRailRow>
        {#if effortRows.length && provider?.key === currentProvider?.key}
        <PickerRailRow
          on={showing === "efforts"}
          disabled={pickerBusy}
          label="Reasoning"
          attributes={{
            "data-conversation-picker-reasoning": "",
            "aria-pressed": showing === "efforts" ? "true" : "false",
          }}
          onclick={showReasoning}
        >
          {#snippet icon()}
            <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3.5 14h3.4v6.5H3.5Zm6.8-4h3.4v10.5h-3.4Zm6.8-6.5h3.4v17h-3.4Z" /></svg>
          {/snippet}
        </PickerRailRow>
        {/if}
      </div>
    </PickerRail>
  {/snippet}
  {#snippet optionContent(choice, selected)}
    <span class="model-picker-choice-name">{choice.name}</span>
    {#if showUsage && showing === "models" && view.backendKey !== null && hasModelUsage(choice.value)}
      <UsageRings
        windows={snapshotFor(view.backendKey)?.cached_usage?.windows ?? []}
        checking={snapshotFor(view.backendKey)?.cached_usage?.checking ?? false}
        modelId={choice.value}
        label={`Usage allowances for ${choice.name}`}
        compact
      />
    {/if}
  {/snippet}
  {#snippet afterList()}
    {#if foot}
      <div class="model-picker-foot" data-conversation-picker-feedback>
        <div class="model-picker-summary" aria-live="polite">{foot}</div>
      </div>
      {/if}
  {/snippet}
</ListboxPicker>

<style>
  .model-picker-face { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-default); }
  /* A real space between the model and its effort, so the words read and copy as two. */
  .model-picker-effort { color: var(--text-faint); }
  .model-picker-providers { padding-left: var(--space-3); }
  .model-picker-tools { margin-top: auto; padding-top: var(--space-1); border-top: var(--border-hairline) solid var(--border-color); }
  .model-picker-tools svg { width: 13px; height: 13px; }
  .model-picker-choice-name { min-width: 0; white-space: normal; overflow-wrap: anywhere; }
  .model-picker-summary { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .model-picker-foot {
    grid-column: 1 / -1; border-top: var(--border-hairline) solid var(--border-color);
    background: var(--surface-recessed); color: var(--text-muted); font-size: var(--type-xs);
    line-height: 1.45; padding: var(--space-2) var(--space-3);
  }
</style>
