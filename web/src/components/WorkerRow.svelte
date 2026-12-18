<script lang="ts">
  import MachineActivityMark from "./machines/MachineActivityMark.svelte";
  import DestinationIcon from "./DestinationIcon.svelte";
  import StageMark from "./StageMark.svelte";
  import type { RailMark } from "../lib/railMark";
  import type { TicketLocale } from "../lib/ticketMachines";
  import type { ConversationSignal } from "../lib/conversationSignal";
  import type { AgentHoldFacts } from "../lib/ticketMachines";

  let {
    locale, machineId,
    title,
    signal = undefined,
    conversationId = null,
    href = null,
    active = false,
    quiet = false,
    onclick = undefined,
    lead = undefined,
    titleMark = undefined,
    mark = null,
    agentHold = undefined,
    class: extraClass = "",
    ...rest
  }: {
    locale?: TicketLocale;
    machineId?: string;
    title: string;
    signal?: Partial<ConversationSignal>;
    conversationId?: string | null;
    href?: string | null;
    active?: boolean;
    quiet?: boolean;
    onclick?: ((event: MouseEvent) => void) | undefined;
    /** A mark drawn before the title, in the row's own leading space. */
    lead?: import("svelte").Snippet;
    /** A mark drawn at the start of the title, inside the title line. */
    titleMark?: import("svelte").Snippet;
    /** The one mark the row shows in its mark column (lib/railMark.ts). */
    mark?: RailMark | null;
    /** Whether an agent holds the Ticket, for what a Mac Ticket says while the Mac is away. */
    agentHold?: AgentHoldFacts;
    class?: string;
    [key: string]: unknown;
  } = $props();
</script>

{#snippet content()}
  {#if lead}<span class="ticket-row-lead">{@render lead()}</span>{/if}
  <span class="ticket-row-title">{#if titleMark}{@render titleMark()}{/if}<span class="ticket-row-text">{title}</span></span>
  <!-- The mark column shows the row's one mark (lib/railMark.ts). Resting the pointer on it names
       the state in a small tag above it; the mark carries the same name as its label. The unread
       dot and the working mark stay the conversation's own marks. -->
  <span class="rail-mark" data-rail-mark={mark?.kind}>
    {#if mark?.kind === "review" || mark?.kind === "agent_review"}
      <span class={`conversation-signal-marks rail-mark-icon ${mark.kind === "review" ? "rail-mark-icon--yours" : "rail-mark-icon--agent"}`} role="img" aria-label={mark.name} data-approval-mark={mark.kind === "review" ? "owner" : "agent"} data-conversation-id={conversationId ?? undefined}><DestinationIcon name="review" /></span>
    {:else if mark?.kind === "paired"}
      <span class="conversation-signal-marks rail-mark-icon rail-mark-icon--yours" role="img" aria-label={mark.name}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9.25" cy="8.5" r="3.25" /><path d="M3.25 19.25c.65-3.1 3-5 6-5s5.35 1.9 6 5" /><path d="M15.5 5.45a3.25 3.25 0 0 1 0 6.1" /><path d="M17.6 14.55c1.75.7 2.85 2.3 3.15 4.7" /></svg></span>
    {:else if mark?.kind === "errored"}
      <span class="conversation-signal-marks rail-mark-icon rail-mark-icon--errored" role="img" aria-label={mark.name}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.25" /><path d="M12 7.75v4.75" /><path d="M12 16.1v.05" /></svg></span>
    {:else if mark?.kind === "answer"}
      <span class="conversation-signal-marks rail-mark-icon" data-conversation-id={conversationId ?? undefined}><StageMark state="current-awaiting-approval" aria-label={mark.name} /></span>
    {:else}
      <MachineActivityMark {machineId} {locale} {signal} {conversationId} completed={quiet} {agentHold} />
    {/if}
    {#if mark}<span class="rail-mark-name" aria-hidden="true">{mark.name}</span>{/if}
  </span>

{/snippet}

{#if href === null}
  <button
    type="button"
    class={`ticket-row${extraClass ? ` ${extraClass}` : ""}`}
    class:ticket-row--active={active}
    class:ticket-row--quiet={quiet}
    {onclick}
    {...rest}
  >
    {@render content()}
  </button>
{:else}
  <a
    class={`ticket-row${extraClass ? ` ${extraClass}` : ""}`}
    class:ticket-row--active={active}
    class:ticket-row--quiet={quiet}
    {href}
    {onclick}
    {...rest}
  >
    {@render content()}
  </a>
{/if}

<style>
  .ticket-row-title { display:flex; align-items:center; gap:var(--space-2); }
  .ticket-row-text { min-width:0; overflow:hidden; text-overflow:ellipsis; }
  .ticket-row-title :global(.machine-identity) { max-width:40%; min-width:0; }
  /* The mark column: every mark in one 14px box. Your marks (blue Review, Paired, Errored) draw a
     2.4 line; the grey agent mark keeps 1.8. */
  .rail-mark { grid-column:2; justify-self:end; position:relative; display:flex; align-items:center; justify-content:center; width:14px; height:var(--rail-row-line); }
  .rail-mark-icon { display:inline-flex; align-items:center; justify-content:center; flex:none; }
  .rail-mark-icon :global(svg) { width:14px; height:14px; stroke-width:1.8; }
  .rail-mark-icon--yours :global(svg), .rail-mark-icon--errored :global(svg) { stroke-width:2.4; }
  /* In a sidebar card, the card's colour (WorkspaceRailCard); elsewhere the accent. */
  .rail-mark-icon--yours { color:var(--rail-mark-yours-shown, var(--accent-bright)); }
  .rail-mark-icon--errored { color:var(--accent-error); }
  .rail-mark-icon--agent { color:var(--rail-tone-label); }
  /* The mark's name, after the pointer rests --rail-mark-name-delay on the mark itself. It shows nothing while a
     Mac's activity is unknown, when the working mark is not drawn. */
  .rail-mark-name { position:absolute; right:-6px; bottom:calc(100% + 4px); z-index:5; white-space:nowrap; padding:4px 8px; border-radius:6px; background:var(--surface-raised); box-shadow:var(--rail-preview-shadow); color:var(--rail-tone-bright); font-size:12px; font-weight:var(--weight-body); line-height:16px; opacity:0; pointer-events:none; transition:opacity var(--motion-fast) var(--motion-ease); }
  .rail-mark:hover .rail-mark-name { opacity:1; transition-delay:var(--rail-mark-name-delay); }
  .rail-mark:has(:global([data-machine-activity-unknown="true"])) .rail-mark-name { display:none; }
</style>
