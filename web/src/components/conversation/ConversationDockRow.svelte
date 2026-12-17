<script lang="ts">
  import type { Snippet } from "svelte";
  import { waitingWords, type DockStatus } from "../../lib/conversation/dockPresentation";
  import type { ConversationLens } from "../../lib/conversation/lens";
  import ConversationLensSwitch from "./ConversationLensSwitch.svelte";
  import SystemLine from "./SystemLine.svelte";
  import { shortcutAttributes } from "../../lib/keyboard/shortcuts";
  /** The dock's row over the composer. Closed, it says what the conversation is doing, with
   *  Open at its end and the latest unread message under it; a click anywhere on it opens the
   *  conversation. Open (in the wide layout, where the Stage's top line names the
   *  conversation and its ••• menu holds the conversation's options), the rule and the status
   *  leave, and Focus / Full and Close stay, Close where Open was; a click anywhere on the row
   *  but Focus / Full closes it, as one on the closed row opens it. It says one of the dock's states (dockStatusFrom), also while a proposal waits. */
  let { opened = false, preview = null, status, askBelow = false, lens = $bindable("focus"), notices, onToggle }: {
    opened?: boolean;
    preview?: string | null;
    status: DockStatus;
    /** An ask (permission, question, key) is drawn as the composer under this row. The
     *  unread preview then gives way to it; the status stays. */
    askBelow?: boolean;
    lens?: ConversationLens;
    /** What the open conversation must still say (history being prepared, connection trouble). */
    notices?: Snippet;
    onToggle: () => void;
  } = $props();

  const LABELS = { "setting-up": "Setting up", working: "Working", idle: "Idle", offline: "Machine offline" } as const;
  let live = $derived(status.kind === "setting-up" || status.kind === "working");
  /** Whether the press began on the open row. A press on the closed dock also reaches the
   *  dock (layout/dock.ts), which opens the conversation before this row hears the click; the
   *  row must not take that same click as one that closes it. */
  let openAtPress = false;
  function closeOrOpen(event: MouseEvent): void {
    if (!opened) { onToggle(); return; }
    if (!openAtPress || (event.target instanceof Element && event.target.closest("button, a, input, select, label"))) return;
    onToggle();
  }
  let words = $derived(status.kind === "waiting" ? waitingWords(status.waitingFor) : LABELS[status.kind]);
</script>

