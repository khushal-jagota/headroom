<script lang="ts">
  /** A page's ••• button and its menu. The groups are separated by a line. An open
   *  conversation's options lead the menu as their own group (stageConversation), and the
   *  button is drawn only while the menu has a row.
   *
   *  Given `at`, the same menu is a right-click menu instead: no button, open at that point
   *  while `at` is set, without the conversation's options, which belong to the page. */
  import { tick } from "svelte";
  import Button from "../Button.svelte";
  import { floatingPanel } from "../../lib/floatingPanel";
  import type { PageMenuEntry } from "../../lib/pageHeader/contracts";
  import { stageConversation } from "../../lib/stage/frame.svelte";

  let { groups, at = undefined, onclose = undefined }: {
    groups: PageMenuEntry[][];
    /** Where a right-click menu opens, or null while it is closed. */
    at?: { x: number; y: number } | null;
    /** A right-click menu closed. `returnFocus` is true when it closed from the keyboard or a choice. */
    onclose?: (returnFocus: boolean) => void;
  } = $props();

  const pointMenu = $derived(at !== undefined);
  let anchor = $state<HTMLElement | null>(null);
  let menu = $state<HTMLElement | null>(null);
  let buttonOpen = $state(false);
  const open = $derived(pointMenu ? at != null : buttonOpen);
  /** The pointer's place, as Floating UI measures a trigger. */
  const point = $derived(at ? { getBoundingClientRect: () => new DOMRect(at.x, at.y, 0, 0) } : null);
  /** The field row that is being edited, and what is typed in it. */
  let editing = $state<string | null>(null);
  let draft = $state("");
  /** The row that asks its confirm question, waiting for a second press. */
  let armed = $state<string | null>(null);
  const shown = $derived((pointMenu ? groups : [stageConversation.options, ...groups]).filter(group => group.length > 0));
  const id = $props.id();

  function close(focusTrigger = false): void {
    editing = null;
    armed = null;
    if (pointMenu) { onclose?.(focusTrigger); return; }
    buttonOpen = false;
    if (focusTrigger) anchor?.querySelector("button")?.focus();
  }

  function items(): HTMLElement[] {
    return Array.from(menu?.querySelectorAll<HTMLElement>("[role='menuitem']:not(:disabled)") ?? []);
  }

  async function choose(entry: PageMenuEntry): Promise<void> {
    if ("run" in entry) {
      if (entry.confirm && armed !== entry.id) { armed = entry.id; return; }
      // Focus goes back first, so a dialog the action opens returns it here too.
      close(true);
      entry.run();
      return;
    }
    editing = entry.id;
    draft = entry.field.value;
    await tick();
    const input = menu?.querySelector("input");
    input?.focus();
    input?.select();
  }

  function submit(event: SubmitEvent, entry: PageMenuEntry): void {
    event.preventDefault();
    if (!("field" in entry)) return;
    const next = draft.trim();
    close(true);
    if (next !== entry.field.value) entry.field.save(next);
  }

  function key(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    // Focus is on the trigger again before the browser moves it on.
    if (event.key === "Tab") { close(true); return; }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const rows = items();
    const current = rows.indexOf(document.activeElement as HTMLElement);
    const step = event.key === "ArrowDown" ? 1 : rows.length - 1;
    rows[current < 0 ? 0 : (current + step) % rows.length]?.focus();
  }

  function outside(event: PointerEvent): void {
    if (!open) return;
    const target = event.target as Node;
    if (!menu?.contains(target) && !(!pointMenu && anchor?.contains(target))) close();
  }
</script>

<svelte:window onpointerdown={outside} />

{#if shown.length > 0}
{#if !pointMenu}
<span class="page-actions" bind:this={anchor}>
  <Button variant="ghost" class="page-actions-trigger" aria-label="Page actions" title="Page actions"
    aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} data-page-actions
    onclick={() => open ? close() : (buttonOpen = true)}>
    <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3.5" cy="8" r="1.25" /><circle cx="8" cy="8" r="1.25" /><circle cx="12.5" cy="8" r="1.25" /></svg>
  </Button>
</span>
{/if}
{#if open}
  <div {id} class="page-actions-menu" role="menu" aria-label={pointMenu ? "Actions" : "Page actions"} tabindex="-1" popover="manual"
    bind:this={menu} onkeydown={key} data-page-actions-menu data-row-menu={pointMenu || undefined}
    {@attach floatingPanel(pointMenu ? point : anchor, pointMenu ? "bottom-start" : "bottom-end", () => items()[0]?.focus({ preventScroll: true }))}>
    {#each shown as group, index (index)}
      {#if index > 0}<hr />{/if}
      {#each group as entry (entry.id)}
        {#if "field" in entry && editing === entry.id}
          <form onsubmit={event => submit(event, entry)}>
            <label for={`${id}-field`}>{entry.label}</label>
            <input id={`${id}-field`} bind:value={draft} placeholder={entry.field.placeholder} autocomplete="off" spellcheck="false" />
          </form>
        {:else}
          <button type="button" class="item" role="menuitem" disabled={entry.disabled} data-page-action={entry.id} onclick={() => void choose(entry)}>
            <span class="label">{"run" in entry && armed === entry.id ? entry.confirm : entry.label}</span>
            {#if entry.value !== undefined}<span class="value">{entry.value}</span>{/if}
          </button>
        {/if}
      {/each}
    {/each}
  </div>
{/if}
{/if}

<style>
  .page-actions { display:inline-flex; -webkit-app-region:no-drag; }
  .page-actions :global(.page-actions-trigger) { width:var(--button-height); padding:0; color:var(--tone-tertiary); }
  .page-actions :global(.page-actions-trigger:is(:hover, [aria-expanded="true"])) { background:var(--button-ghost-fill-hover); color:var(--tone-strong); }
  .page-actions :global(.page-actions-trigger svg) { width:var(--space-4); height:var(--space-4); }
  .page-actions-menu { width:264px; max-width:calc(100vw - 2 * var(--space-2)); padding:var(--space-1); overflow:auto; background:var(--surface-raised); border-radius:var(--radius-lg); box-shadow:0 0 0 1px var(--border-raised), var(--shadow-float); -webkit-app-region:no-drag; }
  .item { display:flex; align-items:center; justify-content:space-between; gap:var(--space-4); width:100%; min-height:32px; padding:6px 10px; border:0; border-radius:var(--radius-md); background:none; color:var(--tone-primary); font:inherit; font-family:var(--font-ui); font-size:var(--type-row); text-align:left; cursor:pointer; }
  .item:is(:hover, :focus-visible):not(:disabled) { background:var(--state-step); color:var(--tone-strong); outline:0; }
  .item:disabled { color:var(--tone-faint); cursor:default; }
  .label { flex:none; }
  .value { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--tone-tertiary); font-size:var(--type-small); }
  hr { border:0; border-top:var(--border-hairline) solid var(--border-color); margin:var(--space-1) 10px; }
  form { padding:6px 10px var(--space-2); }
  label { display:block; margin-bottom:var(--space-1); color:var(--tone-tertiary); font-size:var(--type-small); }
  input { width:100%; height:var(--button-height); padding:0 var(--space-2); border:0; border-radius:var(--radius-md); background:var(--surface-recessed); color:var(--tone-strong); font:inherit; font-size:var(--type-row); }
  input:focus-visible { outline:var(--focus-width) solid var(--focus-ring); }
  @media (pointer: coarse) {
    .page-actions :global(.page-actions-trigger) { width:40px; height:40px; }
    .item { min-height:44px; }
    input { height:32px; font-size:var(--type-input); }
  }
</style>
