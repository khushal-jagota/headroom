<script lang="ts">
  import MachineActivityMark from "./machines/MachineActivityMark.svelte";
  import DestinationIcon from "./DestinationIcon.svelte";
  import StageMark from "./StageMark.svelte";
  import PairedIcon from "./PairedIcon.svelte";
  import { railMark } from "../lib/railMark";
  import type { WorkItemTicketFacts } from "../lib/workItemPresentation";

  let { ticket }: { ticket: WorkItemTicketFacts } = $props();
  const mark = $derived(railMark(ticket));
</script>

<span class="rail-mark" data-rail-mark={mark?.kind}>
  {#if mark?.kind === "review" || mark?.kind === "agent_review"}
    <span class={`conversation-signal-marks rail-mark-icon ${mark.kind === "review" ? "rail-mark-icon--yours" : "rail-mark-icon--agent"}`} role="img" aria-label={mark.name} data-approval-mark={mark.kind === "review" ? "owner" : "agent"} data-conversation-id={ticket.conversation_id ?? undefined}><DestinationIcon name="review" /></span>
  {:else if mark?.kind === "paired"}
    <span class="conversation-signal-marks rail-mark-icon rail-mark-icon--yours" role="img" aria-label={mark.name}><PairedIcon /></span>
  {:else if mark?.kind === "errored"}
    <span class="conversation-signal-marks rail-mark-icon rail-mark-icon--errored" role="img" aria-label={mark.name}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.25" /><path d="M12 7.75v4.75" /><path d="M12 16.1v.05" /></svg></span>
  {:else if mark?.kind === "answer"}
    <span class="conversation-signal-marks rail-mark-icon" data-conversation-id={ticket.conversation_id ?? undefined}><StageMark state="current-awaiting-approval" aria-label={mark.name} /></span>
  {:else}
    <MachineActivityMark machineId={ticket.machine_id} locale={ticket.locale} signal={ticket.conversation_signal} conversationId={ticket.conversation_id} completed={ticket.stage === "done"} agentHold={ticket} />
  {/if}
  {#if mark}<span class="rail-mark-name" aria-hidden="true">{mark.name}</span>{/if}
</span>

<style>
  /* The mark column: every mark in one 14px box. Your marks (Review, Paired, Errored) draw a
     2.4 line; the grey agent mark keeps 1.8. */
  .rail-mark { position:relative; display:flex; align-items:center; justify-content:center; width:14px; height:var(--rail-row-line); }
  .rail-mark-icon { display:inline-flex; align-items:center; justify-content:center; flex:none; }
  .rail-mark-icon :global(svg) { width:14px; height:14px; stroke-width:1.8; }
  .rail-mark-icon--yours :global(svg), .rail-mark-icon--errored :global(svg) { stroke-width:2.4; }
  .rail-mark { --rail-mark-yours-shown:var(--rail-mark-yours, var(--accent-bright)); }
  :global([data-ticket-id]:is(:hover, :focus-visible, [aria-current="page"])) .rail-mark { --rail-mark-yours-shown:var(--rail-mark-yours-lit, var(--accent-bright)); }
  .rail-mark :global(.stage-mark--current-running) { border-color:var(--border-color); border-top-color:var(--tone-tertiary); border-right-color:var(--tone-tertiary); }
  .rail-mark-icon--yours { color:var(--rail-mark-yours-shown, var(--accent-bright)); }
  .rail-mark-icon--errored { color:var(--accent-error); }
  .rail-mark-icon--agent { color:var(--rail-tone-label); }
  /* The mark's name, after the pointer rests --rail-mark-name-delay on the mark itself. It shows nothing while a
     Mac's activity is unknown, when the working mark is not drawn. */
  .rail-mark-name { position:absolute; right:-6px; bottom:calc(100% + 4px); z-index:5; white-space:nowrap; padding:4px 8px; border-radius:6px; background:var(--surface-raised); box-shadow:var(--rail-preview-shadow); color:var(--rail-tone-bright); font-size:12px; font-weight:var(--weight-body); line-height:16px; opacity:0; pointer-events:none; transition:opacity var(--motion-fast) var(--motion-ease); }
  .rail-mark:hover .rail-mark-name { opacity:1; transition-delay:var(--rail-mark-name-delay); }
  .rail-mark:has(:global([data-machine-activity-unknown="true"])) .rail-mark-name { display:none; }
</style>
