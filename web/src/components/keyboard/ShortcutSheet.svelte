<script lang="ts">
  /** The keyboard shortcut sheet: every key Panels answers, in three groups. ? or ⌘/ opens it,
   *  and esc, ? or ⌘/ closes it. */
  import { tick } from "svelte";
  import KeyCaps from "./KeyCaps.svelte";
  import { NEW_RETURN_LABEL, SKIPPED_RETURN_LABEL } from "../../lib/review/return";
  import { keyboardOverlay } from "../../lib/keyboard/layer.svelte";
  import { keyCap, type ShortcutId } from "../../lib/keyboard/shortcuts";
  import { closeDialog, openDialog } from "../../lib/motion/presence";

  let dialog = $state<HTMLDialogElement | null>(null);
  let returnFocus: HTMLElement | null = null;
  const open = $derived(keyboardOverlay.open === "sheet");
  /** The sheet keeps its rows while it moves away, and turns back if it is opened on the way. */
  let closing = $state(false);

  $effect(() => {
    const sheet = dialog;
    if (!sheet) return;
    if (open && (!sheet.open || closing)) {
      if (!sheet.open) returnFocus = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
      closing = false;
      openDialog(sheet);
      void tick().then(() => dialog?.focus());
    } else if (!open && sheet.open && !closing) {
      closing = true;
      void closeDialog(sheet).then((closed) => {
        if (!closed) return;
        closing = false;
        if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
        returnFocus = null;
      });
    }
  });

  type Row = { name: string; id?: ShortcutId; caps?: string[] };
  const EVERYWHERE: Row[] = [
    { name: "Commands and search", id: "commands" }, { name: "Review, and back", id: "review" }, { name: "Usage", id: "usage" },
    { name: "Settings, and back", id: "settings" }, { name: "Show or hide the sidebar", id: "sidebar" }, { name: "Change Focus", id: "focus" },
    { name: "Type in the page's box", id: "box" }, { name: "Leave a box, or close", caps: ["esc"] }, { name: "Keyboard shortcuts", id: "sheet" },
  ];
  const CONVERSATION: Row[] = [
    { name: "Open or close", id: "conversation" }, { name: "Focus or Full", id: "lens" }, { name: "Send", caps: ["↩"] }, { name: "New line", caps: ["⇧↩"] },
  ];
  const REVIEW: Row[] = [
    { name: "Approve", id: "approve" }, { name: "Send it back", id: "sendBack" }, { name: "Choose stage, then reviewer", caps: ["↑↓", "↩"] },
    { name: "Skip", id: "skip" }, { name: "Open ticket", id: "openTicket" },
    { name: NEW_RETURN_LABEL, id: "reviewNew" }, { name: SKIPPED_RETURN_LABEL, id: "reviewSkipped" },
  ];

  function onKeydown(event: KeyboardEvent): void {
    if (event.key !== "Escape" && event.key !== "?") return;
    event.preventDefault();
    event.stopPropagation();
    keyboardOverlay.open = null;
  }
</script>

{#snippet group(name: string, rows: Row[])}
  <div class="sheet-group">{name}</div>
  {#each rows as row (row.name)}
    <div class="sheet-row" data-shortcut-row={row.id ?? row.name}>
      <span>{row.name}</span>
      {#if row.id}<KeyCaps id={row.id} />{:else}<span class="sheet-caps" aria-hidden="true">{#each row.caps ?? [] as cap (cap)}<kbd>{keyCap(cap)}</kbd>{/each}</span>{/if}
    </div>
  {/each}
{/snippet}

<dialog class="shortcut-sheet" bind:this={dialog} aria-label="Keyboard shortcuts" tabindex="-1" data-shortcut-sheet
  oncancel={(event) => { event.preventDefault(); keyboardOverlay.open = null; }} onkeydown={onKeydown}
  onclick={(event) => { if (event.target === dialog) keyboardOverlay.open = null; }}>
  {#if open || closing}
    <h2>Keyboard shortcuts</h2>
    <div class="sheet-columns">
      <div>{@render group("Everywhere", EVERYWHERE)}</div>
      <div>{@render group("Conversation", CONVERSATION)}{@render group("Review", REVIEW)}</div>
    </div>
  {/if}
</dialog>

<style>
  .shortcut-sheet { width:min(820px, calc(100% - 32px)); max-width:none; max-height:calc(100% - 40px - min(14vh, 120px)); margin:min(14vh, 120px) auto auto; padding:18px 22px 16px; border:0; border-radius:var(--radius-lg);
    background:var(--surface-raised); color:var(--tone-primary); box-shadow:0 0 0 1px var(--border-raised), 0 24px 64px rgb(0 0 0 / 50%); overflow:auto; outline:0; }
  .shortcut-sheet::backdrop { background:var(--scrim); }
  h2 { margin:0 0 14px; font-size:var(--type-page-section); font-weight:var(--weight-title); color:var(--tone-strong); }
  .sheet-columns { display:grid; grid-template-columns:1fr 1fr; gap:0 32px; }
  @media (max-width:860px) { .sheet-columns { grid-template-columns:1fr; } }
  .sheet-group { margin:14px 0 4px; font-size:11px; font-weight:500; letter-spacing:.06em; text-transform:uppercase; color:var(--tone-tertiary); }
  .sheet-columns > div > .sheet-group:first-child { margin-top:0; }
  .sheet-row { display:flex; align-items:center; justify-content:space-between; gap:var(--space-3); height:30px; border-bottom:var(--border-hairline) solid var(--border-color); font-size:var(--type-row); color:var(--tone-primary); }
  .sheet-row:has(+ .sheet-group), .sheet-row:last-child { border-bottom:0; }
  .sheet-caps { display:inline-flex; gap:var(--space-1); }
  .sheet-caps kbd { display:inline-block; min-width:20px; padding:0 5px; border-radius:var(--radius-sm); background:var(--surface-selected); color:var(--tone-secondary);
    font:var(--weight-small) var(--type-small)/18px var(--font-ui); text-align:center; }
</style>
