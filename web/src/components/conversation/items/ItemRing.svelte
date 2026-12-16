<script lang="ts">
  /** The one status mark: a 12 px ring, centred in the 16 px icon slot, while a thing runs
   *  or waits. When it is done, the thing's own icon takes the slot back. */
  import { visibleSpinner } from "../../../lib/visibleSpinner";
  let { turning = true }: { turning?: boolean } = $props();
</script>

<span class="cv-item-ring-slot" aria-hidden="true"><span class="cv-item-ring" class:is-turning={turning} use:visibleSpinner={turning} data-conversation-live-mark></span></span>

<style>
  .cv-item-ring-slot { flex: none; display: flex; align-items: center; justify-content: center; width: var(--cv-mark-slot); height: var(--cv-mark-slot); }
  .cv-item-ring {
    box-sizing: border-box;
    width: 12px;
    height: 12px;
    border-radius: var(--cv-r-pill);
    border: 2px solid var(--cv-spinner-track);
    border-top-color: #d9d9d9;
  }
  .cv-item-ring.is-turning { animation: cv-item-ring-spin var(--cv-spin) linear infinite; }
  @keyframes cv-item-ring-spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .cv-item-ring.is-turning { animation: none; } }
</style>
