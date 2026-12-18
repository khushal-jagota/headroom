<script lang="ts">
  // The one refresh mark. It spins while its refresh runs.
  let { spinning = false, size = 14 }: { spinning?: boolean; size?: number } = $props();
</script>

<svg class="refresh-icon" class:spinning width={size} height={size} viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" d="M19 8a8 8 0 1 0 1 7M19 3v5h-5" /></svg>

<style>
  .refresh-icon { flex:none; display:block; }
  .spinning { animation:refresh-spin var(--motion-loop-spin) linear infinite; }
  @keyframes refresh-spin { to { transform:rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .spinning { animation-duration:calc(var(--motion-loop-spin) * 3); } }
</style>
