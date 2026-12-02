<script lang="ts">
  import { queries } from "../lib/queryCatalogue";
  import { createQuery } from "@tanstack/svelte-query";
  import { mutateJson } from "../lib/mutate";
  import WorkMoveDialog from "./machines/WorkMoveDialog.svelte";
  import MachineIdentity from "./machines/MachineIdentity.svelte";
  import SkeletonRegion from "./SkeletonRegion.svelte";
  import { createEmployeeConfigurationEditor } from "../lib/conversation/employeeConfigurationEditor.svelte";
  import type { TicketDetail } from "../lib/types";
  import Button from "./Button.svelte";
  import ErrorLine from "./ErrorLine.svelte";
  import UnifiedModelPicker from "./conversation/UnifiedModelPicker.svelte";

  let { detail }: { detail: TicketDetail } = $props();
  const workspace = createQuery(() => queries.ticketConversationStartValues(detail.id));
  const editor = createEmployeeConfigurationEditor(() => ({
    employee_backend: detail.employee_backend,
    employee_launch_model: detail.employee_launch_model,
    employee_launch_reasoning_effort: detail.employee_launch_reasoning_effort
  }), (next) => mutateJson<TicketDetail>(`/api/tickets/${detail.id}/employee-configuration`, {
    method: "PUT", body: next
  }), (refresh) => ({...queries.ticketBackends(detail.id,
    [detail.machine_id, detail.locale, workspace.data?.workspace_folder, workspace.data?.workspace_path_policy], refresh),
    enabled: workspace.data?.workspace_folder !== undefined}));
</script>

<div
  class="employee-configuration-setup"
  data-employee-configuration-setup
  data-ticket-id={detail.id}
  data-employee-configuration-backend={editor.selected.employee_backend}
  data-employee-configuration-model={editor.selected.employee_launch_model ?? ""}
  data-employee-configuration-reasoning={editor.selected.employee_launch_reasoning_effort ?? ""}
>
  <span class="employee-configuration-key">runs on</span>
  <MachineIdentity locale={detail.locale} machineId={detail.machine_id} showName />
  <UnifiedModelPicker
    view={editor.picker}
    snapshots={editor.backends}
    models={editor.snapshot?.available_models ?? []}
    backendEffortOptions={editor.snapshot?.reasoning_effort_options ?? []}
    below chevron="none"
    readError={editor.backendsError ? String(editor.backendsError) : null}
    onRetry={() => editor.loadBackends()}
    disabled={editor.saving}
    keepOpenWhenDisabled
    attributes={{ "data-employee-configuration-picker": "" }}
    onChooseBackend={(backend, defaults) => editor.chooseBackend(backend, defaults)}
    onChooseModel={(model, effort) => editor.chooseModel(model, effort)}
  />

  <span data-employee-configuration-loading={editor.loading || undefined}>
    <SkeletonRegion shape="inline" loading={editor.loading} loadingText="Loading models…" />
  </span>

  {#if editor.backendsError}
    <div class="employee-configuration-problem" data-employee-configuration-error>
      <ErrorLine error={editor.backendsError} />
      <Button
        variant="quiet"
        data-employee-configuration-retry
        disabled={editor.loading}
        onclick={() => void editor.loadBackends().catch(() => {})}
      >Retry</Button>
    </div>
  {/if}

  {#if editor.saveError}
    <div class="employee-configuration-problem" data-employee-configuration-save-error>
      <ErrorLine error={editor.saveError} />
    </div>
  {/if}
  <WorkMoveDialog owner={{kind: "ticket", id: detail.id}} currentMachineId={detail.machine_id} />
</div>

<style>
  .employee-configuration-setup { display: flex; align-items: center; gap: var(--space-2); flex-wrap: wrap; }
  .employee-configuration-key {
    color: var(--text-muted); font-family: var(--font-mono); font-size: var(--type-xs);
  }
  .employee-configuration-setup :global([data-employee-configuration-picker]) { max-width: 100%; }
  .employee-configuration-setup :global([data-conversation-picker-trigger]) { min-height: 24px; }
  .employee-configuration-problem { flex-basis: 100%; display: flex; align-items: center; gap: var(--space-2); }
</style>
