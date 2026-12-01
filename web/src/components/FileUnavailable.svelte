<script lang="ts">
  let { name }: { name: string } = $props();
</script>

<div class="file-unavailable" role="status" data-file-unavailable>
  <h2>This file is not available</h2>
  <p class="name">{name}</p>
  <p>It was moved or deleted, or Panels does not serve it.</p>
</div>

<style>
  .file-unavailable { padding: var(--space-5); color: var(--text-muted); }
  h2 { margin: 0 0 var(--space-3); font-size: var(--type-lg); color: var(--text-strong); }
  p { margin: var(--space-2) 0; }
  .name { color: var(--text-strong); overflow-wrap: anywhere; }
</style>
