<script lang="ts">
  import { shownReadError } from "../../lib/connectionSign";
  import { createQuery, useQueryClient } from "@tanstack/svelte-query";
  import Button from "../Button.svelte";
  import ErrorLine from "../ErrorLine.svelte";
  import ResourceState from "../ResourceState.svelte";
  import SkeletonRegion from "../SkeletonRegion.svelte";
  import SettingsMarkdownWell from "./SettingsMarkdownWell.svelte";
  import SettingsModelRow from "./SettingsModelRow.svelte";
  import SettingsPage from "./SettingsPage.svelte";
  import PageIcon from "../pageKit/PageIcon.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import SettingsSection from "./SettingsSection.svelte";
  import SettingsWorkflowSection from "./SettingsWorkflowSection.svelte";
  import { mutateJson } from "../../lib/mutate";
  import { queries } from "../../lib/queryCatalogue";
  import { settingsHref } from "../../lib/settings/address";
  import { launchModelParts } from "../../lib/settings/launchModel";
  import { labelize } from "../../lib/ui";
  import type { EmployeeConfigurationSnapshot, WorkerManagementSettings } from "../../lib/types";

  /* Workers: one row per Worker type with its stage count and model. A Worker type's page
     holds its model picker, its workflow preset and the specialist skill Panels generates
     from that workflow. */
  let { detail }: { detail: string | null } = $props();

  const queryClient = useQueryClient();
  const workers = createQuery(() => queries.workers());
  const manifests = createQuery(() => ({ ...queries.supportedWorkerTypeManifests(), enabled: detail === null }));
  const backends = createQuery(() => ({ ...queries.backends(), enabled: detail === null }));
  const drivers = createQuery(() => ({ ...queries.drivers(), enabled: detail === null }));
  const worker = createQuery(() => ({ ...queries.worker(detail ?? ""), enabled: detail !== null }));

  let sortedWorkers = $derived(
    [...(workers.data?.workers ?? [])].sort(
      (left, right) =>
        left.label.localeCompare(right.label, undefined, { sensitivity: "base" }) ||
        left.worker_type.localeCompare(right.worker_type)
    )
  );
  let search = $state("");
  const terms = $derived(search.trim().toLowerCase().split(/\s+/));
  const rows = $derived(sortedWorkers.map(item => ({
    ...item, ...launchModelParts(item.launch_defaults, backends.data ?? [], drivers.data?.drivers)
  })));
  const matches = $derived(rows.filter(({label, model, effort}) => {
    const text = [label, model, effort].join(" ").toLowerCase();
    return terms.every(term => text.includes(term));
  }));
  let manifestsByType = $derived(new Map((manifests.data?.worker_types ?? []).map((item) => [item.worker_type, item])));
  let workerDetail = $derived(detail !== null && worker.data?.settings.worker_type === detail ? worker.data : undefined);
  let name = $derived.by(() => {
    if (detail === null) return "Workers";
    return workerDetail?.manifest.label
      || workers.data?.workers.find((item) => item.worker_type === detail)?.label
      || labelize(detail);
  });
  let skillOpen = $state(false);
  // Each Worker type's page opens with its generated skill hidden.
  $effect.pre(() => { void detail; skillOpen = false; });

  async function saveLaunchDefaults(
    workerType: string,
    next: EmployeeConfigurationSnapshot,
    original: EmployeeConfigurationSnapshot
  ): Promise<EmployeeConfigurationSnapshot> {
    const saved = await mutateJson<WorkerManagementSettings>(
      `/api/workers/${encodeURIComponent(workerType)}/launch-defaults`,
      { method: "PUT", body: { ...next, edited_from: original } }
    );
    // An earlier refresh can still carry the previous model after this save.
    await queryClient.cancelQueries({ queryKey: queries.worker(workerType).queryKey, exact: true });
    return saved.launch_defaults;
  }
</script>

