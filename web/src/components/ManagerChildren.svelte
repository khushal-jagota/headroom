<script lang="ts">
  import type { ManagerPrincipal, ManagerChildFilter } from "../lib/types";
  import ManagerChildrenSection from "./ManagerChildrenSection.svelte";
  let { principal, publication, title = undefined, onHover = undefined, onLeave = () => undefined }: {
    principal: ManagerPrincipal;
    title?: string;
    publication?: import("../lib/navigation/publication").NavigationPublication;
    onHover?: (element: HTMLElement, ticketId: string, immediate?: boolean) => void;
    onLeave?: () => void;
  } = $props();
  const sections: readonly ManagerChildFilter[] = ["active", "backlogged", "done"];
  let scope = $derived(`${principal.kind}:${principal.id}`);
</script>

<section class="manager-children" aria-label="Workers" data-manager-children={scope}>
  {#if title}<h2 class="manager-children-title">{title}</h2>{/if}
  {#key scope}
    {#each sections as filter}
      <ManagerChildrenSection {principal} {publication} {filter} {onHover} {onLeave} />
    {/each}
  {/key}
</section>
<style>
  /* The page's Ticket list is the sidebar's, set on the page (owner): one card in the sidebar
     bubble's colour, its Tickets in the sidebar's own TicketGroups component (the same open
     groups, headings, rows, marks, tones and Focus rule), and Backlogged and Done as folders under them, the
     page's only additions. Rows stand on the card title's edge, and hover takes the sidebar's fill. */
  .manager-children { --rail-pad:var(--space-3); box-sizing:border-box; padding:0 var(--space-2) var(--space-2); border-radius:var(--rail-bubble-radius); background:var(--surface-rail); }
  .manager-children :global(.manager-workspace-status) { margin-top:var(--rail-group-gap); }
  /* The card's own title, set and placed as a goal card's: 15/600, 20px from the card's top and
     left (the card's 8px plus a row's 12px). */
  .manager-children-title { margin:0; padding:var(--page-card-pad) var(--space-3) var(--space-1); font-size:var(--type-page-section); font-weight:var(--weight-page-section); line-height:20px; letter-spacing:0; color:var(--tone-primary); }
  /* The page has no rail fill layer, so its rows paint the rail's fills themselves. */
  .manager-children :global(.workspace-ticket-bucket .worker-row:hover) { background:var(--wash-hover); }
  .manager-children :global(.workspace-ticket-bucket .worker-row[aria-current="page"]) { background:var(--wash-selected); }
  /* A folder's heading is the sidebar's heading made a control: its count at the right. */
  .manager-children :global(.manager-workspace-status > summary) { display:flex; align-items:center; gap:var(--space-3); box-sizing:border-box; min-height:var(--rail-row-height); padding:0 var(--rail-pad); margin:0; font-family:var(--font-ui); font-size:var(--rail-heading-size); font-weight:var(--rail-heading-weight); letter-spacing:var(--rail-heading-tracking); text-transform:uppercase; line-height:var(--rail-heading-line); border:0; border-radius:var(--radius-md); background:none; color:var(--rail-tone-heading); cursor:pointer; list-style:none; transition:color var(--motion-fast) var(--motion-ease); }
  .manager-children :global(.manager-workspace-status > summary::-webkit-details-marker) { display:none; }
  .manager-children :global(.manager-workspace-status > summary:hover) { background:var(--wash-hover); color:var(--tone-strong); }
  .manager-children :global(.manager-workspace-status-label) { flex:1; min-width:0; font-size:inherit; text-transform:inherit; letter-spacing:inherit; color:inherit; }
  .manager-children :global(.manager-workspace-status > summary > .manager-workspace-count) { display:block; flex:none; min-width:var(--space-4); margin-left:auto; font-size:var(--type-small); font-weight:var(--weight-small); letter-spacing:normal; line-height:inherit; color:var(--tone-tertiary); text-align:right; font-variant-numeric:tabular-nums; }
  .manager-children :global(.manager-workspace-status .workspace-ticket-bucket) { margin-top:var(--rail-heading-gap); }
  .manager-children :global(a:focus-visible), .manager-children :global(summary:focus-visible) { outline:var(--focus-width) solid var(--focus-ring); outline-offset:2px; }
  .manager-children :global(.manager-workspace-empty) { padding:var(--space-2) var(--rail-pad); color:var(--tone-tertiary); font-size:var(--type-small); }
  .manager-children :global(.child-pages) { display:flex; align-items:center; gap:var(--space-3); margin-top:var(--space-3); color:var(--tone-tertiary); font-family:var(--font-ui); font-size:var(--type-small); }
  .manager-children :global(.child-pages button) { height:var(--page-control-height); color:var(--tone-primary); background:var(--fill-secondary); border:0; border-radius:var(--radius-md); padding:0 var(--space-3); font:inherit; font-size:var(--type-row); }
</style>
