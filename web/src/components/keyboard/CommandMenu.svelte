<script lang="ts">
  /** The ⌘K command menu: a search field over every command, grouped. "This page" holds the
   *  current page's actions, "Go to" the places, "App" the window's own. Typing also lists
   *  Managers and Tickets from the sidebar's data, which is already loaded. Every row shows its
   *  key. ↑↓ move, ↩ runs, esc or ⌘K closes. */
  import { tick } from "svelte";
  import KeyCaps from "./KeyCaps.svelte";
  import { NEW_RETURN_LABEL, SKIPPED_RETURN_LABEL } from "../../lib/review/return";
  import { keyboardOverlay, runShortcut, shortcutAction } from "../../lib/keyboard/layer.svelte";
  import type { ShortcutId } from "../../lib/keyboard/shortcuts";
  import { navigationApplication } from "../../lib/navigation/application.svelte";
  import { workspaceAddress } from "../../lib/workspaceAddress";
  import { stageSidebar } from "../../lib/stage/frame.svelte";
  import { RAIL_FOCUS_CHOICES, railFocus } from "../../lib/railFocus.svelte";
  import { move, release } from "../../lib/motion/engine";
  import { springMotion } from "../../lib/motion/mode";

  let { place }: { place: "review" | "settings" | "other" } = $props();

  type Row = { label: string; detail?: string; key?: ShortcutId; run: () => void };
  /** Shown before a search narrows them, Managers and Tickets join only while typing. */
  const SEARCH_LIMIT = 40;

  const navigation = navigationApplication();
  let dialog = $state<HTMLDialogElement | null>(null);
  let field = $state<HTMLInputElement | null>(null);
  let results = $state<HTMLElement | null>(null);
  let query = $state("");
  let cursor = $state(0);
  let returnFocus: HTMLElement | null = null;

  const open = $derived(keyboardOverlay.open === "commands");

  /** The proposed engine keeps the sheet on screen while it leaves, so it can turn back. */
  let closing = $state(false);
  const AWAY = { opacity: 0, y: -6, scale: 0.985 };
  $effect(() => {
    if (!dialog) return;
    if (open && closing) {
      closing = false;
      move(dialog, { opacity: 1, y: 0, scale: 1 }, "move");
      move(dialog, { opacity: 1 }, "move", { pseudoElement: "::backdrop" });
    } else if (open && !dialog.open) {
      returnFocus = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
      query = "";
      cursor = 0;
      dialog.showModal();
      if (springMotion()) {
        move(dialog, { opacity: 1, y: 0, scale: 1 }, "move", { from: AWAY });
        move(dialog, { opacity: 1 }, "move", { from: { opacity: 0 }, pseudoElement: "::backdrop" });
      }
      void tick().then(() => field?.focus());
    } else if (!open && dialog.open && !closing) {
      if (!springMotion()) { dialog.close(); return; }
      const sheet = dialog;
      closing = true;
      move(sheet, { opacity: 0 }, "move", { pseudoElement: "::backdrop", hold: true });
      void move(sheet, AWAY, "move", { hold: true }).finished.then(() => {
        if (!closing) return;
        closing = false;
        sheet.close();
        release(sheet);
      });
    }
  });

  const PAGE_ACTIONS: { id: ShortcutId; name: string }[] = [
    { id: "approve", name: "Approve" }, { id: "sendBack", name: "Send it back" }, { id: "skip", name: "Skip" },
    { id: "openTicket", name: "Open ticket" }, { id: "conversation", name: "Open conversation" }, { id: "lens", name: "Focus or Full" },
    { id: "reviewNew", name: NEW_RETURN_LABEL }, { id: "reviewSkipped", name: SKIPPED_RETURN_LABEL },
  ];

  function pageAction(id: ShortcutId, name: string): Row[] {
    const action = shortcutAction(id);
    if (!action) return [];
    return [{ label: action.label?.() ?? name, detail: action.detail?.(), key: id, run: () => action.run(null) }];
  }

  const groups = $derived.by((): [string, Row[]][] => {
    if (!open) return [];
    const presentation = navigation?.selectors.effective ? navigation.presentationFor(navigation.selectors.effective) : null;
    const waiting = presentation?.globalCounts?.review ?? 0;
    const here = PAGE_ACTIONS.flatMap(({ id, name }) => pageAction(id, name));
    const places: Row[] = [
      ...(place === "review" ? [] : [{ label: "Review", detail: waiting ? `${waiting} waiting` : "Nothing waiting", key: "review" as const, run: () => runShortcut("review") }]),
      { label: "Chief of Staff", run: () => { window.location.hash = workspaceAddress({ kind: "chief" }); } },
      ...(shortcutAction("usage") ? [{ label: "Usage", key: "usage" as const, run: () => runShortcut("usage") }] : []),
      ...(place === "settings" ? [] : [{ label: "Settings", key: "settings" as const, run: () => runShortcut("settings") }]),
    ];
    const app: Row[] = [
      ...(shortcutAction("sidebar") ? [{ label: stageSidebar.hidden ? "Show sidebar" : "Hide sidebar", key: "sidebar" as const, run: () => runShortcut("sidebar") }] : []),
      { label: "Change Focus", detail: RAIL_FOCUS_CHOICES[railFocus.setting], key: "focus", run: () => runShortcut("focus") },
      { label: "Keyboard shortcuts", key: "sheet", run: () => runShortcut("sheet") },
    ];
    const all: [string, Row[]][] = [["This page", here], ["Go to", places], ["App", app]];
    const words = query.trim().toLowerCase();
    if (words && presentation) {
      all.push(["Managers", presentation.managers.map((manager) => ({
        label: manager.title, detail: manager.project ?? undefined,
        run: () => { window.location.hash = workspaceAddress({ kind: "manager", id: manager.id }); },
      }))]);
      all.push(["Tickets", presentation.tickets.filter((ticket) => !ticket.terminal).map((ticket) => ({
        label: ticket.title, detail: ticket.awaiting_approval ? "Needs your approval" : ticket.stage_label ?? ticket.stage,
        run: () => { window.location.hash = workspaceAddress({ kind: "ticket", id: ticket.id }); },
      }))]);
    }
    return all
      .map(([name, rows]): [string, Row[]] => [name, rows.filter((row) => !words || row.label.toLowerCase().includes(words)).slice(0, SEARCH_LIMIT)])
      .filter(([, rows]) => rows.length > 0);
  });
  const rows = $derived(groups.flatMap(([, items]) => items));
  const at = $derived(Math.max(0, Math.min(cursor, rows.length - 1)));

  $effect(() => {
    void at;
    void tick().then(() => results?.querySelector("[data-command-current]")?.scrollIntoView({ block: "nearest" }));
  });

  function close(restore = true): void {
    keyboardOverlay.open = null;
    if (restore && returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    returnFocus = null;
  }

  function run(row: Row | undefined): void {
    if (!row) return;
    close();
    row.run();
  }

  function onKeydown(event: KeyboardEvent): void {
    if (event.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      cursor = rows.length === 0 ? 0 : (at + (event.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length;
    } else if (event.key === "Enter") {
      event.preventDefault();
      run(rows[at]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else return;
    // The menu answered it: nothing under it hears the key.
    event.stopPropagation();
  }
</script>

<dialog class="command-menu" bind:this={dialog} aria-label="Commands" data-command-menu
  oncancel={(event) => { event.preventDefault(); close(); }}
  onclick={(event) => { if (event.target === dialog) close(); }}>
  {#if open || closing}
    <input bind:this={field} class="command-search" placeholder="Search pages and commands…" autocomplete="off" spellcheck="false"
      role="combobox" aria-expanded="true" aria-controls="command-results" aria-activedescendant={rows.length ? `command-row-${at}` : undefined}
      bind:value={query} oninput={() => (cursor = 0)} onkeydown={onKeydown} data-command-search />
    <div class="command-results" id="command-results" role="listbox" aria-label="Commands" bind:this={results}>
      {#each groups as [name, items] (name)}
        {@const offset = rows.indexOf(items[0])}
        <div class="command-group" role="presentation">{name}</div>
        {#each items as row, index (`${name}:${index}`)}
          <button type="button" class="command-row" class:current={offset + index === at} id={`command-row-${offset + index}`} role="option" tabindex="-1"
            aria-selected={offset + index === at} data-command-current={offset + index === at || undefined} data-command-row={row.label}
            onmousemove={() => { if (cursor !== offset + index) cursor = offset + index; }} onmousedown={(event) => event.preventDefault()} onclick={() => run(row)}>
            <span class="command-label">{row.label}</span>
            {#if row.detail}<small>{row.detail}</small>{/if}
            {#if row.key}<KeyCaps id={row.key} />{/if}
          </button>
        {/each}
      {:else}
        <div class="command-none">Nothing matches</div>
      {/each}
    </div>
  {/if}
</dialog>

<style>
  /* On the raised plane, over a scrim, a little below the window's top. */
  .command-menu { width:min(600px, calc(100% - 32px)); max-width:none; max-height:none; margin:min(14vh, 120px) auto auto; padding:0; border:0; border-radius:var(--radius-lg);
    background:var(--surface-raised); color:var(--tone-primary); box-shadow:0 0 0 1px var(--border-raised), 0 24px 64px rgb(0 0 0 / 50%); overflow:hidden; }
  .command-menu[open] { animation:command-rise var(--motion-base) var(--motion-ease); }
  .command-menu::backdrop { background:var(--scrim); }
  @keyframes command-rise { from { opacity:0; transform:translateY(-6px) scale(.985); } }
  .command-search { display:block; width:100%; height:52px; margin:0; padding:0 var(--space-5) 0 20px; border:0; border-bottom:var(--border-hairline) solid var(--border-color); border-radius:0; outline:0;
    background:none; color:var(--tone-strong); font:15px var(--font-ui); }
  .command-search::placeholder { color:var(--tone-tertiary); }
  .command-results { max-height:min(480px, 60vh); overflow:auto; padding:6px; scrollbar-width:thin; }
  .command-group { padding:10px 12px 4px; font-size:11px; font-weight:500; letter-spacing:.06em; text-transform:uppercase; color:var(--tone-tertiary); }
  .command-row { display:flex; align-items:center; gap:10px; width:100%; height:36px; padding:0 10px 0 12px; border:0; border-radius:var(--radius-md); background:none; color:var(--tone-primary);
    font:var(--type-row) var(--font-ui); text-align:left; cursor:pointer; }
  .command-label { flex:1; min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .command-row small { max-width:45%; overflow:hidden; color:var(--tone-tertiary); font-size:var(--type-small); white-space:nowrap; text-overflow:ellipsis; }
  .command-row.current { background:var(--surface-hover); color:var(--tone-strong); }
  .command-none { padding:14px 12px; color:var(--tone-tertiary); font-size:var(--type-row); }
  @media (prefers-reduced-motion: reduce) { .command-menu[open] { animation:none; } }
  :global(:root[data-motion="spring"]) .command-menu[open] { animation:none; }
</style>