<!-- The whole row opens the closed conversation and closes the open one; its Open / Close
     button is the keyboard's way. A control in the row (Focus / Full) keeps its own job. -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="c2-rest" class:c2-rest--opened={opened} data-conversation-rest-bar data-conversation-rest-state={status.kind}
  data-conversation-rest-ask-below={askBelow || undefined} onpointerdown={() => { openAtPress = opened; }} onclick={closeOrOpen}>
  <div class="c2-rest-row">
    <span class="c2-rest-status" aria-hidden={opened || undefined}>
      <!-- The shared system line, unchanged: the mark and words start at the column's edge, exactly as the working line does in the opened conversation. -->
      <SystemLine mark={live ? "spinner" : "dot"} data-conversation-rest-line="">{words}{#if status.clock !== null}{status.kind === "working" ? " for " : " · "}<span data-conversation-rest-clock>{status.clock}</span>{/if}</SystemLine>
    </span>
    {#if opened}
      {#if notices}<span class="c2-rest-notices">{@render notices()}</span>{/if}
      <span class="c2-rest-lens"><ConversationLensSwitch bind:lens /></span>
    {/if}
    <button type="button" class="c2-rest-control" data-conversation-state-control
      data-conversation-expand={!opened || undefined} data-conversation-collapse={opened || undefined}
      aria-label={opened ? "Close the conversation" : "Open the conversation full height"}
      {...shortcutAttributes("conversation", opened ? "Close" : "Open")}
      onclick={(event) => { event.stopPropagation(); onToggle(); }}>
      <span class="c2-rest-control-label">{opened ? "Close" : "Open"}</span>
      <!-- The one exception to the no-chevron rule: a 12px arrow after the label says which way
           the conversation moves. It turns over when the conversation is open. -->
      <svg class="c2-rest-control-arrow" viewBox="0 0 16 16" aria-hidden="true" data-conversation-open-arrow><path d="m4 10 4-4 4 4" /></svg>
    </button>
  </div>
  {#if !opened && status.kind === "working" && status.failure}
    <SystemLine mark="failure" role="alert">{status.failure}</SystemLine>
  {/if}
  {#if !opened && !askBelow && preview}<span class="c2-rest-preview" data-conversation-unread-preview>{preview}</span>{/if}
</div>

<style>
  /* The row: 48px from the dock's rule to the composer (the layer's 4px above it, its 40px
     line, 4px under it), the state on the left and the control on the right edge. */
  .c2-rest { position:relative; display:flex; flex:none; flex-direction:column; align-items:stretch; gap:var(--cv-s1);
    width:100%; min-width:0; padding:0 0 var(--cv-s1); color:var(--cv-system-ink); cursor:pointer;
    font:var(--cv-weight-body) var(--cv-type-meta)/var(--cv-leading-meta) var(--cv-font); font-variant-numeric:tabular-nums; }
  /* A short canvas gradient carries the page into the dock, so a line scrolling under it is
     covered within a few pixels instead of cut (the dock has no surface). */
  .c2-rest:not(.c2-rest--opened)::before { content:""; position:absolute; left:0; right:0; bottom:100%; height:var(--cv-s5);
    background:linear-gradient(to bottom, transparent, var(--cv-canvas)); pointer-events:none; }
  .c2-rest-row { display:flex; align-items:center; gap:var(--cv-s2); min-width:0; min-height:40px; }
  .c2-rest-status { flex:1 1 auto; min-width:0; display:flex; transition:opacity var(--cv-dur-fast) var(--cv-ease-out); }
  .c2-rest--opened .c2-rest-status { opacity:0; pointer-events:none; }
  .c2-rest-notices { flex:none; display:inline-flex; align-items:center; gap:var(--cv-s2); }
  .c2-rest-lens { flex:none; display:flex; align-items:center; gap:var(--cv-s2); animation:c2-rest-arrive var(--cv-dur-fast) var(--cv-ease-out); }
  @keyframes c2-rest-arrive { from { opacity:0; transform:translateX(8px); } }
  /* With an unread message under it, the row holds the control (32) with 2 to spare, so the
     preview starts 8 under the status words, and ends 8 over the composer. */
  .c2-rest:has(> .c2-rest-preview) { gap:0; }
  .c2-rest:has(> .c2-rest-preview) .c2-rest-row { min-height:36px; }
  /* Open and Close are a quiet text control: no fill and no edge at rest, pink on hover.
     Its label keeps one width, so the control does not move when it changes. */
  .c2-rest-control { flex:none; display:inline-flex; align-items:center; gap:6px; height:32px; padding:0 12px 0 14px;
    border:0; border-radius:999px; background:transparent; color:#d0d0d0; cursor:pointer;
    font:var(--cv-weight-label) var(--cv-type-meta)/var(--cv-leading-meta) var(--cv-font);
    transition:color var(--cv-dur-fast) var(--cv-ease-out), background-color var(--cv-dur-fast) var(--cv-ease-out); }
  .c2-rest-control-label { min-width:36px; }
  .c2-rest-control-arrow { flex:none; width:12px; height:12px; fill:none; stroke:currentColor; stroke-width:1.5; stroke-linecap:round; stroke-linejoin:round;
    transition:transform var(--cv-dur-fast) var(--cv-ease-out); }
  .c2-rest--opened .c2-rest-control-arrow { transform:rotate(180deg); }
  /* The row's control lights while the pointer is over the row's empty space: the closed dock
     anywhere (dock.ts marks it), the open row away from Focus / Full. */
  .c2-rest:not(.c2-rest--opened):hover .c2-rest-control, .c2-rest--opened:hover:not(:has(.c2-rest-lens:hover)) .c2-rest-control,
  :global([data-conversation-dock-hover]:not([data-conversation-dock-state="opened"])) .c2-rest-control, .c2-rest-control:hover, .c2-rest-control:focus-visible {
    color:var(--control-lit-ink); background-color:var(--control-open-fill-hover); }
  .c2-rest-control:focus-visible { outline:var(--cv-focus-width) solid var(--cv-accent); outline-offset:var(--cv-focus-offset); }
  /* The unread message keeps the prose measure, never the pane's width. */
  .c2-rest-preview { max-width:var(--page-prose-measure); display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:3; line-clamp:3; overflow:hidden;
    white-space:normal; color:var(--cv-t2); font:var(--cv-weight-body) var(--cv-type-ui)/var(--cv-leading-ui) var(--cv-font); }
  @media (prefers-reduced-motion: reduce) { .c2-rest-lens { animation:none; } .c2-rest-status, .c2-rest-control-arrow { transition:none; } }
</style>
