<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "../lib/queryCatalogue";
  import { mutateJson } from "../lib/mutate";
  import type { EmployeeConfigurationSnapshot, TicketDetail } from "../lib/types";
  import WorkMoveDialog from "./machines/WorkMoveDialog.svelte";
  import WorkerConfigurationSetup from "./WorkerConfigurationSetup.svelte";

  let { detail }: { detail: TicketDetail } = $props();
  const workspace = createQuery(() => queries.ticketConversationStartValues(detail.id));
  function save(configuration: EmployeeConfigurationSnapshot): Promise<TicketDetail> {
    return mutateJson<TicketDetail>(`/api/tickets/${detail.id}/employee-configuration`, {
      method: "PUT", body: configuration
    });
  }
</script>

{#key JSON.stringify([detail.id, detail.locale, workspace.data?.workspace_folder, workspace.data?.workspace_path_policy])}
  <WorkerConfigurationSetup destination={detail.locale} machineId={detail.machine_id} ticketId={detail.id}
    employeeBackend={detail.employee_backend} employeeLaunchModel={detail.employee_launch_model}
    employeeLaunchReasoningEffort={detail.employee_launch_reasoning_effort} workspace={workspace.data} onSave={save} />
  <WorkMoveDialog owner={{kind: "ticket", id: detail.id}} currentMachineId={detail.machine_id} />
{/key}