<SettingsPage title={name} parent={detail === null ? undefined : { label: "Workers", href: settingsHref("workers") }}>
  {#if detail === null}
    <ResourceState shape="rows" error={workers.error} loading={workers.isFetching} hasData={Boolean(workers.data)} loadingText="Loading Workers…">
      {#if shownReadError(manifests.error, manifests.data !== undefined)}<ErrorLine error={manifests.error} />{/if}
      {#if workers.data}
        <div class="page-list workers">
          <label class="search">
            <PageIcon name="search" />
            <input type="search" aria-label="Find a Worker or model" placeholder="Find a Worker or model" autocomplete="off" bind:value={search} />
          </label>
          {#each matches as item (item.worker_type)}
            {@const manifest = manifestsByType.get(item.worker_type)}
            <a class="page-line worker" href={settingsHref("workers", item.worker_type)} data-settings-row={`workers:${item.worker_type}`}>
              <span class="page-name">{item.label}
                <span class="page-meta">
                  <SkeletonRegion shape="inline" loading={!manifest && manifests.isFetching} loadingText="Loading stages…">
                    {#if manifest}{manifest.stages.length} {manifest.stages.length === 1 ? "stage" : "stages"}
                    {:else if !manifests.isFetching}Stages unavailable{/if}
                  </SkeletonRegion>
                </span>
              </span>
              <span class="model"><span class="code">{item.model}</span><span class="page-meta">{item.effort}</span></span>
              <PageIcon name="next" />
            </a>
          {:else}
            <div class="page-meta empty" role="status">{rows.length ? "No matching Workers" : "No Workers yet."}</div>
          {/each}
        </div>
      {/if}
    </ResourceState>
  {:else}
    {#key detail}
      <ResourceState shape="document" error={worker.error} loading={worker.isFetching} hasData={Boolean(workerDetail)} loadingText="Loading Worker…">
        {#if workerDetail}
          {@const settings = workerDetail.settings}
          {@const skill = settings.candidate_specialist_skill || settings.specialist_skill}
          <SettingsSection first>
            <SettingsModelRow description="New Tickets of this type start with it." rowId={`workers:${settings.worker_type}:model`}
              value={settings.launch_defaults} onSave={(next, original) => saveLaunchDefaults(settings.worker_type, next, original)} />
          </SettingsSection>
          <SettingsWorkflowSection workerType={settings.worker_type} {name} />
          <SettingsSection>
            <SettingsRow label="Generated specialist skill" description="Read-only. Panels builds it from the workflow.">
              {#snippet control()}
                <Button variant="ghost" aria-expanded={skillOpen} aria-controls="worker-settings-skill" onclick={() => (skillOpen = !skillOpen)}>{skillOpen ? "Hide" : "Show"}</Button>
              {/snippet}
              {#snippet after()}
                {#if skillOpen}
                  <div class="worker-settings-skill" id="worker-settings-skill" data-worker-skill>
                    {#if skill.description}<p class="worker-settings-skill-description">{skill.description}</p>{/if}
                    <SettingsMarkdownWell markdown={skill.markdown_body} />
                  </div>
                {/if}
              {/snippet}
            </SettingsRow>
          </SettingsSection>
        {/if}
      </ResourceState>
    {/key}
  {/if}
</SettingsPage>

<style>
  .search {
    display:flex; align-items:center; gap:var(--cv-s2); color:var(--cv-system-ink); padding:var(--cv-s2) var(--list-pad);
    border-radius:var(--cv-r-lg); background:var(--cv-well); margin-bottom:var(--cv-s2);
  }
  .search input { flex:1; min-width:0; color:var(--cv-ink); outline:none; padding:0; border:0; background:none; font:var(--list-row); }
  .search input::placeholder { color:var(--cv-placeholder); }
  .search:focus-within { box-shadow:inset 0 0 0 var(--border-hairline) var(--cv-accent-line); }
  .page-line.worker { padding-block:var(--cv-s2); color:var(--rail-tone-title); }
  .worker .page-meta { display:block; }
  .model { text-align:right; max-width:50%; overflow-wrap:anywhere; }
  .code { font:var(--cv-weight-body) var(--cv-type-code)/var(--cv-leading-code) var(--cv-mono); color:var(--cv-t2); }
  .empty { padding:var(--cv-s3) var(--list-pad); }
  @media (max-width:430px) {
    .worker .page-name { font-size:var(--cv-type-meta); }
    .code { font-size:var(--cv-type-caption); }
  }
  @media (max-width:359px) { .page-line.worker { gap:var(--cv-s1); } }
  .worker-settings-skill { padding-bottom:var(--space-4); }
  .worker-settings-skill-description { margin:0; font-size:var(--type-small); color:var(--tone-tertiary); }
</style>
