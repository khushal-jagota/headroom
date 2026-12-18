<script lang="ts">
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import PageIcon from "./PageIcon.svelte";
  import { fold } from "../../lib/motion/fold";

  // A closed page row with an icon, a name and one fact. It opens into a card.
  // The body exists only while the row is open or closing, so a closed row holds no body.
  let {
    icon, name, meta, open = $bindable(false), onToggle, children, ...rest
  }: {
    icon: "folder" | "flag";
    name: string;
    meta?: string;
    open?: boolean;
    onToggle?: (open: boolean) => void;
    children: Snippet;
  } & HTMLAttributes<HTMLDivElement> = $props();

  const bodyId = $props.id();
  let mounted = $state(open);
  $effect(() => { if (open) mounted = true; });

  function toggle() {
    open = !open;
    if (!open && matchMedia("(prefers-reduced-motion: reduce)").matches) mounted = false;
    onToggle?.(open);
  }
  function folded(event: TransitionEvent) {
    if (event.target === event.currentTarget && event.propertyName === "grid-template-rows" && !open) mounted = false;
  }
</script>

<div class="list-card card-row" class:open {...rest}>
  <button type="button" class="page-line" aria-expanded={open} aria-controls={bodyId} onclick={toggle}>
    <PageIcon name={icon === "folder" && open ? "folderOpen" : icon} />
    <span class="page-name">{name}</span>
    {#if meta}<span class="page-meta">{meta}</span>{/if}
  </button>
  <div class="page-fold" class:open inert={!open} id={bodyId} ontransitionend={folded} use:fold={{ open, onclosed: () => { mounted = false; } }}>
    <div>{#if mounted}<div class="card-body">{@render children()}</div>{/if}</div>
  </div>
</div>

<style>
  :global(.card-row) + .card-row { margin-top:var(--cv-s1); }
  .page-line { color:var(--rail-tone-title); }
  .card-body { padding-bottom:var(--cv-s2); }
</style>
